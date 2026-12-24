# Enterprise foundation and operational pilot 0.23.0

The enterprise service is a separate host process, with its own policy database and immutable source objects. The local desktop application continues to work in its existing private single-user namespace. See the [gateway source guide](GATEWAY.md) for the source offer, prerequisites and deployment boundaries.

## Implemented pilot

- An administrator-provisioned tenant, account, workspace role and exact source grant. The API derives the actor from the authenticated issuer/subject pair; display names and caller-supplied identity/role claims cannot grant access.
- RS256 signed JWT **access-token** verification with explicit issuer, audience, key identity, lifetime and bounded key-set freshness. The static offline configuration accepts administrator-supplied keys. An optional dynamic configuration retrieves complete keysets from the explicitly approved private HTTPS JWKS endpoint at a configured interval. Each validated keyset installs atomically with durable signing-key leases, and gateway authentication uses the local verified keys. Withdrawn, replaced or expired key leases fence existing sessions, active jobs and outstanding artifact approvals. Failed refresh preserves the previous keyset only until its original deadline. The access-token profile is [RFC 9068](https://datatracker.ietf.org/doc/html/rfc9068).
- The trusted host operator can register a regular file in place using `import_reference`. The importer computes its full SHA-256 through a bounded buffer, binds its physical identity to that digest and publishes only protected reference metadata. Existing integrity, schema discovery, quality and finance jobs resolve the same reference under their existing source grants. Missing or changed physical files fail closed. The operator can explicitly restore an unavailable reference using a freshly hashed identical file.
- The managed bilingual workspace includes guided investigations: source profiling combines detected schema with independently verified exact quality counts when the header and field declaration permit it, and comparison executes one approved metric over two to twelve distinct exact periods in a shared verified calculation. The client previews the typed plan and asks for confirmation. Every child uses the existing scoped job, lease and receipt path. The service binds the investigation ID to a request digest and original policy revision, revalidates constituent receipts before returning a complete result, and supports durable cancellation. Exact decimal differences are calculated from verified amounts in the browser without a floating-point conversion. The built-in guided English/Hebrew intent selection and clarification flow is available independently of model configuration.
- An optional managed model planner prepares a typed advisory source-profile or approved-period comparison in the normal bilingual investigation conversation. The operator pins a local or privately trusted Ollama-compatible endpoint and exact model identity. The model receives the submitted question and complete bounded metadata of approved metrics for the exact authorized selected source, with no source record reads. The gateway constrains the structured output to the exact authorized metric IDs and validates the proposed metric and exact period literals against its current catalog, and requires explicit confirmation through the existing investigation path before verified work executes. Live policy, identity-key, catalog and cancellation checks fence preview publication. Prompt text and model responses are not stored by SOULDEX; audit records carry opaque request correlation, outcome and the observed approved model digest. The feature is disabled by default.
- A confirmed managed comparison can be saved and run as a durable task. The task ledger binds the owner, exact typed investigation, source/version/ACL, original policy epoch and signing-key lease, active definition, physical source identity and selected verifying runtime. A bounded background dispatcher consumes the current in-memory credential after explicit user confirmation. Interrupted tasks survive process restart and can be resumed with fresh authorization under the original binding. A completed verified child calculation is reread without another computation, and a deterministic parent report receipt containing the exact query, complete ordered reports and child evidence is published once in the task and audit transaction. The authenticated bilingual workspace provides scoped task history, status, cancellation, resume and read-only report reopening. No task credential or raw source record is stored in its metadata.
- The managed workspace also compares two approved additive totals from distinct authorized sources in the same workspace. The operator selects both exact metric versions and a common stored period, reviews the plan, and confirms the aggregate comparison. The gateway authorizes both source bindings before admission and throughout each child's verified finance calculation, checks the active metric definitions, requires identical declared currency, scale and period grain/type, and calculates the exact signed difference using fixed-point integer arithmetic. The ordered parent plan is durable, with request-bound replay, status and cancellation. A failed or unavailable child withholds the complete aggregate result; both original receipts remain bound to their respective sources and runtimes.
- The same managed workflow can reconcile records across the two approved CSV sources. Both declared keys must have the same exact text or `DECIMAL(38,12)` type. The supervised worker verifies global non-null unique keys, ordered schemas and typed period/currency scope in both complete sources, then compares exact keys and amounts in the selected record sets using a full outer join. It reports matched keys with equal or different amounts, keys present on either side alone, selected totals and coverage. Separate set intersections, joined count/sum observations, and exact partition identities verify the reconciliation without transferring keys or row samples. One durable job and immutable receipt bind the ordered two-source authorization, definitions, runtime, query plan and both source identities. The browser validates the receipt evidence and keeps the existing explicit cancellation and access-refresh behavior.
- Governed document retrieval is available for explicitly selected UTF-8 text and Markdown sources with current read/analysis grants. A bounded native reader in the signed gateway verifies the full source SHA-256 and physical identity during complete literal search, maintains exact line and occurrence counts for every selected source, and returns capped physical-line quotations with exact source and byte witnesses. Each displayed line is independently reread from its authorized source before publication and replay. The ordered source scope, query, reader fingerprint and complete coverage bind one reusable durable receipt; cancellation or a grant change fences the whole search. This native operation is also available when the managed CSV runtime is absent.
- Authorized PDFs can be searched as a separate ordered scope through the signed desktop DataRuntime's pinned pypdf reader. The managed gateway verifies each file's content version and physical identity, extracts each page's text layer in an isolated worker, counts exact literal occurrences across the selected scope and identifies pages without extracted text. Bounded quotations cite a source, page, extracted line, byte positions within that line and a SHA-256 of the extracted page text. A separate supervised page reread verifies each quotation and cited page before publication and on authorized receipt replay. The job binds its original runtime, current source grants and exact scope; encrypted or unsupported PDFs, failed extraction and cancelled searches cannot publish a result. Image-only wording requires OCR, which this operation does not perform.
- Source grants bind content version and ACL revision. Source and identity expiry, account disablement, membership changes and revocation invalidate execution authority. Cross-source authorization requires all referenced sources. The job and policy stores share a transactional database, and job operations compare the originating policy store ID, revision and exact source binding.
- Trusted source connectors can apply a complete source ACL observation atomically against the exact registered content version, source ACL revision and current tenant policy revision. Omitted grants are removed, changed grants advance the source ACL revision, and an unchanged grant set can renew the source lease without changing the source reference. The observation, expiry, policy epoch, grants and audit record commit together. Discovery and jobs use the resulting permissions through the existing authorization path; a browser revalidates its scope before restoring the previous view.
- An operator-triggered read-only HTTPS source connector synchronizes one customer-operated source and its complete effective per-subject ACL. An immutable connector binding and monotonic remote generation prevent source substitution and rollback. Every page binds the exact source version, byte length, issuer, complete permission count and canonical snapshot digest. The connector verifies two complete observations, independently verifies the pinned content digest, and publishes the immutable source object and current ACL under one policy transaction. Source changes, ACL changes and authoritative deletion advance the local authorization fence. Failed or incomplete observations leave the preceding authorization deadline intact. The same governed finance, document, integrity and report release paths consume the synchronized source.
- A loopback HTTP API runs a bounded local source-integrity worker. It reads an approved immutable object through a 128 KiB streaming buffer, independently computes SHA-256, verifies it against the requested registered version and completes a fenced durable job. The integrity and quality paths share one active worker slot. New work receives an unavailable response while the slot is busy. Same-key replay returns the earlier verified receipt. A new job and idempotency key request a fresh calculation.
- A managed CSV quality job runs the same production DuckDB/Python quality worker shipped with the signed desktop DataRuntime. The caller supplies the expected header interpretation and exact ordered field names. The service validates the entire source SHA-256 and physical identity, then calculates exact row, present and missing counts with the existing strict CSV reader. It verifies every count identity and the expected schema before publishing a content-addressed receipt. It rechecks the receipt hash, original request and verifying runtime identity, source identity and current authorization on replay. Completed results can retain their original signed runtime after an authorized host runtime upgrade. Fresh and unfinished calculations remain bound to their execution runtime.
- The managed quality worker runs in a macOS literal-file sandbox with no neighboring source reads, network access, arbitrary SQL, workbook writes or user code. It uses one DuckDB thread, a 512 MiB engine memory limit, no spill directory, a 768 MiB observed-process RSS watchdog and a 1 GiB admission reservation. The native memory-pressure check interrupts the worker on critical pressure and the internal disk reserve is 20 GiB. The job timeout applies to the isolated worker; source verification scans the input separately, with authorization and lease checks. An interrupted job can reread the source from the start. The pilot does not implement Linux workers or a full enterprise data-query language.
- Scoped job metadata, idempotency, resumable checkpoints and leased worker fencing. Actual integrity retries use a new stream after an expired lease or retryable failure. Cancellation fences the worker; the resource reservation lasts until the reader exits. The general admission scheduler has global and per-tenant limits and fair dispatch tests. Its multi-worker deployment remains later integration work; the single quality worker is already supervised and isolated.
- Audit events cover authenticated authorization decisions and durable job transitions. Local policy changes produce structured administration records transactionally. Job audit hash chaining and append-only triggers provide retained-chain verification. An authenticated workspace auditor can read bounded event pages across actors in that tenant and workspace, optionally filtering one exact opaque actor ID. The inclusive sequence boundary remains fixed across pages, and a separate access event records each audit read decision. Each actor retains a separately verifiable chain, including when an auditor reads across actors. Externally retained anchors and an independent organizational audit sink are still required for protection against a privileged host operator or deletion of the end of a chain.
- A shared workspace finance catalog manages immutable, source-version-bound metric declarations with independent review, exact declaration digests, compare-and-swap updates and retirement. A previous approved version stays active while a new declaration is pending. Activation and retirement take effect in the same protected transactional store as jobs and audit. Only the approved active version and its exact source can be used by an authorized member; the job publication transaction also verifies that definition. Approval of a declaration is separate from checking its physical schema and calculation.
- The managed finance engine uses the signed desktop DuckDB reader and typed comparison implementation to verify the entire CSV's unique, non-null row key, complete period and currency values and exact ordered schema, then make an exact additive calculation for an explicitly stated stored period and one currency. It preserves fixed decimal arithmetic, excludes other periods/currencies with exact counts, refuses missing matching amounts or overflow, and distinguishes a zero sum from no matches. The combined projection runs in one isolated worker. With an explicitly configured private scratch root, finance uses a 256 MiB DuckDB budget and bounded disk-backed temporary storage; the standard read-only mode uses the original 512 MiB bridge. Neither mode infers fiscal calendars, converts currency, or approximates record grain.
- Formal release of a previously verified CSV quality report is subject to a distinct `approver` with current read access to the source; the original job owner must retain export permission. The approval binds the exact artifact, requester destination, source versions, policy revision, requested lifetime and effective expiry. An identical idempotency key returns the same request. Approval consumption is atomic and single-use, with a chained audit record. The controlled JSON release is the operational effect of this pilot; the generic quality answer remains visible to the authorized job owner. A consumption receipt does not mean that an external system was written to.
- The original owner of a completed verified financial metric calculation may request independent approval for an editable CSV report and a typed JSON evidence file. The server creates a deterministic content-addressed artifact containing the exact UTF-8 bytes and SHA-256 of both files. CSV values use explicit textual type prefixes to preserve every decimal digit and prevent spreadsheet formula interpretation; the accompanying JSON contains the exact unmodified source-unit sum, count strings, approved definition, source binding and originating receipt and runtime. The reviewer opens and verifies both exact files before deciding. The service checks the active metric, original durable job, exact source identity, policy and approval in the SQLite approval transaction before granting or consuming the release. The browser verifies both file digests, downloads the actual approved bytes, and rechecks permissions before each download. Prior quality approvals continue through the same inbox.
- Authenticated session discovery lists the signed actor's current tenant/workspace memberships, policy revision and real workspace actions. A selected workspace page reveals only fresh, exact source grants and the applicable source actions. Pages are bounded and stale policy revisions require refresh. Capability responses derive configured job slots, analytical reservation and worker limits from the service; the absence of a managed runtime disables analytics and quality release. The gateway still authorizes each selected operation independently.
- Review inboxes provide paginated summaries of the actor's own metric drafts, the independently reviewable latest metric definitions, and live pending artifact-release approvals for the exact authorized source. Reviewers fetch the full declaration or verified report through the separate explicit review operation. The list itself contains no schema, report or cell content. Expired, already decided or revoked action requests disappear from the pending inbox.
- The finance worker now registers and scans the CSV using one combined, typed analytical projection. An independent profiler verified one aggregate-query CSV scan where 0.3.0 used two. The full integrity scan, global grain/period/currency checks, masked exact sum and coverage verifications remain. Previously completed finance receipts retain their original runtime and request digest binding. A currently authorized active definition can replay its exact prior receipt after the upgrade, without executing the old or new worker.
- An optional confidential OAuth authorization-code browser backend uses S256 PKCE, one-time browser-bound state, exact configured issuer and redirect origin, and the signed access-token verifier with an additional client-ID binding. Tokens remain in bounded server memory. The browser receives an opaque HttpOnly session cookie and a separate in-memory CSRF token. Operations check origin, session lifetime, signed token and current policy. In production mode the session cookie is Secure, host-bound and SameSite Strict; the pending login cookie is SameSite Lax to permit the provider's top-level callback. Sign-out and process restart invalidate local sessions, and a new login rotates credentials. No token refresh or provider-wide sign-out is implemented.
- The same service provides a managed browser workspace in English and Hebrew, including RTL layout, authorized workspace/source discovery, source integrity and CSV quality, managed financial declarations and exact calculations, independent review and formal report release, job status/cancellation and scoped audit. It operates through the existing typed and permission-checked API. Its availability depends on the explicit browser configuration, current permissions and installed managed runtime.
- Managed finance scratch allocation uses an administrator-selected private directory, an exclusive service lock, a durable owner-bound allocation ledger, per-job fenced directories, pinned volume and file identities, and an inherited worker lock that protects live scratch after an interrupted service. DuckDB receives an explicit temporary size cap and the sandbox grants writes only inside the exact job's scratch child. The supervisor checks logical and allocated temporary bytes and 20 GiB free-space reserves on both the selected volume and the Mac, alongside the 768 MiB RSS limit, one worker and existing lease/authorization checks. Cleanup verifies ownership and occurs before receipt publication. Unverified paths, missing or substituted volumes, quota breaches and lost authority fail closed. Completed receipts record engine memory, allocated job budget and sampled peak temporary bytes without disclosing scratch paths.
- An operator-managed directory lifecycle imports complete, expiring group membership snapshots under an immutable directory/issuer binding. Explicit group-to-workspace role mappings feed the same effective authorization and discovery queries as existing manual roles. Group membership can grant only its mapped role to a provisioned enabled account; content access still requires the exact source grant. Snapshot replacement, directory disablement and mapping removal take effect transactionally with policy revision and audit, and snapshot expiry bounds the execution context even without a subsequent policy mutation. Monotonic generation, observation time, canonical digest, and exact replay checks reject stale or inconsistent imports. Raw subjects and group identifiers are replaced by namespace-bound hashes in the policy store and audit. The operator can import a complete directory export or invoke the SCIM connector.
- The read-only SCIM directory connector uses an explicitly configured internal HTTPS endpoint, private CA and protected bearer credential. It requests paginated SCIM 2.0 Users and Groups, binds the operator-designated user identifier to the exact signed OIDC subject, cross-checks complete direct group membership in both resource collections, and compares two independent canonical observations. Inactive users are excluded from the resulting directory snapshot. A transaction verifies the exact pre-fetch directory generation and tenant policy revision before importing the fresh observation; incomplete, conflicting or failed reads leave the previous policy and expiry intact. The local TLS acceptance test uses the actual connector and live authorized integrity worker, including group revocation during execution.
- Operators can configure durable background refresh for either read-only connector. A single bounded service-root execution slot serializes automatic and explicit connector operations, and a pinned protected config, immutable schedule target and generation fence bind each run. Verified observation publication and scheduled-run success commit in the same policy transaction. Failed, interrupted or disabled refreshes cannot renew authorization. The local administrator can inspect current status and paginated run history, and the bilingual authenticated workspace shows refresh status for its own active directory memberships and selected authorized source. Scheduling is opt-in; existing deployments continue to use their explicit connector commands.
- Managed CSV schema discovery checks the entire authorized source digest and physical identity, then invokes the signed CSV reader in a supervised, read-only worker. It reports the detected header, ordered column labels and types, and whether the original header matches those labels exactly. The response contains no cell samples. A durable receipt is bound to the source and schema runtime; exact replay and status require current authorization. On the managed workspace's **Source fields** page, a member with the analyze grant can explicitly use detected fields for a quality check or use an exactly matching header for a new or revised metric declaration. Types and header detection can depend on the reader's sample. The quality and independently approved finance jobs still perform their own full-population checks, and a schema receipt cannot substitute for a verified quality or finance receipt.

## Build and verify offline

**Source edition.** Use the [offline gateway checks](GATEWAY.md) first. The longer procedure below includes operator-only steps that require separately prepared runtime and identity inputs.

With the pinned Rust dependencies present in Cargo's cache, run from the checkout:

```sh
cargo test --locked --offline -p souldex-enterprise
cargo build --locked --offline -p souldex-enterprise
tools/package-enterprise
binary=".private/enterprise-current/souldex-enterprise"
python3 crates/enterprise/tests/gateway_http.py "$binary"
python3.14 -IBS crates/enterprise/tests/document_search_http.py --binary "$binary"
python3 crates/enterprise/tests/audit_http.py "$binary"
runtime="$(cd SOULDEX.app/Contents/Resources/DataRuntime && pwd -P)"
python3.13 -IBS crates/enterprise/tests/pdf_search_http.py --binary "$binary" --runtime "$runtime"
python3 crates/enterprise/tests/quality_http.py --binary "$binary" --runtime "$runtime"
python3 crates/enterprise/tests/approval_http.py --binary "$binary" --runtime "$runtime"
python3 crates/enterprise/tests/finance_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/finance_export_http.py --binary "$binary" --runtime "$runtime"
python3 crates/enterprise/tests/session_http.py --binary "$binary" --runtime "$runtime"
python3 crates/enterprise/tests/browser_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/directory_http.py --binary "$binary" --scale
python3.14 -IBS crates/enterprise/tests/scim_directory_http.py --binary "$binary"
python3.14 -IBS crates/enterprise/tests/jwks_rotation_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/source_acl_http.py --binary "$binary"
python3.14 -IBS crates/enterprise/tests/source_connector_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/connector_schedule_http.py --binary "$binary" --browser
python3.14 -IBS crates/enterprise/tests/schema_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/reference_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/investigation_http.py --binary "$binary" --runtime "$runtime" --live-cancel
python3.14 -IBS crates/enterprise/tests/model_planning_http.py --binary "$binary" --runtime "$runtime" --browser
python3.14 -IBS crates/enterprise/tests/saved_comparison_http.py --binary "$binary" --runtime "$runtime" --browser
python3.14 -IBS crates/enterprise/tests/reconciliation_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/record_reconciliation_http.py --binary "$binary" --runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/record_reconciliation_http.py --binary "$binary" --runtime "$runtime" --spill
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime"
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --finance-export --reference-sources
SOULDEX_ENTERPRISE_DATA_RUNTIME="$runtime" cargo test --locked --offline -p souldex-enterprise actual_signed_worker_quality_and_literal_sandbox -- --ignored
SOULDEX_ENTERPRISE_DATA_RUNTIME="$runtime" cargo test --locked --offline -p souldex-enterprise actual_signed_worker_finance -- --ignored
SOULDEX_ENTERPRISE_DATA_RUNTIME="$runtime" cargo test --locked --offline -p souldex-enterprise actual_signed_record_worker_two_literal_sources_only -- --ignored
SOULDEX_ENTERPRISE_DATA_RUNTIME="$runtime" cargo test --locked --offline -p souldex-enterprise actual_signed_pdf_worker_literal_source_only -- --ignored
SOULDEX_ENTERPRISE_DATA_RUNTIME="$runtime" cargo test --locked --offline -p souldex-enterprise actual_signed_worker_spill_sandbox_and_inherited_lock -- --ignored
cargo test --locked --offline -p souldex-enterprise spill::mac::tests -- --ignored --test-threads=1
python3.14 -IBS crates/enterprise/tests/spill_acceptance.py --binary "$binary" --runtime "$runtime" --baseline --faults
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --managed-spill
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --directory-memberships --managed-spill
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --directory-memberships --managed-spill --schema-discovery
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --source-acl-snapshot
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --reconciliations
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --record-reconciliations
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --document-search
node crates/enterprise/tests/workspace_browser.mjs --binary "$binary" --runtime "$runtime" --pdf-search --document-search --reference-sources
```

The package command captures a private source archive comprising the Enterprise Cargo workspace and its packaging inputs, then builds against that frozen source using the locked local dependency cache in an isolated copy-on-write target directory when an existing cache is present. It independently verifies the captured source tree and archive before and after compiling. The signed executable, captured `source.tar.gz` and `source-manifest.json` are bound by SHA-256 in the installed release's `manifest.json`, along with the Git revision when available, captured-source dirty status, Cargo.lock digest, compile command, compiler versions and build environment. It validates signature, version and archive integrity and updates the private enterprise release link atomically. The package operation ends after installing the executable. The service starts through a separate explicit CLI action. Desktop installation and enterprise service data use their existing independent locations. Previous enterprise releases remain available. The current executable, manifest and local service state are excluded from Git. Captured source archives also remain private, inside the release directory. To reproduce the source, extract the release's `source.tar.gz` to a new private directory, verify the entries against its `source-manifest.json`, and use its `tools/package-enterprise` and the locked dependency cache. The source tree digest identifies the exact captured bytes even for a dirty working tree. A rebuild on a different toolchain or path may produce a different binary hash. `tools/workbench-checkpoint` also archives the Enterprise workspace along with Desktop and its required local PANTHEON extracts.

The HTTP acceptance tests generate disposable RSA keys with OpenSSL, create synthetic tenants and objects in private temporary service directories, and start and stop the actual loopback executable. They validate access-token rejection, scoped authorization, exact byte hashes, retry/idempotency, durability, source mutation and revocation, authenticated auditor isolation and stable pagination, real CSV quality counts, independently reviewed financial definitions, exact sums, single-use quality report approval, discovery/inbox authorization, and browser authorization-code and session behavior with a disposable local identity provider. The browser tests also exercise the production HTTPS configuration against a local TLS identity provider and forwarding proxy, with temporary trusted and untrusted certificate authorities. The optional signed-runtime tests check exact calculations and the hostile sandbox probe, including neighbor read, write, loopback and process denial, and cancellation on a lost lease. The runtime must come from an administrator-approved signed desktop app; the service pins and verifies its runtime identity and fails closed when unavailable. These tests use only synthetic local sources.

The workspace browser fixture uses the Playwright package resolved from the test, Chrome (or `CHROMIUM_BIN`) and Python 3.14. It starts the disposable local identity provider with separate member and reviewer accounts, restricts browser requests to numeric loopback, and tests the real rendered managed workspace. Use `--screenshots` with an empty private directory. Otherwise the fixture creates a fresh temporary directory and prints its location. Remove the captures when finished. The test exercises both English and Hebrew, a narrow RTL viewport, metric creation, independent approval and exact calculation, quality report release/download, audit and multi-tab sign-out/history invalidation.

The 0.2.0 release gate passed all 30 default Rust tests, the additional opt-in signed-runtime sandbox test, Clippy with warnings denied, and all three HTTP fixtures against the signed packaged executable. The quality fixture verified synthetic CSV populations of 100,001 and 31 records, including replay, changed object identity, wrong schema, revocation and receipt binding. These are scoped correctness and resource observations from one Mac; larger workloads have their own acceptance gates.

The 0.3.0 gate passed 45 default Rust tests, both opt-in signed-runtime tests, Clippy with warnings denied and all five HTTP fixtures against the signed packaged executable. The isolated finance fixture independently checked 100,001 records, 50,001 selected, and the exact decimal result `9007199255090992.999999975001` ILS. The managed HTTP fixture checked exact decimal amounts in explicit ILS and USD units, zero versus empty coverage, late duplicate or missing data refusal, role separation, version retirement/supersession, changed receipts, replay and revocation. All five successful finance HTTP calls in that synthetic fixture took 151–211 ms on this Mac. The peak sampled direct-child RSS was 81,362,944 bytes, with normal observed system pressure and one child at a time. These observations do not establish memory-limit behavior under stress, performance on 100 GB inputs, or production concurrency.

The 0.4.0 gate passed 51 default Rust tests, both opt-in signed-runtime tests, Clippy with warnings denied and all six actual HTTP fixtures on the signed optimized candidate, whose executable hash matches the installed package. A paired offline comparison of the signed 0.3.0 and 0.4.0 executables produced identical independently verified results in 16 requests, including source integrity hashing and receipt publication. Four alternating runs per version/file yielded median times of 255.3 → 213.7 ms on a 100,001-row/6,074,691-byte CSV (16.3% lower), and 603.1 → 488.3 ms on a 750,001-row/45,559,236-byte CSV (19.0% lower). Sampled child RSS peaks were similar (175,718,400 versus 174,800,896 bytes); all 460 pressure observations were normal. An untimed synthetic profile identified two versus one aggregate-query `READ_CSV` operators, excluding the integrity hash, header sniff and registration. It does not measure physical I/O. The same private database reopened under the new executable returned the exact old receipt from status and idempotent replay with no new claim, refused a changed period and revoked access, and ran a fresh job under the new fingerprint. Reproduce the paired/upgrade fixture using two explicitly selected signed builds:

```sh
python3 crates/enterprise/tests/finance_upgrade.py --baseline /path/to/0.3/souldex-enterprise --candidate "$binary" --runtime "$runtime"
```

These are small synthetic, normal-pressure results on this Mac. Managed scratch/spill, 100 GB+ financial acceptance, high concurrency and nonlinear SOUL improvement remain separate tests.

The 0.5.0 gate passed 58 default Rust tests, both opt-in signed-runtime tests and Clippy with warnings denied. All seven HTTP fixture families ran against the signed optimized executable, including the synthetic HTTPS provider, pinned CA and proxy. The actual Chromium workspace fixture passed with separate OAuth sessions for a member and a reviewer, exact approved metric `12.750000000000` ILS over 2 of 4 records, 3-row CSV quality with one missing quantity, independently reviewed report release and exact downloaded JSON, audit access, English/Hebrew RTL, and logout/history invalidation. The browser stored no access token and sent no bearer header. The HTTPS fixture refused an unrelated trust anchor before sending the token request. Organizational deployment, directory lifecycle and large managed workloads have separate acceptance gates.

The 0.6.0 signed managed spill acceptance used a disposable 606,400,129-byte CSV and an independent streaming exact-decimal reference over 8,000,001 rows. With the explicitly configured 256 MiB engine and 1 GiB scratch cap, the gateway returned the exact ILS sum `9007199272100993.000000000001` (4,800,001 matched, 3,200,000 excluded, zero missing and all 8,000,001 distinct) in 4.81 seconds including source hashing and receipt publication. Sampled worker RSS peaked at 489,193,472 bytes, and the independently sampled temporary usage reached 637,370,368 logical and 651,952,128 allocated bytes, matching the receipt. Idempotent replay took 2.13 ms with no additional claim. A read-only control and a 64 MiB scratch cap both failed safely as retryable operations, with no receipt; live cancellation after observed spill produced no result and cleaned the allocation. Killing only the disposable gateway caused its orphan worker to exit in 0.63 seconds; restart reclaimed the exact abandoned scratch and permitted a fresh authorized job. The interrupted job retained its unexpired lease until takeover became eligible; it published no receipt. All 534 submit pressure samples were normal and the minimum observed free disk was 24,527,499,264 bytes. No temporary data or allocations remained. This establishes a measured managed 578 MiB synthetic CSV workload on this Mac; a physical external-storage 100 GB+ managed workload, sustained pressure and large-scale concurrency still require independent acceptance.

Both default and scratch-configured Chromium workflows passed (English and Hebrew). The latter verified real resource evidence on a small four-row calculation that used zero temporary bytes; the workspace displayed the configured engine/storage budgets and exact zero-valued sampled observations. The 0.5.0 → 0.6.0 paired read-only regression retained the same finance runtime fingerprint and independently verified 16 results. When the baseline database reopened with scratch enabled, the old authorized result and idempotent replay returned the original receipt without a worker claim, a fresh request completed with the scratch-specific runtime and resource evidence, and revocation blocked both. The fixture can reproduce this configuration-preserving upgrade:

```sh
python3.14 -IBS crates/enterprise/tests/finance_upgrade.py --baseline /path/to/0.5/souldex-enterprise --candidate "$binary" --runtime "$runtime" --same-runtime --upgrade-spill
```

The 0.7.0 directory lifecycle acceptance against the actual signed gateway used two synthetic tenants, six accepted primary generations, identical actor/source identifiers in separate scopes, manual/derived role overlap, forged token group/role claims, explicit source grant enforcement, malformed and stale snapshot refusal, renewal and exact replay, disable/re-enable, expiry, restart and live revocation of a running 512 MiB sparse integrity job. No revoked receipt was published. The authenticated Chromium member and reviewer signed in through the disposable OAuth provider and received roles exclusively from the group snapshot. They completed the existing finance, report-approval, audit and configured-spill workflow in English and Hebrew. A fresh authoritative snapshot removed the member while retaining the reviewer. Actual browser resume and refresh removed the revoked scope and prior displayed results.

A separate synthetic scale run imported 100,000 subjects and 100,000 group membership edges, 6,800,245 administrative JSON bytes, in 0.697 seconds with 105,594,880 bytes sampled peak importer RSS and a 57,032,704-byte SQLite database. Only one account was separately provisioned. The signed gateway's first authenticated workspace request was 3.806 ms and the median of five subsequent requests was 1.785 ms; unprovisioned subjects remained denied. Synthetic raw subject/group markers were absent from database and audit output. This is one local, normal-pressure, single-active-account workload without a cache flush or concurrent request measurement, and requires separate real provider, group mapping and production capacity validation.

The complete 0.7.0 gate passed 66 default Rust tests, seven additional signed-runtime and actual allocation tests, Clippy with warnings denied, the seven existing HTTP fixture families and the new directory lifecycle/scale fixture. Both ordinary and directory-backed Chromium workflows passed. A paired 0.6.0 database upgrade preserved its exact read-only finance runtime and completed receipt, then executed a fresh bounded spill job. The full 8,000,001-row regression on 0.7.0 repeated the normal and fault paths, returning the independently verified exact sum in 5.10 seconds with 477,593,600 bytes sampled peak RSS and 677,740,544 bytes sampled allocated temporary usage. Cancellation, quota refusal, restart recovery, replay and residual-storage checks passed under normal observed pressure.

The 0.8.0 gateway passed 67 default Rust tests, seven opt-in signed-runtime/allocation tests and Clippy with warnings denied. The actual schema HTTP fixture verified ordered Hebrew and English labels, detected decimal/text types, headerless input, a normalized header distinguished from the physical header, a bounded over-wide declaration refusal, exact quality handoff, source scope, receipt replay across restart and revocation. A prior 0.7.0 quality receipt remained byte-identical and replayable without another claim. The actual Chromium workflow combined directory-derived permissions, configured spill, schema discovery, direct population of a metric draft, independent review, exact calculation and the Hebrew mobile schema-to-quality handoff. Existing authentication, audit, quality, approvals, finance, discovery and TLS/browser regressions passed. On this Mac the functional runs took place under macOS memory warnings, with the existing production resource safeguards in force. Large-input and directory-scale measurements remain those from the separately documented normal-pressure runs.


The 0.9.0 signed gateway passed the read-in-place HTTP acceptance with a separately selected source directory, SHA-256 registration, no copied payload, identical-import replay, refusal of symlink/directory selection, schema discovery, exact quality and approved finance calculations, cross-tenant denial, missing-source handling, explicit identical-content restoration, new content and ACL revision handling, restart and revocation. Policy audit contained three accepted import events and no source row contents. The observed isolated workers peaked at 76,955,648 bytes sampled RSS across seven child processes under macOS memory warnings. A separate upgrade fixture preserved the 0.8.0 quality receipt and the existing schema/quality handoff. The full authenticated browser flow used references in place of copied sources and completed in English and Hebrew, combining group-derived access, schema detection, configured scratch, review, calculations, quality release and live revocation. All 67 default and seven opt-in Rust tests passed, as did Clippy and the existing authentication, audit, TLS/browser, quality, approval, finance and discovery HTTP fixtures. The missing-file test exercises removal and restoration on the local volume; physical external-drive disconnection and the managed 100 GB workload still require suitable storage. Large-scale and fault-injection performance results remain the earlier normal-pressure measurements.

The 0.10.0 investigation acceptance exercised the actual signed runtime with independent decimal and quality reference results, exact values beyond 2^53, zero and no-match distinction, normalized and headerless sources, a 129-column source, malformed plans, stale policy, scope isolation, receipt tampering, changed sources, approved metric retirement and revocation. It verified one claim per completed child, exact idempotent replay after restart and durable cancellation. A separate live run fenced one claimed 512 MiB sparse-source verification and produced no receipt for the cancelled child. Across the functional run macOS reported warning pressure on 128 samples, 12 managed children with at most one simultaneous, and sampled peak child RSS of 82,673,664 bytes. All 67 default Rust tests, seven opt-in signed runtime/allocation tests and Clippy passed. Existing authentication, audit, TLS/browser, schema, reference, quality, approval, finance and session discovery HTTP regressions passed, including a 0.9.0 receipt-preserving upgrade. The final authenticated Chromium flow combined referenced sources, directory-derived access, configured scratch, schema discovery and both new guided investigations. It verified exact positive/negative period differences, no-match disclosure, Hebrew conjunction handling and ambiguous period clarification, mobile RTL and scrollable unwrapped decimal amounts, cancellation, scope changes, live revocation and logout. The prior normal-pressure 8-million-row and directory-scale performance measurements remain the relevant scale checks; this milestone did not repeat them or load a model under warning pressure.

The 0.10.1 gateway was tested across the actual signed desktop DataRuntime upgrade from 0.45.0 to 0.46.0. Completed schema and quality receipts, an approved quality report, and same-key requests preserved their prior evidence and did not create new claims. Fresh jobs used different verifying runtime digests and reproduced the exact results. Tampered receipts, changed sources, invalid input, failed prior-runtime job reuse and revocation were rejected. The actual investigation workflow, including a live cancellation of a claimed 512 MiB sparse source verification, also passed on the new runtime (118 sampled warning-pressure observations, 12 managed child processes, at most one concurrent, 85,426,176 bytes sampled peak RSS). Existing quality, finance, reference, approval and discovery HTTP fixtures passed. All 67 default Rust tests and Clippy passed, and the final signed runtime completed the full authenticated Chromium workflow with source references, group-derived permissions, spill, schema discovery and guided investigations.

The 0.11.0 comparison worker was exercised against signed 0.46.0 DataRuntime using real authenticated HTTP with a deterministic 100,001-row (7,783,797-byte) local CSV and four explicit periods. Across three alternating paired runs against the signed 0.10.1 gateway, median comparison latency decreased from 1,005.34 ms to 232.50 ms. Each fresh comparison used one worker claim instead of four, and exact replay created no claims. Sampled peak worker RSS was 93,421,568 B on the baseline and 99,385,344 B on the candidate (about 6.4% higher), within the existing watchdog; sampled physical footprint was 62,407,184 B and 68,190,736 B respectively. Every result matched an independent exact integer arithmetic oracle, including decimal magnitudes above 2^53, zero sums and no-match periods. The candidate reopened the earlier gateway database and replayed the original individual job IDs, receipt digests and typed child-status results. A new plan used one shared receipt; restart replay verified the identical bundle. The Mac reported warning memory pressure throughout the paired workload. A separate paired run on 750,001 rows (58,377,434 bytes) measured 2,167.07 ms against 594.08 ms, with the same four-to-one reduction in fresh worker claims and zero replay claims. Sampled peak RSS was 185,597,952 B against 192,741,376 B, about 3.85% higher. Sampled physical footprint was 154,288,728 B against 160,989,808 B, about 4.34% higher. The independent exact integer oracle, legacy upgrade/replay and restart passed. Managed scratch and read-only variants passed the same receipt, tampering, source mutation and revocation checks, including live cancellation during a claimed source verification and no leftover scratch allocations. The signed candidate also passed 69 default Rust tests, Clippy, existing authentication, audit, schema, reference, quality, finance, approval and session HTTP regressions and the full authenticated Chromium workflow (both languages and shared versus historical receipt semantics). The measured workloads are local bounded CSV fixtures; physical 100 GB enterprise acceptance remains a separate gate.

The installed 0.11.0 gateway was then tested with the signed 0.47.0 DataRuntime. The paired comparison upgrade fixture reopened both historical individual-period jobs and shared comparison receipts without new worker claims, retained their original receipt bytes, and verified a fresh one-worker comparison with the new runtime fingerprint against the independent exact oracle. The schema and quality upgrade, approval consumption, failure fencing, tampering, revocation, TLS and authenticated browser HTTP regressions passed with the new runtime. All seven additional signed-runtime and allocation Rust tests passed. The optional `--upgraded-runtime` argument to `crates/enterprise/tests/investigation_batch_upgrade.py` reproduces the comparison compatibility scenario with explicitly selected signed runtime directories.

The source ACL synchronization development gate passed authenticated loopback HTTP with disposable tenants, exact source and policy-epoch comparisons, permission replacement, reordered snapshot replay, unchanged ACL lease renewal, stale and malformed observation rejection, live revocation of an in-flight integrity job over a 512 MiB sparse source, and restart recovery. The independent tenant retained its grant to the identical source bytes. A Rust fixture injected an audit insertion failure and verified rollback of the source lease, grants, policy epoch and observation metadata before a successful retry. The actual Chromium workflow verified an independent reviewer's Hebrew workspace after a source ACL replacement, including concealment during scope revalidation, removal of the revoked source and the retained authorized workspace and source. The existing finance, quality, approval, directory membership and logout workflows also passed with the signed 0.47.0 DataRuntime. The administrative import remains a local integration primitive for a trusted customer connector.

The two-source aggregate comparison development gate executed independent approved budget and actual metrics through the real signed DataRuntime. The authenticated HTTP fixture checked exact decimal sums and their signed difference beyond binary floating-point integer precision, zero versus no-match periods, incompatible definitions and partial source grants before any worker claim, two immutable child receipts, status and replay without additional work, restart recovery, failed-child withholding and durable cancellation. Revoking the second source's ACL or retiring its metric while the first child streamed a 512 MiB sparse object fenced that child's completion. The signed 0.48.0 to 0.49.0 DataRuntime upgrade retained the original two receipt bytes and bound new results to the new runtime. A Rust arithmetic test covers a difference exceeding the signed 128-bit integer range. The actual Chromium workspace also compared the independently approved budget of 30.000000000000 ILS with the verified actual total of 12.750000000000 ILS, displayed −17.250000000000 ILS in English and Hebrew at desktop and mobile widths, reopened an earlier comparison by its exact plan ID, cancelled a prepared plan and hid the completed comparison when one source's ACL was revoked.

The record reconciliation development gate used independently computed Python decimal and set results against the actual supervised worker. The read-only and configured spill HTTP paths verified exact text key case, decimal key aliases such as `1` and `1.0`, equal and unequal matched amounts, each unmatched side, exact totals beyond binary floating-point precision, empty selected periods, duplicate keys outside the filter, missing selected amounts, incompatible approvals before job admission, one immutable combined receipt, digest tamper rejection, durable replay, live cancellation and cross-source ACL revocation. Signed 0.49.0 to 0.50.0 DataRuntime upgrade retained the completed record receipt bytes and fingerprinted fresh work independently. The previous signed 0.13.0 gateway's aggregate comparison receipts survived candidate gateway and runtime upgrade. An actual two-source worker sandbox probe admitted both literal source files and denied a neighboring read, writes to either source, network access and child execution. Chromium verified the bilingual record result, including one common mismatched key, one baseline-only key, one comparison-only key, three union keys and the exact −17.250000000000 ILS aggregate difference. The bounded development workloads verify this supported one-to-one workflow; managed capacity at physical 100 GB scale remains outstanding.

The native document retrieval development gate used independently enumerated UTF-8 source bytes, physical line locations and literal occurrences against authenticated loopback searches. It verified complete mixed TXT/Markdown scope, CRLF and multibyte quotations, bounded clipping and passage count, no-match and empty-file coverage, malformed Unicode and oversized-line refusal, one immutable private receipt, replay and restart, digest tampering, mutation of an empty selected source, cancellation and live revocation of the other source during a complete text scan. Actual Chromium acceptance found four matching English lines and five occurrences across two authorized documents while returning two passages, then verified a Hebrew result's source and physical line, narrow-screen display, durable reopen/cancellation and immediate concealment during source ACL revalidation. The independently authorized record and aggregate receipts created by signed 0.14.0 also survived candidate gateway and signed 0.50.0 to 0.51.0 DataRuntime upgrade. All 74 default Rust tests and Clippy with warnings denied passed.

The signed 0.14.0 gateway passed the configured-spill record HTTP acceptance across the 0.49.0 to 0.50.0 DataRuntime upgrade and the actual bilingual Chromium record and aggregate reconciliation workflows. All 72 default Rust tests passed, and the opt-in two-source sandbox and legacy aggregate receipt compatibility checks passed.

The signed 0.13.0 gateway passed the complete reconciliation HTTP fixture, the 0.48.0 to 0.49.0 DataRuntime receipt upgrade and the bilingual Chromium comparison, source revocation, finance, quality, approval and logout workflows. The default Rust suite passed 71 tests and Clippy passed with warnings denied.

The signed 0.12.0 gateway passed the source ACL HTTP acceptance and the authenticated bilingual browser workflow with the signed desktop 0.48.0 DataRuntime. The 0.11.0-to-0.12.0 schema and quality receipt upgrade also passed. The two desktop DataRuntime trees were byte-identical. The standalone directory-scale fixture still requires normal system memory pressure; the directory lifecycle was exercised through the browser workflow.

### Check tenant separation, crash recovery and queue limits

This check needs the gateway and a separately approved standalone worker. It creates two invented organizations in a temporary folder and takes a few minutes.

```sh
python3.14 -IBS crates/enterprise/tests/safety_boundaries_http.py \
  --binary "$binary" --runtime "$worker" --standalone-digest "$approved_worker_digest"
```

- **Tenants.** One complete workflow uses every API route. Each request is first sent unchanged by a member of the other organization who holds every role there. It must be refused and appear in the audit.
- **Release.** The gateway is killed around seven approved file releases. After the restart the owner must receive the exact approved files, and each approval must have been used once.
- **Queue.** One comparison runs and eight wait. The ninth waiting request must be refused without a record. An operator limit must keep room for the other organization, also after the gateway was killed.

The kill ends the process. The check does not cover a power loss or a damaged disk.

## Host administration

Run the executable under a dedicated local service OS account with an administrator-selected private directory (mode `0700`). The CLI accepts one bounded JSON administrative operation through stdin. It creates `enterprise.sqlite`, `objects/` and `receipts/` in the private directory. Neither these contents nor token/key material belong in Git.

```sh
binary=".private/enterprise-current/souldex-enterprise"
"$binary" admin /path/to/private-enterprise-service < account-operation.json
"$binary" serve /path/to/private-enterprise-service /path/to/identity.json 8765

# To enable CSV quality jobs on macOS, supply the validated runtime path.
runtime="$(cd SOULDEX.app/Contents/Resources/DataRuntime && pwd -P)"
"$binary" serve /path/to/private-enterprise-service /path/to/identity.json 8765 "$runtime" 120
```

The static identity document contains `issuer` (HTTPS), `audience`, `max_token_lifetime_seconds` (at most 3600), `keys_valid_until` (exclusive Unix seconds), and `jwks` (an administrator-approved JSON Web Key Set with RSA signing verification keys of 2048–4096 bits and exponent 65537). The pilot rejects ID tokens and requires an `at+jwt` access-token profile. A customer's actual IdP token format, signing key lifecycle and provisioning flow must be tested. The HTTP listener binds exclusively to `127.0.0.1`; a second service process using that same private directory is refused.

### Dynamic HTTPS signing-key rotation

The operator can enable scheduled key retrieval by using the following alternative identity document. The configured issuer and audience remain the exact resource-server identity. The JWKS URI and CA are explicit operator pins. The provider publishes a complete JWK Set containing its public signing keys, and tokens identify the signing key with the JOSE header `kid`. [JSON Web Key (RFC 7517)](https://www.rfc-editor.org/rfc/rfc7517.html) · [OpenID Connect Core, signing-key rotation](https://openid.net/specs/openid-connect-core-1_0.html#RotateSigKeys)

```json
{
  "issuer": "https://identity.example.invalid",
  "audience": "managed-data-api",
  "max_token_lifetime_seconds": 600,
  "jwks_refresh": {
    "jwks_uri": "https://identity.example.invalid/approved-jwks",
    "ca_certificate_file": "/path/to/private-service/identity-ca.pem",
    "refresh_interval_seconds": 30,
    "freshness_seconds": 300
  }
}
```

The file uses either the dynamic `jwks_refresh` object or the static `jwks` and `keys_valid_until` fields. Dynamic mode requires a fresh successful HTTPS observation before the service starts listening. The CA file must be an absolute protected regular file owned by the service user or root. The connector verifies TLS using that explicit trust anchor, uses the exact configured URI, disables redirects and ambient proxies, and bounds the response to 1 MiB and 64 keys. The polling interval is 1–300 seconds and the key freshness window is 2–3,600 seconds, with a shorter polling interval than freshness. Authentication performs local signature and claims verification. Unknown key IDs receive a denial without triggering a network request. New signing keys therefore need to be published early enough for the scheduled provider poll.

Each successful refresh validates the entire response and installs an atomic set of eligible RS256 keys. Identical mathematical keys with the same key ID and issuer/audience binding retain their signing-key lease continuously. Omitted keys and same-ID replacements withdraw the preceding lease. A complete empty eligible keyset withdraws all signing keys. An earlier withdrawn key may be explicitly republished, but it receives a new lease and requires tokens issued at or after the new lease's activation. Restoring a key after its freshness window expired follows the same rule. Malformed, partial, duplicate, unavailable, untrusted or redirected responses leave the previous keyset and exclusive expiry intact. Once that expiry passes, authentication fails until a complete fresh observation succeeds.

The private policy database records an append-only generation, keyset and trust digests, observation/expiry and counts of added, retained and withdrawn key identities. It records opaque key lease identities independently of token subjects and credentials. Existing authenticated browser sessions survive continuous refresh of their exact key until their token or session lifetime ends. Withdrawal or expiry immediately narrows the corresponding principal and execution-context authority, and active job receipt or approval transactions verify the live durable lease. Previously completed calculation receipts still use their original result provenance, subject to current authenticated source authority. New artifact-release requests and decisions bind their requester and reviewer signing-key leases. A withdrawal invalidates an outstanding approval even if the same actor subsequently authenticates using another key. The existing static deployment can replay its legacy approvals; a transition to dynamic mode requires a new independent approval for legacy requests lacking signing-key bindings.

The trusted OS operator can inspect the current generation and its freshness without obtaining credentials or key IDs.

```sh
printf '%s\n' '{"operation":"identity_keys_status"}' | "$binary" admin "$service_dir"
```

The private TLS fixture `jwks_rotation_http.py` verifies actual additions, removals, same-ID replacements, restored-key issuance fencing, failed observations, startup TLS denial, live integrity worker cancellation, formal quality and finance release fencing, durable restart continuity, and actual OAuth browser session retention and revocation. The offline browser and previous signed financial approval fixtures exercise static compatibility.

### Managed browser workspace

The browser mode is enabled by an optional protected administrator configuration file. Register a confidential authorization-code client with the identity provider, permitting S256 PKCE, client-secret Basic authentication, the exact redirect URI `https://workspace.example.invalid/auth/callback`, and access tokens for the audience in the identity document. The access token must meet the existing signed JWT profile and include the configured `client_id`. Configure the provider's actual delegated API scope, issuer and endpoints. The following host names and scope are placeholders:

```json
{
  "public_origin": "https://workspace.example.invalid",
  "issuer": "https://identity.example.invalid",
  "authorization_endpoint": "https://identity.example.invalid/authorize",
  "token_endpoint": "https://identity.example.invalid/token",
  "client_id": "registered-confidential-client-id",
  "client_secret_file": "/path/to/private-service/client-secret",
  "scopes": ["managed-data"],
  "allow_loopback_http": false
}
```

The issuer must exactly match the identity document. The service accepts protected regular configuration files owned by the service account or root without group or other write access. The separate secret file must be an absolute path to a regular file owned by the service account, with no group or other permissions. Store its contents using host secret provisioning and keep them out of repositories, command lines, and logs. The HTTPS transport uses native trust anchors; an optional `ca_certificate_file` can designate an administrator-provided PEM trust anchor. The token exchange is bounded, refuses redirects and retries, and only communicates with the configured token endpoint.

```sh
"$binary" serve /path/to/private-enterprise-service /path/to/identity.json 8765 "$runtime" 120 /path/to/browser.json
```

Use `-` in place of the runtime argument for an integrity-only browser workspace. For the HTTPS origin, the organization's approved TLS reverse proxy must forward to the private listener while preserving the exact public `Host` header, restrict direct listener access, enforce HSTS and omit authorization headers, cookies, and callback query parameters from logs. Open `/workspace` on the configured origin and sign in through the provider. Browser login, session and logout are same-origin routes; authenticated API requests include `X-SOULDEX-CSRF`. Browser sessions expire no later than the signed access token, token-response lifetime and one hour. Local sign-out removes local credentials. Session data are process-local and ephemeral; reauthentication is required after restart. The provider's global session and existing API bearer clients have independent lifetimes. The explicit `allow_loopback_http` setting permits only a fixed numeric `127.0.0.1` origin and loopback provider endpoints for disposable acceptance tests; it must remain false for a managed deployment.

Refer to the OAuth security requirements in [RFC 9700](https://datatracker.ietf.org/doc/html/rfc9700) and [RFC 9068](https://datatracker.ietf.org/doc/html/rfc9068) and the organization's security configuration. Real customer identity interoperability, key renewal, TLS/reverse-proxy operation and directory lifecycle require separate customer-environment verification.

### Optional managed model-assisted investigation planning

Model-assisted planning is available when a signed managed DataRuntime is configured and the operator supplies a protected planner configuration to `serve`. An approved Ollama-compatible inference service runs separately under the organization's control. For an on-host service, an example configuration is below; replace the model and digest with the exact approved installed model and its lowercase SHA-256 as reported by `GET /api/tags` on that service. The digest of an Ollama model manifest is the provider-reported artifact identity. The gateway verifies the exact name and digest before and after each inference. Verify and control access to the model store and inference service at deployment time.

```json
{
  "endpoint": "http://127.0.0.1:11434",
  "model": "qwen3:4b-instruct",
  "model_sha256": "<64 lowercase hex digits of the approved model digest>",
  "allow_loopback_http": true,
  "ca_certificate_file": null,
  "bearer_token_file": null,
  "timeout_seconds": 120
}
```

HTTP is restricted to an explicitly enabled numeric loopback endpoint with a fixed port. For an approved internal HTTPS inference endpoint, set `allow_loopback_http` to `false`, supply its absolute private PEM CA certificate path and protected bearer-token file, and use the exact approved HTTPS origin. The transport disables ambient proxies, public trust anchors, redirects and automatic retries. Browser requests cannot select providers, models, credentials or network routes. Configuration is validated locally without calling the inference service. No model is fetched or installed by the gateway.

```sh
"$binary" serve /path/to/private-enterprise-service /path/to/identity.json 8765 "$runtime" 120 /path/to/browser.json - /path/to/planner.json
```

Replace the `-` immediately after the browser configuration with the finance scratch configuration when enabled. A deployment that omits the planner configuration retains the existing guided investigation conversation.

The configured service must implement `GET /api/tags` with model name, exact model identity and digest, and `POST /api/chat` with a complete JSON-schema constrained non-streaming assistant response. It receives a system instruction and one JSON-encoded user message containing the question, the selected source ID, and current approved metric IDs, display names, versions, currencies/scales and period grain/types for that source. The gateway sends no tenant/actor/workspace IDs, source bytes, user access tokens, raw schema or other sources' metadata. Questions are limited to 1,024 characters and 4,096 UTF-8 bytes. A catalog larger than 32 active approved metrics or a combined serialized user message over 6 KiB is refused instead of planning against incomplete metadata. The client uses an 8,192-token context, 512-token output limit, temperature zero, one in-flight planning request per service, bounded 1 MiB tag and 64 KiB chat responses, and a whole-request timeout from 5 to 180 seconds. The operator must configure an isolated inference service with compatible execution, access and prompt-log retention policies for the organization's data. The model is never called from a connector or background user-data ingestion task.

The preview route is `POST /v1/planning/preview` with `scope` containing the exact `tenant`, `workspace`, `source`, `policy_revision`, and a 32-character lowercase hexadecimal `plan_id`, and `question` containing the submitted text. Its response contains the same scope, model name and digest, `state` of `ready` or `clarify`, nullable typed `plan`, nullable approved-definition digest and a bounded clarification reason. Only a profile or one approved additive metric comparison over 2–12 distinct exact period literals explicitly present in the question can be proposed. The service uses the current approved metric IDs directly in its output schema. It verifies the original literal period order and refuses omitted year-like values, an explicitly different named metric, incompatible period types, signing-key or catalog changes and current policy changes before returning the typed proposal. The response distinguishes a model-requested clarification from an independently rejected proposal. An initial scope check also recognizes explicit competing source/workspace references and selected-scope mismatches in English/Hebrew, including named or quoted alternate source identifiers. It returns `scope_unsupported` without contacting the model or looking up foreign resources. These bounded language checks are conservative; every displayed plan and confirmation remains bound to the exact current selected source. Arbitrary model-emitted text, other operation kinds, external source identifiers, invented periods, duplicate aliases, tool calls, changed model identity and partial/truncated replies cannot become a published plan. A clarification asks the user to specify the supported intent or exact periods. This preview is advisory and does not claim a verified analytical result.

The bilingual investigation composer displays the exact proposed source, approved metric/version and period values and model digest. Only after a user chooses the separate confirmation action does the browser submit the normal typed `investigations/run` request, using its existing verified execution and receipt mechanism. The model cannot call the job or approval APIs. The user can cancel while planning via `POST /v1/planning/cancel` with the same scope object. The gateway drops an unfinished request when cancelled, timed out or revoked; the approved inference service may independently finish its computation, but no resulting preview can be returned. A concurrent change to the approved metric catalog also invalidates the in-progress preview. Preview/cancellation audit metadata and reason codes contain no submitted question or raw model output. There is no persisted preview cache or automatic model retry.

Run the disposable controlled transport acceptance using `model_planning_http.py` with `--browser` for live English/Hebrew preview and separate verified execution in Chromium. The accepted `--previous-binary` option seeds the same policy/catalog and legacy receipt through the previous signed gateway. Qualification against a real pinned local model is a separate opt-in run with `--actual-planner-config` pointing to its approved config. It grades the exact operation, selected metric and periods for bilingual synthetic cases and expected clarification for unsupported or underspecified requests. Model capability should be qualified for each deployment and approved workflow using independent business reference cases; a model name or endpoint configuration alone supplies no measure of planning accuracy. The initial bounded qualification of the approved Qwen3 4B Instruct pack (`0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0`) yielded 5/8 exact outcomes. Both profiles, both required clarifications and the English actual-expenditure comparison were correct; three comparison requests received safe clarifications. No wrong plan was published. Native memory pressure remained normal and the isolated model process was stopped. The initial implementation used catalog aliases and was revised to constrain output directly to exact metric IDs. The corrected schema was tested in a second isolated run. All 8/8 original cases received the exact expected operation, metric and periods or required clarification. Two independently authored scope/ambiguity questions yielded 1/2 correct outcomes. The Hebrew multi-metric request was independently rejected, while the English request for another workspace was incorrectly interpreted as a comparison against the selected authorized source. The combined result was 9/10, with no foreign-resource access or unconfirmed execution. Native memory pressure was normal and the model process was cleaned up. The explicit scope preflight was then added and the observed incorrect case, fresh English/Hebrew alternate-source cases and ordinary selected-source controls were replayed through the controlled gateway and browser. No further real-model qualification was performed for that correction. Model planning remains opt-in; these bounded synthetic results do not qualify automatic model enablement. The `--qualification-set holdout` and `--qualification-set combined` options exercise the two fresh synthetic cases separately or with the original eight.

### Managed temporary storage for large financial jobs

Finance scratch is opt-in. Create a dedicated, empty, canonical directory owned by the service account with mode `0700`. It may reside on an explicitly selected external SSD or on a sufficiently large internal volume. The directory is exclusively reserved for this service's temporary allocation ledger and job subdirectories. Place the following protected configuration outside the repository, setting the absolute directory and per-job maximum in bytes according to available capacity:

```json
{
  "root": "/path/to/dedicated/private-finance-scratch",
  "max_job_bytes": 1073741824
}
```

```sh
"$binary" serve /path/to/private-enterprise-service /path/to/identity.json 8765 "$runtime" 120 - /path/to/spill.json
```

Use the protected browser configuration in place of `-` to enable both capabilities. A managed runtime is required. The scratch directory is bound to this service's policy-store identity and its verified root and volume identity, with recovery of owned, inactive allocations on startup and before subsequent allocation. An orphan still locked by a worker prevents unsafe reuse. Disk or volume identity changes, missing roots at startup, allocation mismatches and ambiguous remnants require the operator to restore a verifiable root; unknown files are preserved. No source directory, receipt directory or arbitrary caller path becomes writable. A selected disk can share the Mac's APFS capacity, so the internal reserve is still checked during every worker heartbeat. Allocate a budget based on tested analytical workloads, since temporary bytes can exceed input size. The configured DuckDB cap and sampled aggregate filesystem/RSS watchdogs enforce separate limits; the latter are observations, and a dedicated OS volume quota is required for a hard aggregate disk cap. Scratch is retired after each supervised worker exits, even when execution fails. A completed calculation can replay its original receipt without allocating new scratch.

The supported local administrative operations include `account`, `role`, `source`, `import_reference`, `grant`, `revoke`, `audit`, `policy_audit`, `directory_configure`, `directory_role_mapping`, `directory_snapshot`, `directory_status`, `identity_keys_status`, `source_acl_status`, `source_acl_snapshot`, `source_connector_status`, `connector_schedule_configure`, `connector_schedule_disable`, `connector_schedule_status`, and `connector_schedule_runs`. The HTTP acceptance tests are complete executable examples of provisioning. Roles are explicit `member`, `policy_admin`, `auditor`, `operator`, `approver`, and `metric_reviewer` workspace assignments. Review roles require the exact source read grant in addition to the role. The local CLI is a trusted OS-operator administration surface. The authenticated auditor role can read its workspace's event metadata through the loopback API. Remote policy administration, connector management and audit retention delegation are later work.

### Authoritative directory group lifecycle

Four additional trusted `admin` operations are available. All use the same private service database and operating-system operator authority. Register one stable directory ID for one exact HTTPS access-token issuer. Map the actual stable group identifiers exported by that directory to explicit workspace roles. An existing local `account` operation is still required to provision the exact issuer and signed token subject; the `source` and `grant` operations define authorized content independently. Never substitute a display name or an email for the signed token subject unless the verified identity provider explicitly uses it as its immutable subject.

```json
{
  "operation": "directory_configure",
  "tenant": "organization",
  "config": {
    "directory_id": "workforce",
    "issuer": "https://identity.example.invalid",
    "enabled": true
  }
}
```

```json
{
  "operation": "directory_role_mapping",
  "tenant": "organization",
  "mapping": {
    "directory_id": "workforce",
    "group_id": "approved-directory-group-id",
    "workspace": "finance",
    "role": "member",
    "enabled": true
  }
}
```

The snapshot operation accepts a complete authoritative listing. The following timestamps must be replaced with the export's actual Unix-second observation and expiry; validity is bounded to one hour from observation, and the importer must use an increasing generation for each changed snapshot.

```json
{
  "operation": "directory_snapshot",
  "tenant": "organization",
  "snapshot": {
    "directory_id": "workforce",
    "issuer": "https://identity.example.invalid",
    "generation": 1,
    "observed_at": 1797618000,
    "valid_until": 1797619800,
    "complete": true,
    "members": [
      {"subject": "issuer-resolved-synthetic-subject", "groups": ["approved-directory-group-id"]}
    ]
  }
}
```

`directory_status` takes `tenant` and `directory_id` and returns the active/expiry state, generation, digest and aggregate counts. Snapshot import accepts at most 16 MiB of administrative JSON, 100,000 subjects, and 200,000 group memberships per transaction. Exact active replays are idempotent, including reordered equivalent data; they do not renew the expiry. Partial, expired, stale-generation and issuer-mismatched imports fail with the prior policy unchanged. An empty complete snapshot removes all membership edges for that directory. Disabling a mapping removes only that origin of a role; another current origin or explicit manual role remains effective. Disabling a directory invalidates its lease; reenabling it requires a fresh higher-generation export. Master account disablement revokes every origin, and source grants remain an independent requirement. Issuer-bound token claims such as `groups` cannot provision any roles.

For manually imported snapshots, the operator's importer is responsible for authoritative export completeness, nested group resolution and linking the actual signed issuer/subject to stable directory membership. The service performs local role resolution and enforces snapshot expiry without remote calls. Each changed snapshot advances the existing tenant-wide policy epoch, so concurrent jobs and approvals must reauthorize, even when a newer snapshot contains unchanged memberships. Equivalent same-generation replay has no policy effect. Manual grants and audit provenance are preserved.

### Read-only SCIM directory synchronization

After configuring the directory and mapping its stable SCIM group IDs, the trusted OS operator may synchronize it directly from an approved SCIM 2.0 service. The connector uses the Users and Groups resources, paginated list response metadata, explicit access-token subject mapping and direct membership data described in the SCIM specifications. [SCIM core schema (RFC 7643)](https://www.rfc-editor.org/rfc/rfc7643.html) · [SCIM protocol (RFC 7644)](https://www.rfc-editor.org/rfc/rfc7644.html)

Create a configuration file protected from other users' writes. The following example uses fictitious endpoints and paths. Set `subject_attribute` to `external_id` only if the customer has verified that each SCIM `externalId` exactly equals that user's immutable OIDC access-token `sub` for the configured issuer. Use `id` if the SCIM resource ID has that verified relationship. The connector does not infer the mapping from username, email or display attributes.

```json
{
  "tenant": "organization",
  "directory_id": "workforce",
  "issuer": "https://identity.example.invalid",
  "base_url": "https://directory.example.invalid/scim/v2",
  "ca_certificate_file": "/private/config/directory-ca.pem",
  "bearer_token_file": "/private/config/directory-read-token",
  "subject_attribute": "external_id",
  "page_size": 100,
  "freshness_seconds": 300
}
```

The CA and credential paths must be absolute, administrator-controlled regular files with no final symlink. The bearer file must be owned by the invoking service user and accessible only to that user, such as mode 0600. It contains the actual read-only connector credential, optionally terminated with a single newline. The HTTPS client trusts only the explicitly supplied CA, verifies the endpoint hostname, disables redirects and ambient proxies, and makes bounded GET requests to the configured Users and Groups paths. The credential is sent only as an authorization header and is excluded from output and audit logs.

```sh
".private/enterprise-current/souldex-enterprise" sync-scim "$service_dir" "$scim_config"
```

The supported provider profile must expose every user with an explicit Boolean `active` and complete `groups` array, as well as every group with an explicit complete `members` array. A group with no members uses an empty array. Each group-side edge must resolve to a user and agree with the user-side direct membership; group resource IDs, user IDs and the selected subject mapping must be unambiguous. Unresolved references, nested or indirect members, missing arrays, duplicate identifiers or edges, inconsistent total counts, skipped pages, incomplete responses, failed TLS/HTTP and divergent observations all prevent publication. An explicitly empty directory listing is valid. The operator must verify that the customer's connector credential has complete visibility and that both provider collections expose their full direct-membership graph.

The connector requests a page size from 1 to 500, limits each response to 4 MiB, each complete observation to 64 MiB, and each resource traversal to 4,096 pages and 100,000 resources. The existing directory membership limits remain in force. Both complete observations must finish within 120 seconds and their canonical membership data must agree. The observation's validity begins at the first fetch, with a configured lifetime of 1–3,600 seconds. The service computes the next generation from the current directory and requires its exact durable status and tenant policy revision to still match inside the import transaction. The command returns only aggregate counts and the new directory status/digest. Expired, inactive or removed users lose directory-derived roles, including during a running job. Explicit local accounts, independent role origins and source grants continue to determine authority.

The operator can rerun the command before expiry or configure the durable refresh scheduler described below. A successful refresh creates a new generation and policy revision. A failed refresh preserves the previous observation and its original expiry, so inaccessible provider data cannot silently extend authority. Two matching complete observations provide a bounded consistency check; provider-specific snapshot consistency and visibility must be validated during customer integration. SCIM nested groups, provider-specific schema extensions and LDAP require further connector adapters.

The local TLS acceptance command `scim_directory_http.py` verifies actual read-only HTTPS transport with a disposable CA, protected credentials, varied pagination, reciprocal memberships, both subject mapping modes, rejected incomplete and changing data, policy compare-and-swap, inactive-user removal, live native-worker revocation, lease expiry and restart. With `--previous-binary`, it also verifies synchronization from the previous signed gateway's manually imported directory snapshot.

### Synchronizing a complete source ACL

After a source is registered, the trusted local operator or connector can read its current policy binding using `admin` with the following operation.

```json
{
  "operation": "source_acl_status",
  "tenant": "organization",
  "workspace": "finance",
  "source_id": "ledger"
}
```

The result includes the exact `source`, `policy_revision`, lease expiry, number of registered read grants and previous observation digest and time. Use these exact source and policy revision values as the compare-and-swap inputs for a complete ACL listing. The connector maps its identities to the opaque actor IDs already provisioned in that tenant. Each granted actor appears once with explicit `read: true` and its analyze/export authority. An empty listing is a complete removal of source grants. Replace the following timestamps, source and actor digest with those from the actual observation and registration.

```json
{
  "operation": "source_acl_snapshot",
  "tenant": "organization",
  "workspace": "finance",
  "snapshot": {
    "expected_source": {
      "id": "ledger",
      "version": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "acl_revision": 1
    },
    "expected_policy_revision": 5,
    "observed_at": 1797618000,
    "valid_until": 1797619800,
    "complete": true,
    "grants": [
      {
        "actor": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "read": true,
        "analyze": true,
        "export": false
      }
    ]
  }
}
```

The complete listing replaces the source's existing grants, including grants entered individually by a trusted operator. A stale source, policy revision or observation time, incomplete listing, duplicate or unknown actor, expired lease or invalid permission rejects the entire import. The same tenant-wide policy epoch fences jobs, approvals and browser discovery. If the grant set changes, its source ACL revision advances once; all subsequent consumers require the new exact reference. If the listing is unchanged, lease renewal preserves that ACL revision while advancing the policy epoch. An immediately repeated equivalent snapshot, including reordered actor entries, returns the same digest and status without extending the lease or advancing policy. A later policy mutation requires a fresh status and observation. The snapshot accepts up to 100,000 grants within the existing 16 MiB administrative input bound, with an expiry up to one hour after observation.

The operator retains the complete authoritative export for audit reproduction. The policy audit records the two source bindings, observation and expiry, canonical digest and changed-grant counts. Account enablement and workspace roles remain independent restrictions. The managed browser has no source ACL write endpoint. The read-only customer-operated source adapter below also synchronizes content versions and permissions directly.

### HTTPS source and authoritative ACL synchronization

The customer-operated adapter provides an explicit contract for one stable remote source, such as an internal file or a report exported from a managed system. It resolves the source system's effective permissions, including group inheritance, explicit denies, and classifications, before exposing a complete per-subject grant set. Every returned subject must be the exact OIDC access-token `sub` for the configured issuer and must already have a provisioned local account. Workspace roles and master account enablement remain independent. The adapter uses its own approved, read-only credential. It does not receive user access tokens from the workspace.

Create a protected operator configuration using the following shape. The source identity is stable even when its content changes. Tenant, workspace, local source ID, and remote source ID are nonempty ASCII identifiers with up to 128 characters using the service's identifier alphabet. The immutable connector binding covers the exact configured issuer, normalized base URL, remote source ID and local scope.

```json
{
  "tenant": "organization",
  "workspace": "finance",
  "source_id": "ledger",
  "remote_source_id": "approved-ledger-id",
  "issuer": "https://identity.example.invalid",
  "base_url": "https://source-adapter.example.invalid/api/v1",
  "ca_certificate_file": "/private/config/source-ca.pem",
  "bearer_token_file": "/private/config/source-read-token",
  "page_size": 100,
  "freshness_seconds": 300,
  "max_source_bytes": 268435456
}
```

The CA and bearer files follow the protected-file rules of the SCIM connector. The bearer is private to the service account. HTTPS uses only the configured CA, exact endpoint paths, and bounded GET requests, with redirects and ambient proxies disabled. The following protocol is implemented by the customer-operated API and verified by the disposable local TLS acceptance provider.

#### Snapshot endpoint

`GET /api/v1/sources/approved-ledger-id/snapshot?start_index=0&limit=100` returns HTTP 200 with `application/json`. Every page repeats the identical immutable snapshot header. The example below uses illustrative digest placeholders. The adapter must provide the real lowercase 64-character SHA-256 values.

```json
{
  "snapshot": {
    "schema": "souldex-source-snapshot-v1",
    "remote_source_id": "approved-ledger-id",
    "issuer": "https://identity.example.invalid",
    "generation": 12,
    "state": "active",
    "version": "<SHA-256 of exact source bytes>",
    "bytes": 12345,
    "complete": true,
    "total_grants": 1,
    "snapshot_sha256": "<canonical snapshot SHA-256>"
  },
  "start_index": 0,
  "grants": [
    {"subject": "immutable-issuer-subject", "read": true, "analyze": true, "export": false}
  ]
}
```

Advance `generation` whenever the effective permission set, content version or deletion state changes. Each generation is immutable. Subsequent pages begin at the exact number of grants already returned, with at most the requested limit. They contain every effective read grant in any stable pagination order. Each subject appears exactly once. Use `read: true` for granted subjects and omit denied subjects from the complete listing. A document deletion is an explicit `state: "deleted"` snapshot with `version: null`, `bytes: null`, `total_grants: 0` and an empty grant array. Its newer generation remains a durable tombstone even if the local source has never existed.

The canonical digest is calculated from the complete header and all grants, independently of page order and JSON escaping. The adapter and connector use the following encoding. A framed string is its exact UTF-8 byte length as an unsigned eight-byte big-endian integer followed by its bytes. No case or Unicode normalization is applied.

1. Begin SHA-256 with the literal UTF-8 bytes `souldex-source-snapshot-v1`.
2. Append framed `remote_source_id`, framed `issuer`, the eight-byte big-endian `generation`, framed `state`, and framed `version` (an empty string for deletion).
3. Append eight-byte big-endian `bytes` (zero for deletion) and `total_grants`.
4. Sort the complete grant list lexicographically by each subject's exact UTF-8 bytes. For each grant append its framed subject and three single bytes for read, analyze and export, using 0 or 1.
5. Encode the SHA-256 digest as lowercase hexadecimal.

The connector verifies page counts, progress, exact repeated metadata, subject uniqueness, the final canonical digest, and both complete observations. Missing or contradictory pages, unknown accounts, partial HTTP responses, mismatched digests, ambiguous permissions and divergent observations fail without advancing authority.

#### Content endpoint

For a new content digest, the connector requests `GET /api/v1/sources/approved-ledger-id/content?generation=12&version=<SHA-256>`. The provider must return HTTP 200, `Content-Type: application/octet-stream`, a strong quoted `ETag` equal to the exact lowercase content SHA-256, and `X-Souldex-Snapshot-Sha256` equal to the snapshot digest. The response body contains the original immutable bytes. Compression and partial-range responses are refused. The connector streams into a private temporary file and verifies the declared byte count and SHA-256, then independently rereads the staged physical bytes before publication. An already registered, exact previously stored object or reference is independently rehashed and reused without downloading another copy. A changed or unavailable existing physical binding fails closed and can be restored using the existing exact reference repair operation.

Each snapshot page is limited to 4 MiB, each complete observation to 64 MiB and 4,096 pages, and the complete grant count to 100,000 provisioned subjects. The configured page size is 1–500. The content bound is operator-configured up to 1 GiB, and new downloads maintain the service's 20 GiB disk reserve. Both full observations and content verification share a 180-second synchronization budget. The freshness deadline begins at the first fetch, with an exclusive configured lifetime of 1–3,600 seconds.

#### Operation and policy behavior

```sh
"$binary" sync-source "$service_dir" "$source_config"
printf '%s\n' '{"operation":"source_connector_status","tenant":"organization","workspace":"finance","source_id":"ledger"}' | "$binary" admin "$service_dir"
```

The command can register a new source, adopt an existing registered source, replace its content, renew its ACL, or revoke it through a verified deletion. Publication compares the exact pre-fetch source and connector status and current tenant policy revision in one transaction. The provider generation and canonical digest are retained permanently as the rollback highwater. Identical content and ACL keep the local ACL revision while a fresh observation advances the policy epoch and exclusive lease deadline. A version change, changed effective grant set, deletion or restoration advances the local source ACL revision. This fences previous source references, ongoing jobs and outstanding approvals through the existing gateway authorization path. Old content-addressed objects may remain in protected storage for receipt provenance.

Once synchronized, the connector is the source's authority for lease renewal and effective grants. Manual widening, version replacement and manual ACL snapshot operations are denied for that source. An operator may still revoke a source or withdraw a particular grant immediately. A later explicit connector synchronization can restore the current provider-authorized set. Exact physical reference repair is allowed with the same source version, ACL revision and lease deadline. A different provider, issuer or remote object requires a separate local source ID. The prior managed source can be revoked by the operator.

If the provider fails, returns partial data or changes the observation while it is being synchronized, the previous source authorization and its original expiry remain in force until the existing deadline. The operator can rerun the sync command or enable scheduled refresh for new observations. The gateway does not fetch on a user request, and it can only use currently registered source bytes with current local authority. The authenticated workspace discovers and analyzes the synchronized source through the existing source selector. Customer-specific adapter implementation, permission visibility and the configured refresh cadence require validation against the customer's actual source systems.

The local TLS test `source_connector_http.py` verifies actual content retrieval, independent digest and paginated ACL evidence, authorized financial calculation and release review, ACL-only renewal without payload download, changed content, malformed/partial response rejection, policy CAS, source deletion and restoration, live native-worker revocation, expired authorization and restart. With `--previous-binary`, prior signed legacy source receipts and existing immutable objects are exercised through the same gateway before connector adoption.

### Scheduled SCIM and source refresh

The trusted service operator can opt a configured connector into automatic refresh by supplying the protected absolute connector config path and a durable schedule ID. A service can retain up to 256 schedules, with one immutable scope per connector target. Use the previously described SCIM or source connector JSON as the protected configuration file. Select an interval from 1–1,800 seconds that is strictly shorter than its configured freshness lifetime, and a retry from 1–300 seconds no greater than the interval. Size the interval and freshness for the provider's complete observation time, the other configured connectors, and the existing policy epoch behavior.

```json
{
  "operation": "connector_schedule_configure",
  "schedule": {
    "id": "finance-ledger-refresh",
    "kind": "source",
    "config_file": "/private/operator/source-config.json",
    "enabled": true,
    "interval_seconds": 600,
    "retry_seconds": 60
  }
}
```

Submit this JSON through the existing `admin` CLI. Use `kind: "scim"` with the corresponding protected directory configuration. Configuration validates local files without contacting the provider. The exact configuration bytes are pinned by SHA-256. The operator may rotate the bearer contents in their protected credential file, or explicitly resubmit a changed connector configuration. An edited, missing or inaccessible pinned configuration prevents a refresh; existing authority retains its original expiry. Resubmitting an identical configuration is idempotent, and each accepted configuration change advances its generation. Connector identity constraints still independently prohibit unauthorized provider or source substitution.

The ordinary gateway service runs the opt-in schedule poller once per second. It serializes both connectors and the explicit `sync-scim` and `sync-source` commands using a private execution lock, so a busy manual command exits before making an overlapping request. A completed manual observation can move the next automatic due time forward based on its actual observation time and scheduled interval. Its own connector audit and status remain the record of that operation. The poller performs an eligible due refresh independently of user requests. It rechecks the claimed generation immediately before network access and inside the policy publication transaction. Directory or source observation publication, its run outcome, observed time, authority deadline and next due time commit atomically. A stopped process leaves a durable unfinished run; on startup the scheduler resolves it as interrupted and retries according to the configured delay. A committed run is not repeated solely because the gateway restarts.

The trusted administration interface reads the current status and append-only run history using bounded pagination. Use the returned `next_after` cursor as the following request's `after` value.

```sh
printf '%s\n' '{"operation":"connector_schedule_status","after":null,"limit":100}' | "$binary" admin "$service_dir"
printf '%s\n' '{"operation":"connector_schedule_runs","id":"finance-ledger-refresh","after":null,"limit":100}' | "$binary" admin "$service_dir"
printf '%s\n' '{"operation":"connector_schedule_disable","id":"finance-ledger-refresh"}' | "$binary" admin "$service_dir"
```

Status includes the target, pinned configuration digest, schedule generation, enabled state, due time, last run, most recent scheduled success and independently stored current authority deadline. Run entries identify failure, interruption, supersession or success using bounded reason codes. Credentials, config paths and endpoint addresses are omitted. The authenticated bilingual workspace shows a scoped summary for each active directory membership contributing a workspace role and for the selected visible source.

Disabling a schedule fences any still-uncommitted observation, even if an outgoing request already started. It stops future automatic refreshes while a previously verified observation remains usable until its separate expiry or explicit policy revocation. Local directory disablement or a source revoke/grant withdrawal also suspends the matching schedule inside the policy transaction. The operator must explicitly re-enable it or invoke an intentional manual connector sync to restore provider-authorized access. Failed retries never extend the authority deadline, and membership and source access expire through the existing authorization and active-job fences. Actual scheduled successes create new verified observations and policy revisions under the same rules as explicit synchronization.

The `connector_schedule_http.py` acceptance fixture uses two real disposable HTTPS connector providers and the actual signed gateway. It verifies bounded non-overlap, configuration pins, durable generation fencing during an in-flight refresh, scoped authenticated browser evidence, manual refresh coexistence, automatic suspension on emergency source revoke, failure expiry and recovery, run history and restart behavior. The `--browser` option also exercises the rendered English/Hebrew workspace in Chromium. With `--previous-binary`, it creates valid directory/source observations and an integrity receipt using the preceding signed gateway, then exercises those same records through the new executable.

### Read-in-place file ingestion

The trusted OS operator may register an existing authorized regular file through the following `admin` operation. The example path and expiry are placeholders to replace with the actual canonical path and a future Unix timestamp.

```json
{
  "operation": "import_reference",
  "tenant": "organization",
  "workspace": "finance",
  "source_id": "ledger",
  "path": "/Volumes/AuthorizedDisk/finance/ledger.csv",
  "acl_revision": 1,
  "valid_until": 1900000000,
  "restore": false
}
```

The operation streams the full digest and verifies that the file has not changed during import. The response contains the exact `source` reference, byte count, storage kind and policy-change indicators. The original data remain at the selected location. A protected `objects/<digest>.reference.json` descriptor holds the physical identity and local path, while an existing verified ordinary content-addressed object can be reused. The path must be absolute and canonical, outside the private service directory, with no symbolic-link indirection. Protect the source against modification and restrict its OS access to authorized operators and the service account. The reference metadata must stay within the protected service directory and is never returned through the HTTP API.

Registering content does not grant access. Use the returned exact `source` with the existing `grant` operation. Identical imports with the same deadline and ACL revision are idempotent. Changed content requires a new digest and an increased ACL revision, followed by new grants. A missing or changed referenced file prevents subsequent reads of that version. If a trusted operator moves an immutable source or remounts it with a new identity, the operator can submit the new exact path with `restore: true`; the bytes must hash to the identical original digest to replace the unavailable reference. That restoration updates the importing tenant's policy epoch and a fresh analytical execution is required. A valid existing reference or ordinary object is retained. An interrupted import can be retried; no raw source bytes are copied into the service directory.

Legacy immutable objects named by lowercase SHA-256 remain supported through `source` and `grant`. Integrity checks accept regular-file references; the managed analytical workers in this release accept CSV sources. Full network-share and database connector synchronization, classification and fine-grained access policies require further integration. The HTTP API accepts no filesystem path or arbitrary program.

| API | Body | Result |
|---|---|---|
| `POST /v1/jobs/verify-source` | `tenant`, `workspace`, `source` (`id`, `version`, `acl_revision`), `job_id`, `idempotency_key` | Scoped job state and verified hash when completed |
| `POST /v1/jobs/status` | same fields except idempotency key | State only after rechecking exact source binding and policy |
| `POST /v1/jobs/cancel` | same as status | Durable cancellation of an eligible job |
| `POST /v1/jobs/quality-csv` | Verify-source fields plus `header` (boolean) and ordered `fields` (strings) | Job state and verified exact CSV quality receipt |
| `POST /v1/jobs/quality-csv/status` | quality-csv fields except idempotency key | Scoped job state and validated receipt with rows/present/missing counts |
| `POST /v1/jobs/schema-csv` | Verify-source fields | Authorized member's detected CSV schema and exact source-version receipt |
| `POST /v1/jobs/schema-csv/status` | Same fields as schema-csv except idempotency key | Scoped job state and schema receipt, with ordered fields and detected types |
| `POST /v1/investigations/run` | `tenant`, `workspace`, exact `source`, `policy_revision`, `investigation_id`, typed `plan` | Complete scope-bound evidence bundle, or detected schema requiring clarification |
| `POST /v1/investigations/cancel` | Same exact confirmed request as run | Durable cancellation of the investigation, fences eligible child jobs |
| `POST /v1/audit/events` | `tenant`, `workspace`, `after`, `limit`, optional `actor` and `through` | Auditor's visible event page, inclusive high-water `through`, and `next` cursor or null |
| `POST /v1/session/workspaces` | `after` (null or `{tenant,workspace}`), `limit` (1–100) | Current signed actor, scoped memberships, next cursor and configured service capabilities |
| `POST /v1/session/sources` | `tenant`, `workspace`, `expected_revision`, `after` (null or source ID), `limit` (1–100) | Fresh exact source references, permitted actions, validity deadline and next cursor |

Each operation accepts an `Authorization: Bearer` header for machine clients, or an authenticated same-origin browser session with its CSRF header when browser mode is enabled. Requests mixing these authentication methods are rejected. Unauthenticated or unauthorized requests receive generic error responses. Quality result pages contain the approved schema field labels and aggregate counts, never cell samples. Other HTTP responses carry scoped metadata. Credentials, raw identity claims and checkpoint paths are omitted. The local administrative audit reader verifies the retained per-actor job audit chain and can report policy mutations by tenant.

For audit pagination, keep the authorizing tenant/workspace and optional actor filter constant, pass the returned `through` on later pages, and use `next` as `after` until it is null. A new first-page request omits `through` to see later events. This is a stable bounded view of retained events; the audit role does not provide source-file access.

## Guided investigations

The managed runtime must be configured and the exact source granted for analysis to expose the investigation capability. The browser's investigation panel accepts a question in English or Hebrew, offers source profiling or comparison of an approved metric, and displays the proposed operation for confirmation. The client requests explicit approved metric identity/version and exact stored periods; no approximate matching automatically triggers computation. The authorizing actor comes from the existing signed session. Questions stay in the client for the current scope and are not persisted or sent to any inference provider.

Completed schema and quality jobs also remain replayable when the separately configured signed DataRuntime is upgraded. Their immutable receipt hash, stored verifying runtime and original request digest establish the same prior evidence; current source identity, authorization and approval consumption still gate access. A changed runtime cannot execute an unfinished job whose request was bound to the original runtime.

The typed run request is the common execution surface for client-guided and configured local model-assisted planning. Use `plan: {"kind":"profile"}` to detect the columns and obtain verified counts, or `plan: {"kind":"compare_metric","metric_id":"spend","metric_version":1,"periods":["2024","2025"]}` for a comparison. The exact selected source and current policy revision are mandatory in either case. A schema with normalized headings or more than 128 fields returns `needs_schema` with the detected schema receipt and requires explicit quality configuration before exact counts can be calculated. The field types may be sampled. Comparison accepts 2–12 distinct periods (including semantic duplicate checks for decimal periods). The metric must remain approved throughout. The managed comparison worker verifies all keys and all requested periods in one analytical projection and one supervised job, with full source integrity verification. A complete result includes exact sums or null for no matches, coverage, definition and source digests and a shared comparison job ID and receipt hash. Each period retains its own validated counts. Existing sequential investigation receipts remain individually verifiable. The UI computes exact signed decimal differences relative to the first period. New investigations use the batch worker with one global key/null check and bounded per-period aggregate masks. The shared receipt is replayed with the exact authorized investigation request. Standalone finance execution and older investigations retain their individual typed finance receipts. Resource usage is reported once for the shared calculation.

#### Durable saved comparison tasks and reports

An administrator can [limit the waiting queue](../crates/enterprise/DEPLOYMENT.md#limit-the-waiting-queue) per tenant. The original global ceiling of eight still applies. A lower limit preserves work already in the queue and applies to new requests and resumes. Check task status as the original owner before retrying a 503 response. Permissions still apply.

From an approved-period comparison preview, choose **Save and run as task** to confirm the exact proposed plan and submit it to the background dispatcher. The existing explicit synchronous investigation action remains available. The saved-task API accepts the same typed `InvestigationRequest` at `POST /v1/comparison-tasks/submit`, restricted to `compare_metric` and a 32-character lowercase hexadecimal investigation ID. This ID is the durable user task identifier; the service derives a separate request-bound internal investigation and child job. Same-ID submission of the identical query returns the same task. A changed source, metric version, period order or plan under that ID is rejected.

The private task ledger stores its owner, policy store and original policy revision, exact source version and ACL revision, approved definition digest, original signing-key lease, physical source identity, verifying runtime digest and canonical typed request. It stores no submitted conversational question, access token, raw source rows or model output. The signed gateway automatically processes an admitted task through the existing managed comparison worker using its transient authenticated credential. One dispatcher executes comparisons sequentially, with up to eight waiting tasks and the existing supervised analytical worker admission budget. A full waiting queue refuses further admission. The gateway may interrupt a task when its credential expires or an existing worker is busy. It never persists a credential to run automatically after a process restart.

The saved-task workspace shows owner-specific records for the currently selected authorized source and original current policy revision. `POST /v1/comparison-tasks/list` accepts `tenant`, `workspace`, `source`, `policy_revision`, `after` and `limit`. Use the returned cursor for further pages. Status, resume, cancellation and report routes (`/v1/comparison-tasks/status`, `/resume`, `/cancel`, `/report`) use the exact same tenant/workspace/source/revision and `task_id`. The task moves through queued, running, interrupted, completed, failed or cancelled states. The detailed status includes child job state, attempt count, reason and the parent report digest only after complete publication. A completed calculation with a still-interrupted report task displays its completed child state without partial report values. Resume requires a new authenticated owner request with current exact source grants, original policy epoch, original key authorization and active metric definition. Unfinished calculations remain bound to their original runtime. After restart, queued and running tasks become interrupted; a prior active child lease must expire before an unfinished calculation can be reclaimed. A completed child receipt can be validated under a newer installed runtime without re-running the child. Cancellation changes the task generation, fences further child admission and publication and cancels the active child lease.

The existing comparison worker independently verifies complete source bytes, record-key uniqueness and exact ordered period calculations. Once that child completes, the gateway rereads its content-addressed evidence and constructs a deterministic `saved-comparison-report-v1` receipt with the task specification digest, owner, exact query, source/object identity, approved definition and runtime digests, internal investigation and child job/request/receipt identities, and all ordered independently verified period reports with their exact row and amount coverage. The report file is synced before the task completion transaction, whose guard rechecks source authorization, the active metric, original key lease and completed child reference. The receipt pointer and audit publication event commit together. A crash or interrupted commit after child completion reuses that exact child receipt and deterministic parent artifact on resume. Completed tasks cannot be mutated, cancelled or republished. Failed, interrupted or cancelled tasks do not expose partial report contents.

The bilingual **Saved comparison tasks** panel lets the authenticated owner refresh history, inspect task state, explicitly resume or cancel and open the complete report. Report replay independently rereads and verifies its original parent and child digests, exact query, runtime, metric and source/object binding with current authorization. It does not start a new job. The UI uses this read-only report route to reopen after restart and rechecks on a restored browser session. The saved report is a private authorized analytical result within the workspace. Any separately released editable report continues to require the existing independent approval API; the saved-task workflow has no export or sharing operation.

The `saved_comparison_http.py` fixture exercises real private HTTPS OAuth and a disposable gateway, and `--browser` opens the actual bilingual workspace through the HTTPS proxy. It checks a prior signed gateway's ordinary investigation receipt, exact finance output beyond 2^53, owner isolation, same-key replay and conflicting mutation, tampered parent/child receipts, an injected atomic report-publication failure after a completed child, restart with no duplicate completed child or report, active cancellation, abrupt process termination during a claimed large real CSV verification, fresh authorized resume, and live ACL revocation. It contains only synthetic sources; no models or external endpoints are involved.


Each investigation ID has one durable digest binding to the originating actor, workspace, source and policy revision. Repeat the identical request to recover valid child receipts after a transient failure or restart. Changing its plan requires a new ID. Each step rechecks the current authorization and the final response revalidates all constituent evidence, including the active metric version. Incomplete, stale or invalid results never become a complete comparison. Cancelling the exact request durably blocks future steps and fences any active child lease. Existing completed child receipts remain governed by their original policies. New execution after cancellation requires a new investigation ID. The browser discards results when the selected scope or authorization changes.

## Governed knowledge retrieval

Open **Search documents** (חיפוש במסמכים) in an authorized workspace. Select the exact text or Markdown format for each desired registered source, enter a case-sensitive literal phrase, set the maximum returned passages and review the complete selected scope before searching. The native reader supports UTF-8 bytes, LF/CRLF physical line boundaries, an unterminated final line and bilingual wording. It searches the original Markdown source text directly, including markup. It makes no network requests or calls to a model. An approved PDF worker also enables [mixed document search](#mixed-document-search). OCR, semantic search, cross-line matching, rendered Markdown extraction and managed indexing require further implementation.

The typed `POST /v1/document-search/run`, `POST /v1/document-search/status` and `POST /v1/document-search/cancel` requests contain `tenant`, `workspace`, `policy_revision`, `search_id`, an ordered `documents` array of `{source:{id,version,acl_revision},format:"text"|"markdown"}`, `query` and `limit`. Search and replay require current authorization for all source versions and analysis permissions at the originating policy revision. The operator may register a regular document in place using the existing reference import. Neither the query nor an attached document can select a path, execute markup or change authority. A trusted native reader streams each complete selected source and compares its independently computed SHA-256 to the registered version. Any invalid UTF-8, incompatible control characters, oversized line or changed source rejects the whole result. Empty documents produce exact zero coverage.

The current bounded operation accepts 1–16 distinct sources, at most 512 MiB per source and 1 GiB overall, physical lines up to 64 KiB, a literal phrase up to 256 UTF-8 bytes and a return limit of 1–64 passages. Each matching line counts every non-overlapping case-sensitive occurrence; only the first matching lines in the explicitly ordered source scope are returned up to the limit. A line quotation is at most 1 KiB and preserves a complete first match on UTF-8 boundaries. The result records complete bytes scanned, physical line count, matching line count, literal occurrence count and returned passages per source and overall. If more lines match than can be returned, the UI explicitly shows the returned count alongside all complete counts. A quotation carries the exact source reference, one-based physical line number, original zero-based byte offsets and literal wording. The selected line and quotation are reread and verified against the original physical source descriptor before any result is published and on each receipt replay.

The result is a private content-addressed receipt containing the query, bounded quotations and complete coverage. The audit log records opaque job and digest references without the source text or search terms. The exact plan ID can recover the receipt by reentering the same ordered documents, formats, query and limit after restart. A cancelled plan cannot resume under the same ID. Revoking any selected source denies the entire prior receipt, even if that source had no returned passages. The native reader runs with bounded buffers in the existing single-host service and its signed implementation fingerprint is retained in each receipt; it does not require the optional desktop managed data runtime. Organizational retention and independent reviewed export of document result artifacts remain next integration work.

### PDF text-layer search

When the administrator supplies a verified managed runtime with the pinned pypdf package, the same bilingual panel offers **PDF text layer** (שכבת טקסט PDF) as a source format. For a PDF-only search, select only PDFs. To include text or Markdown, use [mixed document search](#mixed-document-search). The typed `POST /v1/pdf-search/run`, `POST /v1/pdf-search/status` and `POST /v1/pdf-search/cancel` endpoints accept the same plan fields as the native workflow with `format:"pdf"` for every document. The complete scope is limited to eight documents, 64 MiB per file, 256 MiB of PDF bytes overall, 256 pages per file and 1024 pages overall. The isolated text extraction runs with a 2 MiB per-page and 32 MiB per-file UTF-8 extraction limit, a 64 KiB maximum line size, the existing memory and time budgets, and at most 64 returned quotations of 1 KiB each. If any bound is exceeded, the whole scope fails.

The worker uses strict parsing, requires an unencrypted PDF and rejects parser or extraction warnings. It performs case-sensitive literal matching within the text lines produced by the pinned reader's plain extraction mode. It records each page number, extracted-text SHA-256, extracted byte and line counts, match counts and whether non-whitespace text was produced. This covers each page's extracted text layer, whose ordering and line boundaries depend on the PDF and the reader. Pages with image-only or otherwise unavailable text are identified separately. PDF layout, visual wording and embedded images require further interpretation, including OCR for scanned pages. The page citation identifies the exact extracted line and its UTF-8 byte offsets within that extracted line.

Each selected PDF is independently hashed in full before extraction. A second isolated read re-extracts every cited page and verifies its complete page metadata and exact returned quotations before any result is published. The receipt retains the original reader fingerprint, request, physical source identities and page-by-page coverage. Reopen the exact plan and ID using **Recheck page citations** to verify the citations again with the currently pinned runtime and obtain the original receipt. A runtime upgrade preserves that receipt if the page evidence still verifies. Current grants are checked across the entire scope during search and review, including PDFs with no matches. A cancellation, revoked authorization, altered source or unverified witness prevents disclosure.

The PDF HTTP acceptance fixture independently constructs known English and Hebrew page streams, empty pages, malformed PDFs, an unsupported font encoding and password-protected PDFs. It verifies exact coverage, UTF-8 quotation boundaries, durable receipt reuse, live cancellation and cross-source revocation. Pass `--upgraded-runtime` pointing to a newer signed runtime to verify receipt compatibility across an actual desktop upgrade. Native text/Markdown receipt migration can be verified separately with `document_search_http.py --previous-binary` pointed at the previous signed gateway. The PDF fixture uses Python 3.13 only to generate its synthetic password-protected control document; the production search uses the interpreter pinned by the signed desktop runtime.

### Mixed document search

When the mixed document capability is available, select text, Markdown and PDF in the same panel. Confirm one exact phrase, ordered source scope and maximum quotation count. The typed `POST /v1/mixed-document-search/run`, `POST /v1/mixed-document-search/status` and `POST /v1/mixed-document-search/cancel` endpoints accept the existing plan fields and the three document formats in one array. The plan requires both a native text format and PDF. It accepts up to 16 documents including up to eight PDFs, with the original per-format byte and page limits and a combined raw-source limit of 1 GiB.

The existing native readers process each source in the confirmed order under one job, one authorization context and one shared quotation limit. The search computes complete physical-line coverage for text/Markdown and page-layer coverage for PDFs, including sources reached after the quotation quota is exhausted. The result includes the existing text and PDF evidence representations under a single receipt and the exact combined matching-line and occurrence counts. Quotations follow original selected source order. Text offsets are original physical-source offsets; PDF locations are page and extracted-line coordinates. Image-only PDF pages are identified as text unavailable, including in a no-match result.

Authorization includes every selected immutable source version and ACL revision at one workspace policy revision. The receipt binds both reader fingerprints, each physical source identity, the exact ordered plan and both validated reports. Review and replay revalidate the whole scope and reread the native text witnesses and PDF page witnesses, with an actual PDF runtime review even if its returned quotation quota is zero. No partial report is published. Cancel or revoke any selected source to fence the entire result, including sources that contributed no returned quotations. The exact plan can be reopened by the same authorized owner after service restart and yields the original receipt if the evidence still verifies.

The existing homogeneous endpoints retain their request limits and receipt contracts. Completed historical native text receipts are checked against their stored reader fingerprint and original witnesses. The reader fingerprint incorporates its native implementation source; an old pending native computation can require a fresh search ID after a reader update. The `mixed_document_search_http.py` fixture covers cross-format evidence and previous native text receipt replay with the optional `--previous-binary` argument. The bilingual workspace fixture supports `--mixed-document-search`.

#### Run the local HTTP example

Start from the repository root and use a disposable environment. Build the new gateway and check its [source offer](GATEWAY.md) first. Provide a verified Apple silicon [standalone worker](../crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime) with pinned PDF assets, an independently approved manifest digest and the absolute path to the newly built gateway. The worker, browser dependencies and executable are separate inputs. Reserve space for temporary data above the 20 GiB minimum.

~~~sh
python3.14 -IBS crates/enterprise/tests/mixed_document_search_http.py \
  --binary "${binary:?set the new gateway path}" \
  --runtime "${worker:?set the standalone worker path}" \
  --standalone-digest "${approved_digest:?set the independently approved digest}"
~~~

The [fixture](../crates/enterprise/tests/mixed_document_search_http.py) creates synthetic records and temporary accounts locally. Its output includes synthetic source details and quotations. Keep output private. The [acceptance protocol](../crates/enterprise/tests/mixed-document-search-protocol.md) also describes optional prior gateway replay and a separate browser journey. The command above skips prior gateway replay. For the narrow-screen exercise see [job tracking](#track-a-job-on-a-small-screen).

#### Reopen a verified search

Reopening works for completed literal searches over plain text, Markdown, PDF text layers and mixed selections. The original owner keeps the code explicitly. The workspace does not automatically save a history of codes.

1. At a verified result, choose **Copy reopen code**. Keep it in an approved private location. It contains workspace, source and receipt identifiers. It omits the search phrase, quotations, document contents and credentials.
2. After a reload, a new sign-in or a service restart, return to the same workspace as the original owner. Under **Reopen a verified search**, paste the code into **Reopen code** and choose **Verify and reopen**.
3. Check that the original search, ordered sources and result are displayed. The service revalidates the earlier receipt and source evidence without creating another job or receipt.

An invalid code clears the previous display. Even full read access as another user cannot substitute for the original owner. Access to every selected source matters, including a PDF with no matches or a source with no displayed quotation. Changes to permissions, policy, source contents or receipt can prevent reopening. If verification fails, check the original workspace and current access. Keep codes, results and screenshots out of public reports.

For a disposable upgrade exercise, use the same prerequisites as the [local HTTP example](#run-the-local-http-example). Add `--document-search-reopen` and `--previous-binary "$previous"` to that command. Set `previous` to a separately verified earlier gateway. The extra checks cover completed receipts before and after upgrade, a restart, altered codes and loss of access. This workflow requires no receipt conversion.

To exercise the workspace separately, use the [local browser prerequisites](#run-the-synthetic-approval-checks) with an approved worker, local Chromium and private output directory. Run the following from the source root.

~~~sh
CHROMIUM_BIN="${chromium:?set the browser executable}" \
  node crates/enterprise/tests/workspace_browser.mjs \
  --binary "${binary:?set the new gateway path}" --runtime "${worker:?set the approved worker path}" \
  --standalone-digest "${approved_digest:?set the approved manifest digest}" \
  --mixed-document-search --reference-sources --document-search-reopen \
  --screenshots "${screens:?set an empty private directory}"
~~~

The browser exercise uses synthetic identities. Check the receipt after reload and after a fresh sign-in, and confirm a reviewer cannot reopen another user's result.

## Comparing two approved source totals

In the managed workspace, open **Compare sources** (השוואת מקורות) when at least two sources with analysis and submit authority are available. Select the baseline source and approved metric, the comparison source and approved metric, and the common exact stored period. Review and confirm the typed plan. The selected metric versions must both be active, independently approved and bound to their exact source version and ACL revision. The currency code, scale, period grain and period value type must agree. The user confirms that the two approved business definitions and actual fiscal period labels are semantically comparable. The result shows both complete verified sums, matched and total record counts, source and definition versions, receipt identifiers and the exact difference of comparison minus baseline. Missing matching rows on either side retain their own empty result and withhold the aggregate difference.

`POST /v1/reconciliations/run`, `POST /v1/reconciliations/status` and `POST /v1/reconciliations/cancel` use the same exact typed JSON request and authenticated workspace context. It contains `tenant`, `workspace`, `policy_revision`, `reconciliation_id`, `period` and two ordered operands, `baseline` and `comparison`. Each operand contains the registered `source` reference, `metric_id`, `metric_version` and the approved `definition_sha256`. The two sources must have distinct IDs in the same authorized workspace. The parent binds all ordered source references and the entire request before the first worker is admitted. Each existing isolated finance worker verifies its own source and persists an ordinary typed finance receipt. Admission, heartbeat, final receipt commit and aggregate publication also revalidate the combined scope and active parent. The final exact difference uses scaled integer arithmetic, including results larger than signed 128 bits, and the browser independently verifies that difference from the two returned decimal sums.

Status is available for the originating actor with both current source grants at the plan's policy revision. A completed plan rereads both original receipts and current active definitions; other states expose only child IDs and execution states. A repeat with the exact existing plan and ID reuses already completed child receipts without new worker claims. Retrying a partially completed plan preserves its valid first result, while cancellation durably denies further steps. The existing comparison ID field in the UI supports explicit recovery after interruption by reentering the same operands, period and ID. Revoking either source removes aggregate disclosure authority. The aggregate comparison retains its independently verified child receipts for authorized single-source inspection. Record-level key comparison is available through the separate record reconciliation mode below.

### Grouped parent-key reconciliation

In **Compare sources**, choose **Grouped parent-key reconciliation** (התאמה מקובצת לפי מפתח אב). Select two independently approved definitions and the common period. Choose the comparison column that refers to the baseline key. Check the mapping and currency before confirming. The application cannot infer that two columns refer to the same business event.

Each complete source must retain its own unique, non-null record key. The comparison reference must be a different approved column from the child record key, amount, period and currency. Its physical type must match the baseline key exactly, either text or `DECIMAL(38,12)`. A null or blank reference anywhere in the comparison source, even outside the selected period, prevents completion.

Use the [record endpoints](#record-key-reconciliation) with the exact comparison reference in `comparison_group_key`. A grouped request needs its own ID. Both current source grants, policy revision and approved definitions are checked again on replay. Omit the optional field for the original one-to-one request. A gateway without a managed worker cannot run these comparisons.

#### Count payments and invoices separately

In the recorded synthetic HTTP exercise, four of seven invoices and six of eight payments meet the 2025 ILS selection. The six payments form three groups. Two groups match invoices, one with an equal amount and one with a difference. Two invoices have no selected payments. The unmatched group contains two payments. The separate row count therefore gives four matched and two unmatched payments.

| Selected side | Exact ILS amount |
|---|---:|
| Invoices | 9007199254740988.123456789011 |
| Payments | 9007199254740990.123456789010 |
| Payments minus invoices | +1.999999999999 |

A full outer join preserves both unmatched sides. A separate count checks how many individual payment rows have a match before grouping. No raw keys or rows are returned. In the 2026 selection one invoice has a genuine zero amount and no payments qualify. The difference is unavailable. In 2027 both sets are empty and the difference is again unavailable.

#### Repeat the synthetic exercise locally

Build this source edition first. Use an isolated evaluation host, the new gateway and an independently approved [standalone worker](../crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime) on Apple silicon. Keep temporary files and any diagnostic output private. The source archive contains neither executable nor worker. Set the three variables to the two absolute paths and the approved worker manifest digest.

~~~sh
python3.14 -IBS crates/enterprise/tests/record_reconciliation_http.py \
  --binary "${binary:?set the new gateway path}" \
  --runtime "${worker:?set the standalone worker path}" \
  --standalone-digest "${approved_digest:?set the independently approved digest}"
~~~

For an upgrade exercise add `--previous-binary "$previous"` with the trusted prior gateway path. The fixture uses a temporary store to create old one-to-one receipts and reopens them under this edition. Do not point the fixture at an existing deployment.

The [acceptance protocol](../crates/enterprise/tests/grouped-record-reconciliation-protocol.md) also covers the separate browser fixture. It uses different inputs, with a difference of −8. The initial browser run failed on an ambiguous synthetic source name. The corrected fixture passed with the same gateway. It requires separate browser tooling. These small recorded checks establish no deployment or scale guarantee.

### Release a grouped report

Use the [grouped parent-key example](#grouped-parent-key-reconciliation) and an approved managed worker. The owner needs current job submission and export authority for both sources. A separate reviewer needs read and approval access to both. Use synthetic inputs, separate accounts and a temporary store. A completed job alone does not authorize release.

1. **Requester.** Choose **Request grouped report approval** after checking the exact result. Save the approval ID and both file hashes. The proposal uses the original receipt, approved metric definitions, source versions and job. It does not run a new financial calculation.
2. **Reviewer.** Open **Two-source grouped report review**. Select the baseline first and the comparison second. Choose **Find pending grouped reports**. Reversing the pair should hide that request. Verify the order, amounts, receipt and both file digests, then choose **Approve these exact grouped files** only if they match.
3. **Requester.** Choose **Check grouped approval status**, then **Release approved grouped files** once. Save `grouped-reconciliation.csv` and `grouped-reconciliation-evidence.json` while access is current. Check each file against the proposal with `shasum -a 256` before editing copies.

The CSV keeps prefixes such as `text:` and `decimal:` so a spreadsheet can preserve literal values. The JSON carries the plan, approved definitions, owner, totals and receipt. Treat both files as restricted even though raw record keys are omitted. New edits are outside the approved hashes.

#### Recover an interrupted delivery

A network error can hide a successful release. Check the original approval before making another request.

1. As the original requester, keep the same workspace, source order and completed grouped result. Choose **Check grouped approval status**. If the operation is still pending, it has no files to recover. If approved but unconsumed, follow the ordinary release steps.
2. If the service recorded consumption and the reply was lost, choose **Recover released grouped files** (שחזור קובצי ההתאמה ששוחררו) while the original approval is still live. Wait for the response before changing workspace, sources or approval. Verify both file hashes before saving edited copies.
3. If a permission, definition, record, artifact or receipt has changed, or the decision has expired, stop. Have the operator check current access and the audit trail. Never delete a consumption record to repeat a release. Revocation cannot recall earlier downloads.

The [recovery checks](../crates/enterprise/tests/grouped-report-recovery-protocol.md) distinguish another delivery from another consumption. In the synthetic HTTP exercise, two recoveries and a third after restart returned the original bytes with one consumption event. The browser exercise intentionally lost the successful reply and checked both file hashes after recovery. Use `--grouped-recovery` instead of `--grouped-export` for the first command below and `--grouped-report-recovery` instead of `--grouped-report-exports` for the second. Each option includes the corresponding grouped export exercise.

#### Run the synthetic approval checks

Use the same three approved variables as the comparison exercise above. Add `--previous-binary "$previous"` to test old receipts using a trusted previous gateway. This command starts a disposable local service.

~~~sh
python3.14 -IBS crates/enterprise/tests/record_reconciliation_http.py \
  --binary "${binary:?set the gateway path}" \
  --runtime "${worker:?set the approved worker path}" \
  --standalone-digest "${approved_digest:?set the worker manifest digest}" \
  --grouped-export
~~~

The [checks](../crates/enterprise/tests/grouped-report-export-protocol.md) cover an exact difference of +1.999999999999 and include a denied release before approval. The separate browser example uses totals of 30 and 22 with a difference of −8. It requires Node, the Playwright package resolvable from the test, local Chromium, Python 3.14 and the same approved worker. Use an empty protected directory for screenshots. The browser fixture uses two local sessions with synthetic identities.

~~~sh
CHROMIUM_BIN="${chromium:?set the browser executable}" \
  node crates/enterprise/tests/workspace_browser.mjs \
  --binary "$binary" --runtime "$worker" --standalone-digest "$approved_digest" \
  --grouped-report-exports --finance-export --screenshots "${screens:?set a private directory}"
~~~

These two exercises cover grouped recovery under a live decision. See [single-source recovery](#recover-a-finance-or-quality-report) for other reports. The fixtures do not establish operational capacity, production identity integration or external delivery.

### Record-key reconciliation

Choose **Record-key reconciliation** (התאמה לפי מפתח רשומה) in **Compare sources**, using the same two independently approved metrics. The approved definitions must declare compatible currency, scale, period grain/type and exact key type. Key columns may have different names. Confirm that both declared keys identify the same business record and the exact period labels have the same meaning. Text keys are compared exactly, including case; `DECIMAL(38,12)` keys use exact numeric equality. The complete declared source keys must be unique and non-null even in other periods or currencies. Selected amounts must be present and exact. The worker verifies the whole source schemas, unique-key counts and selected amounts for both sources, materializes only the selected key/amount pairs in DuckDB, computes their full outer join, and independently counts key intersections and equal key/amount intersections. The joined sums and joined per-side count identities must agree with the complete independent selected-source calculations before any result is published.

Use the same typed operand request as aggregate comparison, with a distinct plan ID, at `POST /v1/record-reconciliations/run`, `POST /v1/record-reconciliations/status` and `POST /v1/record-reconciliations/cancel`. One exact overall job authorizes both ordered source references. Every hash pass, worker heartbeat, receipt completion and replay validates that combined authorization and both currently approved metric versions. A scoped receipt binds both physical identities and the exact request and runtime. Its result provides both full-source coverage reports, counts of common keys, equal and unequal amounts, each source's unmatched selected keys, union coverage, and exact selected sums. It contains no raw keys, row text or record samples. Receipt validation checks the independent intersection counts, joined totals and all count partitions. Current authorized results can be reopened after restart using the exact plan and ID; an upgraded runtime preserves the original completed receipt and fingerprints new work independently.

The worker uses the existing 512 MiB read-only DuckDB budget or the configured 256 MiB bounded finance spill path, with one thread, the native RSS limit, timeout and independent cancellation. It is permitted to read only the two registered source paths and pinned runtime modules plus the already approved scratch allocation when spill is configured. Oversized selections, decimal overflow, duplicate keys or unsupported reader schemas fail without a published result. The workflow reports reconciliation counts and selected totals; investigation of individual differences, fuzzy and many-to-many matching, currency conversion and fiscal calendar mapping require further authorized, independently verified operations.

## Managed finance and approvals

All routes below require a signed access token. `source` is the exact registered `{id, version, acl_revision}` reference within the selected `tenant` and `workspace`.

| API | Required operation fields in addition to tenant/workspace | Role and effect |
|---|---|---|
| `POST /v1/metrics/propose` | `id`, `expected_version` (null for new), typed `definition` including source | Member with analyze grant proposes immutable definition |
| `POST /v1/metrics/review` | `source`, `id`, `version` | Independent metric reviewer with source read grant inspects definition and its SHA-256 |
| `POST /v1/metrics/approve` | review fields plus `definition_sha256` | Reviewer approves the exact latest declaration |
| `POST /v1/metrics/retire` | review fields | Reviewer retires the active version |
| `POST /v1/metrics/list` | `source`, `limit` | Member with read grant sees active approved declarations for the exact source |
| `POST /v1/metrics/my-pending` | `source`, `after` (null or metric ID), `limit` | Member with analyze grant sees only their own current drafts |
| `POST /v1/metrics/my-draft` | `source`, `id`, `version` | Owner retrieves their exact current draft |
| `POST /v1/metrics/review-pending` | `source`, `after` (null or metric ID), `limit` | Independent reviewer sees pending authorized metadata |
| `POST /v1/metrics/run` | `source`, `metric_id`, `metric_version`, stored `period`, `job_id`, `idempotency_key` | Member with analyze grant runs verified managed CSV sum |
| `POST /v1/metrics/status` | run fields except idempotency key | Owner sees state and checked receipt only while definition and source remain authorized |
| `POST /v1/approvals/request-quality` | quality job lookup fields, `approval_key` (32 lowercase hex), `ttl_seconds` | Original job owner with analyze and export grants requests exact quality artifact release |
| `POST /v1/approvals/review-quality` | `source`, `approval_id` | Distinct approver with exact source read grant reviews report and action digest |
| `POST /v1/approvals/review-pending` | `source`, `after` (null or approval ID), `limit` | Distinct approver sees live pending request metadata for the exact source |
| `POST /v1/approvals/approve-quality` | review fields plus `action_sha256` | Approver records decision for exact artifact and destination |
| `POST /v1/approvals/status-quality` | `source`, `approval_id` | Requester with current export grant inspects approval and consumption metadata |
| `POST /v1/approvals/release-quality` | `source`, `approval_id` | Requester consumes a valid approval and receives one bounded JSON quality report and receipt |
| `POST /v1/approvals/recover-quality` | `lookup`, `expected_artifact_sha256`, `expected_consumption_receipt_sha256` | The original quality JSON and consumption receipt |
| `POST /v1/approvals/request-finance` | `lookup` containing the exact finance status request, `approval_key`, `ttl_seconds` | Original finance job owner with analyze and export grants requests an immutable two-file artifact |
| `POST /v1/approvals/review-finance` | `source`, `approval_id` | Distinct authorized reviewer receives the exact CSV/JSON bundle and action digest |
| `POST /v1/approvals/approve-finance` | `source`, `approval_id`, `action_sha256` | Reviewer approves the precise finance artifact while the definition and source remain current |
| `POST /v1/approvals/status-finance` | `source`, `approval_id` | Original requester sees current approval/consumption metadata |
| `POST /v1/approvals/release-finance` | `source`, `approval_id` | Original requester consumes the approval once and receives the two exact files with its consumption receipt |
| `POST /v1/approvals/recover-finance` | `lookup`, `expected_artifact_sha256`, `expected_consumption_receipt_sha256` | Both original finance files and the consumption receipt |

The catalog's typed declarations include complete ordered column names/types, amount field, currency code/scale/field, period field/grain/type and record key. The execution pilot currently accepts headered UTF-8 CSV using the production reader's exact `DECIMAL(38,12)` numeric mapping for the sum. A definition with unsupported physical types or unexpected source headers cannot publish a result. The finance fixture is an executable example of proposing, reviewing, approving and calculating a financial metric. The output retains source version, period, declared currency and scale, total, selected/excluded and populated/missing counts, exact distinct record count and exact decimal string sum or null. No external API or language model is needed for these deterministic computations.

The current managed engine performs an integrity scan and one combined supervised analytical projection. Whole-source exact distinct verification can exceed the read-only worker's memory limit on high-cardinality datasets. The optional finance scratch mode enables the verified worker to use bounded temporary disk space with a reduced 256 MiB engine budget, retaining the exact source and record coverage checks. Jobs exceeding the supervised resource, disk, authorization or timeout limits fail without a published result. Extending this path to enterprise document collections, custom calculations, further file formats, and physical 100 GB+ managed sources requires additional implementation and acceptance. The desktop's existing large-data capabilities use a separate local data path.

Approval IDs are derived from the signed requester scope and the client idempotency key. Reuse the same key only for exactly the same artifact and requested lifetime. The effective approval expires by the earlier requester/reviewer authorization horizon and requested duration; the tenant policy epoch or changed source also invalidates it. No external write or email adapter is exposed through this approval primitive. If the reply was lost after consumption, inspect the original status and use [recovery](#recover-a-finance-or-quality-report) while authorization remains valid. The audit records the server action. It cannot establish whether a person received the files.

### Releasing an editable financial report

Run an approved single-source metric in **Financial metrics** (מדדים כספיים). After the complete verified result appears, choose **Request financial report approval** under **Editable financial report release**. The request identifies the original finance job, exact metric version, stored period, ordered source binding and requested approval lifetime. The requester must still have analysis and export authority. A pending proposal returns only the approved artifact digest, originating finance receipt and file names, media types, sizes and hashes. The independent reviewer opens **Financial report release** in the same source's review inbox, reads the exact result and expands the two file previews if desired, then approves the exact action digest.

The released artifact contains two editable UTF-8 files.

- `finance-report.csv` (`text/csv; charset=utf-8`) is a two-column table of metric and source references, exact period, units, amount, complete coverage counts and receipt identities. To prevent loss of precision when opened in spreadsheet software, values have explicit textual prefixes such as `decimal:9007199254740993.123456789012`, `integer:2` and `text:ILS`. All fields are CSV quoted, including embedded quotes and commas. The textual prefix also prevents formula interpretation of names or period values beginning with characters such as `=`. The sum is `null:no_matches` when the verified calculation found no records. Analysts may import the text values as exact decimals in a suitable decimal-capable system.
- `finance-evidence.json` (`application/json`) contains the exact canonical amount and count strings independently verified by the original worker, the approved typed business definition, policy revision and complete source binding, original job and receipt, and pinned runtime SHA-256. The source-unit sum is kept as its original fixed-point string, including all twelve fractional digits. A null sum retains its distinct meaning.

The server stores a deterministic JSON artifact which contains the exact two file byte strings and SHA-256 of each. The approval binds the SHA-256 of that entire artifact and the intended authenticated requester destination. The approval request, review, decision, status and release revalidate the original finance receipt and current metric; the decision and consumption transactions additionally fence the exact completed job, active metric definition and source identity. The original owner can check approval status after restart by typing the approval ID with the same source selected. Once approved, the owner can release the bundle once and download both exact files from the managed browser, which also verifies the artifact/file digests and checks current access before download. The files already delivered to the owner are editable local artifacts. The immutable server receipt remains the reference for their original verified contents.

The finance export HTTP test includes exact long positive and negative decimals, a formula-like bilingual name, no matching records, independent review, tampering, concurrent release, expiry, metric retirement, source mutation and revoked export permission. The optional `--previous-binary` parameter creates the original finance job receipts and pending quality approval using a previous signed release before checking migration. The browser test downloads both files via the authenticated managed UI, checks byte digests and parses the CSV independently, verifies Hebrew mobile review and release, and exercises removal of the cached financial report when export access is withdrawn.

### Recover a finance or quality report

A lost response can leave the requester without files after the server has recorded the release. Keep the original workspace, source, job and approval ID. The original requester can check what happened without making another request for approval.

| Report | Inspect the original approval | If it shows Released and the reply was lost |
| --- | --- | --- |
| Finance | **Check financial approval status** | **Recover released financial files** |
| Quality | **Check approval status** | **Recover released report**, then **Download released JSON** |

If the status is pending, wait for independent review. If the report is approved but has never been released, follow the normal release steps. Recovery requires the original decision, current permissions and signing leases. The service checks the physical source and the original artifact. Finance also requires the completed job and active metric definition. Verify file hashes before editing copies. A different quality job clears the old selection. A later download checks the quality result again.

Stop if the receipt, source or approved result changes, if the decision expires or if access is revoked. Never erase the historical consumption. For the API, pass the exact status request under `lookup` and the approved artifact and consumption receipt digests as separate top-level fields. See [grouped recovery](#recover-an-interrupted-delivery) for the separate two-source workflow.

#### Track a job on a small screen

While a job is active, its controls stay in view as you scroll. When tracking ends the panel moves with the page. Scroll to the approval ID field and check that you can see and use it. A completed job and an approved release are separate states.

**If the download disappears**, check which approval is selected. Once the decision expires, the download for that decision is hidden. With continuing access you can still inspect the current verified quality report and the workspace. Request fresh approval if necessary. To recover a different, still valid release, enter its original approval ID, check its status and follow [single-source recovery](#recover-a-finance-or-quality-report). Expiry does not erase files already downloaded.

To exercise both states with disposable identities, add `--activity-layout` to the [browser recovery command](#reproduce-interrupted-delivery-with-synthetic-data). Keep the approved worker and the two recovery options. Use a fresh private screenshot directory for each invocation.

1. The test holds the quality response until it has checked that active controls stay in view.
2. After completion it uses a 390 by 844 viewport, scrolls the approval field into view and checks the panel ends above the field.
3. It requests a separate ten-second approval, obtains a second person's decision and releases the quality JSON. When this short approval expires, its download disappears. The source selector and current quality result stay visible.
4. It selects the earlier live approval and compares the recovered result and receipt with the original release. The ten-second lifetime belongs only to this synthetic check.

#### Reproduce interrupted delivery with synthetic data

Use a disposable environment, trusted current and previous gateways, and a separately approved worker. Set `binary`, `previous`, `worker` and `approved_digest` to the two executable paths, the worker directory and its independently approved manifest digest. Keep any evidence output outside the source tree.

~~~sh
python3.14 -IBS crates/enterprise/tests/finance_export_http.py \
  --binary "${binary:?set the new gateway path}" --previous-binary "${previous:?set the previous gateway path}" \
  --runtime "${worker:?set the approved worker path}" --standalone-digest "${approved_digest:?set the worker manifest digest}" \
  --recovery
~~~

The HTTP fixture checks one finance and one quality approval consumed before upgrade and two more in the upgraded service. It requires one consumption for each of the four approvals. Omitting the previous binary would exercise a single build.

The separate HTTPS browser fixture deliberately discards three responses after the server commits the releases. It recovers finance, grouped and quality reports through the requester UI. Use the Node, Playwright, Python and Chromium setup described under [synthetic approval checks](#run-the-synthetic-approval-checks).

~~~sh
CHROMIUM_BIN="${chromium:?set the browser executable}" \
  node crates/enterprise/tests/workspace_browser.mjs \
  --binary "$binary" --runtime "$worker" --standalone-digest "$approved_digest" \
  --single-report-recovery --grouped-report-recovery --screenshots "${screens:?set an empty private directory}"
~~~

See [expected outcomes and denials](../crates/enterprise/tests/single-report-recovery-protocol.md). These synthetic checks cover local delivery. Production identity, external delivery and operational capacity require separate assessment.

## Desktop finance metric workflow

In the desktop chat, open **Analyze data**, attach local versioned tables, and use the financial metric templates. Ask `Metric fields` or `עמודות למדד` to inspect the authorized catalog directly. Add a relation ID to narrow results, such as `Metric fields t0`. To define a reusable additive metric, specify the exact table relation and column names. For example, with a table `t0` that has `Amount`, `Currency`, `FiscalYear`, `EntryId` and `Department`:

```text
Define metric "Actual spend"
Table: t0
Sum: Amount
Unit: currency ILS
Currency field: Currency
Period field: FiscalYear
Period grain: fiscal-year
Record key: EntryId
Group fields: Department
```

Use the exact stored period value when calculating the metric:

```text
Run metric "Actual spend"
Period: 2025
Group by: Department
```

The definition is bound to the original conversation and unchanged authorized source versions. It first verifies record-key uniqueness and optional many-to-one dimension joins; execution repeats that verification, applies explicit currency/period filters, performs exact integer or fixed decimal sums, and requests complete result coverage. Incomplete group results, unmatched joins, missing amounts and incompatible schemas prevent publication. English and Hebrew forms are provided. This local workflow does not automatically invent definitions, convert currencies, or infer fiscal periods from arbitrary dates. The managed shared catalog is accessed through the separate enterprise API and the authenticated bilingual browser workspace. Its guided profile and approved-period comparison workflow is available. Configured model-assisted plan preview is available for the same two guided investigation intents. Broader conversational planning, generalized joins and dashboards remain future work.

## Next integration gates

- Validate the implemented browser login, scheduled key rotation, SCIM directory connector and source snapshot adapter against customer-approved endpoints, TLS configuration, key publication lifecycle, exact subject mapping and authoritative membership/permissions visibility. Extend directory integration to provider-specific membership and LDAP where required, implement customer-side adapters for their actual source systems, and validate the configured connector refresh interval, retry and policy-expiry behavior with their actual workload.
- Validate the bounded finance scratch path on suitable real external storage at 100 GB+ scale, expand resource-aware recovery and cancellation, and extend the managed workers to further verified computations, structured data formats and document retrieval. Enforce grant checks before every content-bearing operation and recheck dependencies before publishing. Customer-specific connector adapters, row/column policy and classification remain required.
- Provide independently supervised Linux CPU/GPU workers, process and network isolation, multi-tenant scheduling and recovery, organizational audit/SIEM retention, identity and policy administration UI, approval inbox and measured service capacity.
- Expand the managed enterprise workspace beyond its governed catalog and approval inbox with a wider range of independently qualified model-assisted conversational plans, additional durable task types and scheduling, further verified calculations, joins and editable report exports, and evaluate independent business reference cases.

This milestone is a development pilot on one host. Classified-network accreditation, compatibility with a specific customer's identity and source systems, capacity for concurrent business workloads, enterprise model serving and full-feature parity with the desktop require the separate roadmap acceptance gates.

## Release a document report

A search covered three files. Only two contain quotations. All three still matter when someone asks to download the evidence.

1. **Requester.** Reopen your completed literal search. Confirm the phrase, coverage and source order, including files without hits. Request the CSV and JSON only if you have export permission for every selected version.
2. **Reviewer.** Use a separate authorized account. Transfer the approval code through an approved private channel. The code references the action, artifact and ordered sources. It contains no query or passages and grants no access. Inspect the actual evidence before approving. Stop if verification fails or the scope differs.
3. **Requester.** Retrieve the approved files with the original account. A reviewer cannot collect them for you. Keep the originals with their digests. Work on copies. Editing a copy changes what its digest can verify.

The CSV contains coverage and quoted rows. Keep the explicit cell type prefixes, including on text resembling a formula. Use the JSON for the complete verified result, the exact query, reader and runtime fingerprints, and the original line or extracted page coordinates. Protect both files as source data. The PDF search covers the text layer. It provides no OCR or assessment of what the author meant.

### If the reply is lost

Check status before trying again. If delivery committed, recover that same result under the original authorization. A successful recovery reuses the same consumption and returns the same bytes. If the approval expired, a source was revoked, or the parent was cancelled, stop. Recovery requires current access, even for a selected file with zero quotations. A revocation cannot recall files already downloaded.

### Try a disposable workspace

Use the [local HTTP example](#run-the-local-http-example) and the [reopening prerequisites](#reopen-a-verified-search). Supply the separately verified previous gateway with `--previous-binary "$previous"` and add both `--document-search-reopen` and `--document-report-exports`. Use synthetic material only. Keep the current data directory separate from any older gateway. Preserve the pre-upgrade snapshot for rollback. Never use a rollback to revive an invalid approval.

For the [browser exercise](#run-the-synthetic-approval-checks), set the local paths and use a fresh private output directory.

~~~sh
CHROMIUM_BIN="${chromium:?set the browser executable}" \
  node crates/enterprise/tests/workspace_browser.mjs \
  --binary "${binary:?set the new gateway path}" --runtime "${worker:?set the approved worker path}" \
  --standalone-digest "${approved_digest:?set the approved manifest digest}" \
  --mixed-document-search --reference-sources --document-search-reopen \
  --document-report-exports --screenshots "${screens:?set an empty private directory}"
~~~

In the recorded development exercise the service committed the delivery before the reply was lost. Recovery returned exactly one consumption and both files. Removing access to an unquoted PDF in another report blocked further recovery. The HTTP fixture initially expected 409 on an expired review. The gateway correctly returned 403. The corrected expectation passed with the same gateway. These tests cover bounded reports within the 512 KiB artifact receipt limit. Larger reports and production deployment remain unqualified.

## Suggest a document format

[Try format suggestions](FORMAT.md) before confirming a mixed search. A suggestion alone does not search the documents.

## Restore a report after a reload

[Return to the approved report](REPORT-REOPEN.md) from the original requester session. Check the current approval before explicitly recovering any files.

## Compare two literal searches

[Follow two terms across the same three sources](COMPARISON.md). Inspect matching lines and occurrences separately from quotation cards. A PDF page without text remains unknown.

## Recover an approved comparison

[Compare two literal searches](COMPARISON.md) on the same ordered sources. Ask a separate reviewer to approve the pair. If the gateway commits the release but the response is lost, use the original approval to [recover both approved files](PAIRED.md). Check both files against the same release. A code alone cannot restore withdrawn access.

## Read a JSON Lines structure report

[Compare the literal and nested keys](JSONL.md) in the recorded exercise. A missing field differs from an explicit null. Use synthetic sources only. The native path does not need a managed worker.
