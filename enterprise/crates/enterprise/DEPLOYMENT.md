# Enterprise 0.26.0 · local evaluation

The enterprise gateway is a separate process and private SQLite service root. The current source implements a loopback operational pilot. The full pilot API and fixtures are described in [`docs/ENTERPRISE-PILOT.md`](../../docs/ENTERPRISE-PILOT.md). The desktop/Enterprise binaries and their service data remain independent.

## Source build

Build from the pinned root Cargo workspace (`Cargo.toml`, `Cargo.lock`, workspace crates and their declared source resources). Enterprise resolves its Rust dependencies through the lockfile. The source build runs independently of Desktop and PANTHEON. The source build requires the Rust toolchain, platform SDK/C compiler and cached locked registry crates. The prior Apple silicon build used Rust and Cargo 1.97.1 and macOS SDK 26.2. Start with all locked dependencies in the cache.

```sh
cargo build --locked --offline -j 1 -p souldex-enterprise
cargo test --locked --offline -j 1 -p souldex-enterprise
```

These commands create local candidates and do not install or sign them. A fresh dependency cache requires authorized provisioning from the locked versions. No user-specific path, credentials, chat data, customer records, sqlite databases, model resources or build caches belong in a public source archive. Preserve the release owner's reviewed license and locked-dependency notices. This source projection embeds the [reviewed gateway files](../../releases/enterprise-files.txt) in the public-access source route. Run the [local source-delivery check](../../docs/GATEWAY.md) after rebuilding. The evaluation package contains no executable or installation credentials.

## Limit the waiting queue

One worker runs a managed calculation. Up to **eight** saved comparisons can wait across all tenants. A local administrator can also set a common ceiling of one to eight waiting comparisons per tenant. A limit of three lets two users from the same tenant queue three jobs between them. A fourth request for that tenant must wait until a place is free. Another tenant can still use free places. The ceiling limits admission for the whole tenant. The release verification records the synthetic workload, exercised concurrency and observed results. Use that evidence for the measured local configuration.

Use a disposable, configured service on the evaluation host. Set `binary` to the absolute path of the newly built gateway and `private_service` to the existing private service directory. Use the local administrator account. Start by checking the setting. Status opens the task store and may initialize its database or schema.

~~~sh
printf '%s\n' '{"operation":"saved_queue_limit_status"}' | "$binary" admin "$private_service"
~~~

Record the value of `pending_per_tenant`. A null value means only the global bound applies. To set the additional ceiling to three, run

~~~sh
printf '%s\n' '{"operation":"saved_queue_limit_set","pending_per_tenant":3}' | "$binary" admin "$private_service"
~~~

Changes persist across restarts and leave a record of the local operator. Lowering a limit keeps accepted work. New jobs and explicit resumes of interrupted jobs must satisfy the current limit. An exact replay of a previously accepted request still requires current authorization. If the gateway returns HTTP 503, check the task by its original ID and retry after capacity returns. A refusal at the limit creates no new queued task. The generic response alone cannot identify the cause.

To restore an initially unset limit, use the following command. For a prior numeric limit, restore that value with the set operation. Repeat the status check. Clearing the tenant ceiling keeps the global bound and audit history.

~~~sh
printf '%s\n' '{"operation":"saved_queue_limit_clear"}' | "$binary" admin "$private_service"
~~~

The local commands do not introduce a new HTTP endpoint. Stop the service and take a consistent snapshot before upgrades. Retain the previous binary and its matching data together for a rollback. Do not open upgraded data with an older binary.

## Managed runtime support

The managed CSV/finance/PDF supervisor is currently macOS-only. The existing reference path is the intact, administrator-selected signed Apple Silicon `SOULDEX.app` bundle. An explicit independently pinned standalone mode is described below. In sealed-app mode, the path identifies `SOULDEX.app/Contents/Resources/DataRuntime`; the bundle can reside in an administrator-selected directory and its path is canonicalized. Keep the bundle name, internal layout and app seal intact. The DataRuntime contains the pinned worker/reader/query scripts, requirements and verified packages. The current Desktop 0.73.0 reference embeds DuckDB 2.0.1 for Darwin arm64 CPython 3.11 and optional pypdf 7.4.1. The broker resolves the external approved Homebrew CPython 3.11 executable to the canonical Cellar path and pins it together with the sealed bundle assets. The currently qualified interpreter location is `/opt/homebrew/opt/python@3.11/Frameworks/Python.framework/Versions/3.11/Resources/Python.app/Contents/MacOS/Python`, resolving within `/opt/homebrew/Cellar/python@3.11`. The sealed-app command requires an intact approved app. Standalone use has a separate command and trust check.

The gateway checks the app's strict/deep integrity, protected/canonical paths and unchanged file pins. The worker is constrained to approved literal files, a bounded private optional scratch space only where explicitly configured, no network or arbitrary SQL, a 20 GiB internal storage reserve, bounded timeout, observed RSS and memory-pressure limits. Non-macOS managed workers fail as unavailable. Intel Mac and Linux/Windows managed worker paths remain unqualified. The upstream team evaluated standalone mode on the same arm64 host. Independent distribution remains unqualified. Native gateway operations are separate from the managed CSV/PDF worker. The release verification documents Linux x86-64 native integrity and JSON Lines acceptance. The 0.26.0 managed saved-queue receiver is a separately approved Apple silicon macOS path; the 0.25.0 operator evidence covers synthetic connectors. Keep broader Linux features and production deployments separate from those results.

### Standalone managed runtime

An operator can select a capsule independently of the Desktop app. This requires the exact trusted SHA-256 of `runtime-manifest.json`, obtained separately from an approved artifact/source review. Providing a capsule-generated digest as its own authority does not establish trust. No manifest digest is accepted automatically, no fallback to the signed-app or integrity-only modes occurs, and the reference signed-app path and receipt fingerprints remain unchanged. The standalone root must be absolute, canonical, protected against other local users, and free of symlinks, extra files/directories and unlisted content.

```sh
# Supply the administrator-approved digest independently of the runtime directory.
"$binary" verify-standalone-runtime /approved/runtime "$trusted_manifest_sha256"
"$binary" serve-standalone "$private_service" "$identity_config" 0 /approved/runtime "$trusted_manifest_sha256"
```

The closed manifest schema `souldex-enterprise-runtime-v1` / `macos-arm64-cpython311` contains `files` and `host_files` arrays of `{path,bytes,sha256}` entries with unique canonical logical labels and lowercase SHA-256. The payload consists only of `apps/desktop/scripts/{data-requirements.txt,data_worker.py,data_readers.py,data_query.py}`, `.private/data-1/_duckdb.cpython-311-darwin.so`, the declared DuckDB package/distribution metadata and optional matching pypdf package/distribution metadata. The manifest is independently read, hashed and identity-pinned. The approved host inventory pins the canonical Homebrew CPython 3.11 executable, framework library and Info.plist, the readable standard-library tree excluding `site-packages` and the configuration tree, and five canonical Homebrew-library dependencies (`libmpdec`, `libcrypto`, `libssl`, `libsqlite3`, `liblzma`) of the current verified interpreter. The sandbox permits those pinned canonical literal paths and closed trees, OS system trust paths, the existing scoped source paths and existing bounded authorized scratch; it grants no broad Homebrew content access, site-packages, network, arbitrary SQL, or subprocess execution beyond the approved interpreter. The operating system and trusted local owner/administrator remain the trust boundary, including OS dynamic libraries. This does not attest the hardware or protect against a malicious host administrator.

Each startup verifies the closed manifest, file bytes, safe ownership/mode, identity and dependency alias mappings. The existing per-worker authorization heartbeat remains active, and pre/post runtime checks revalidate every pinned path and alias. A mutated runtime cannot be used on the current gateway, even when the altered file's bytes are restored. Stop the affected gateway and use a separately approved exact digest on a fresh startup. The prior immutable receipts are historical records bound to their verifying fingerprint; current source/authorization and existing receipt fences still apply.

### Which path should I use?

| Goal | Start with | Boundary |
| --- | --- | --- |
| Check access, source delivery and recovery | Gateway alone | No approved worker or Desktop required. No finance calculation. |
| Run the eight-row budget example | Signed app and `verify-runtime` | The pilot's `--app` option selects this mode. |
| Compare the signed and standalone paths | A separate build of this source, a trusted signed reference and the fixture below | The fixture creates and discards one local runtime. It supplies no release manifest. |
| Deploy an independent runtime | A separately reviewed payload and the exact manifest digest from a trusted channel | This source kit does not supply either. Keep the service stopped until they are available. |

### Repeat the comparison locally

Use Apple silicon macOS with the required Homebrew CPython 3.11 setup, OpenSSL and Python 3.14 for the test driver. Keep at least 20 GiB free plus space for the build, runtime copy, synthetic service and backup. Start at the archive root. Set `APP` to an independently approved, intact SOULDEX 0.73.0 bundle. Confirm the app and the host independently before continuing. A digest derived from an unknown directory cannot establish trust.

The reference procedure optimized the gateway and SHA-256 implementation. Use those settings consistently for the gateway and library test executable. The optional Rust test exercises worker isolation and the authorization heartbeat. Check that it reports exactly one test passed. Without this test there is no new sandbox result.

~~~sh
umask 077
export CARGO_BUILD_JOBS=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0
cargo build --offline --locked -j 1 -p souldex-enterprise \
  --config 'profile.dev.package.souldex-enterprise.opt-level=2' \
  --config 'profile.dev.package."sha2@0.10.9".opt-level=2'
cargo test --offline --locked -j 1 -p souldex-enterprise --lib --no-run \
  --config 'profile.dev.package.souldex-enterprise.opt-level=2' \
  --config 'profile.dev.package."sha2@0.10.9".opt-level=2'
~~~

Set `RUST_TEST_BINARY` to the exact library test executable just printed by Cargo. Use the executable and the gateway from this same build. Verify the source endpoint before starting the comparison.

~~~sh
binary=target/debug/souldex-enterprise
python3.14 -IBS crates/enterprise/tests/source_offer.py "$binary"
python3.14 -IBS crates/enterprise/tests/standalone_runtime.py \
  --binary "$binary" \
  --signed-reference "${APP:?Set APP}/Contents/Resources/DataRuntime" \
  --rust-test-binary "${RUST_TEST_BINARY:?Set RUST_TEST_BINARY}"
~~~

The [fixture](tests/standalone_runtime.py) verifies the signed reference before and after selecting a temporary copy of the required components. It enumerates a separately approved host configuration. It then changes files in the disposable copy, checks refusal, compares two synthetic workflows and deletes the fixture on normal exit. Keep output private. Never reuse or publish a fixture digest as an administrator approval.

The upstream comparison on one Mac used 133 selected payload files and 2,861 host entries. Its two modes produced the same five totals and three reconciliations across eight synthetic sources. The exercise included thirteen ledger rows and two contradictory passages. It also checked denied access, reviewed release, restart, a fresh receipt after cold restore and revocation. Thirteen invalid-input cases and both attempts to use the wrong mode were rejected. After a live file change the affected process refused work even when the bytes were restored. It produced no failed-job receipts.

These are reference observations from a separate build. To confirm this source edition, check the new run's permission and recovery fields, refusal outcomes and both sets of totals. Process timings and fresh receipts can differ. One functional comparison cannot establish relative speed. PDF assets were pinned. Standalone PDF extraction, independent installations, production service, other host configurations and recovery on another machine remain unqualified.

### Restore or upgrade

Stop the affected service. Keep the protected service root, immutable objects and prior trusted runtime together with the matching gateway and source. Review the replacement and host independently, validate the new manifest digest and rerun the diagnostic before starting a fresh process. After a cold copy check the restored audit chain and perform a fresh authorized job. Never edit a historical receipt to fit a changed fingerprint. For rollback, restore the consistent earlier snapshot, trusted inputs and earlier binary together. Keep the service stopped if any part is missing.

### Verify a local candidate before starting a service

For these extended tests use Python 3.14 and OpenSSL. The sealed data worker still uses the approved Python 3.11 interpreter. Start at the source root and set the runtime path to the approved bundle. Use only the generated examples.

```sh
binary=target/debug/souldex-enterprise
runtime="/chosen/path/SOULDEX.app/Contents/Resources/DataRuntime"
"$binary" verify-runtime "$runtime"
python3.14 -IBS crates/enterprise/tests/runtime_probe.py --binary "$binary" --runtime "$runtime"
```

This command explicitly checks the current runtime using the service startup checks, then runs the actual supervised CSV quality and exact finance workers on four generated rows in a disposable private temporary directory. It opens no HTTP listener, accepts no organizational file and does not provision a service or write a policy database. Successful JSON contains `state=ready`, the CSV quality and finance runtime hashes and an optional PDF asset-pin indicator. `state=unavailable` with nonzero exit status identifies a bounded compatibility stage (`platform`, `resolve_runtime`, `host_resources`, `app_layout`, `runtime_requirements`, `host_python`, `runtime_pins`, `app_signature`, `runtime_integrity`, `smoke_fixture`, `csv_quality`, or `csv_finance`) and a safe reason. A ready response qualifies the two synthetic CSV operations at that time. PDF extraction, connectors, authentication, model planning, deployment and storage scaling have separate tests and authorization requirements.

### Reproduce the synthetic ministry workflow

For a standalone evaluation on Apple Silicon, start with the reviewed offline worker kit above. Use the absolute canonical capsule path and the manifest SHA-256 supplied by the administrator's independent review. From the Enterprise source directory, verify the worker and run the synthetic investigation.

```sh
binary=target/debug/souldex-enterprise
standalone_runtime=/approved/runtime
"$binary" verify-standalone-runtime "$standalone_runtime" "$trusted_manifest_sha256" &&
  python3.14 -IBS crates/enterprise/tests/ministry_workflow_http.py \
    --binary "$binary" --runtime "$standalone_runtime" \
    --standalone-digest "$trusted_manifest_sha256"
```

For a signed Desktop-managed worker, use the `runtime` from the preceding verification command.

```sh
python3.14 -IBS crates/enterprise/tests/ministry_workflow_http.py \
  --binary "$binary" --runtime "$runtime"
```

The live revocation check creates a temporary 48,758,784-byte text file and copies the stopped service during recovery. Reserve space for both above the host’s 20 GiB guard. The fixture uses a loopback listener, a private temporary service, a locally generated test identity and synthetic data. It provisions original and revised budgets, procurement, invoices and payments. It checks authorized metrics and reconciliations against independent decimal arithmetic, retrieves conflicting source passages and verifies that partial permission prevents admission.

An independent reviewer authorizes the exact editable payment CSV and accompanying JSON evidence. After release and service restart, recovery must return the same bytes and the same consumption proof without another computation or release. The fixture also exercises an incorrect recovery proof, restricted access, a cold physical copy that requires a fresh authorized receipt, and live cross-source revocation. Successful JSON includes `consumed_release_recovery_verified` and `cold_copy_fresh_receipt_verified`. The fixture removes the temporary service state and synthetic sources on exit. This exercise qualifies the local workflow on synthetic data.

### Recovery after copying or moving a physical source

Use the [guarded offline reconnect procedure](RESTORE-RECONNECT.md) before starting a stopped restore under an approved static identity. The preflight verifies the current checkpoint and inspects authorization on a private copy of the restored database.

Stop the isolated service before copying its complete private state and object store. Restore to a protected service directory, restart with current authorized identity configuration and inspect the restored source registrations and grants. A content-addressed stored object copied to a new inode can have exactly the same bytes and hash while the previous analytical receipt correctly returns HTTP 409 `source_unverified`. The receipt binds the original physical identity and is not reassociated. Reconfirm the exact source grants, active metric and source bytes; start a fresh authorized calculation using a new job ID and idempotency key. The new receipt binds the restored physical object. Any new report release requires the usual independent approval. The bilingual workspace now directs users to a new check after physical restoration instead of attempting to reopen stale receipts.

For an unavailable file reference outside the service directory (`import_reference`), the trusted operator may explicitly submit the replacement canonical path with `restore: true` only when the replacement bytes hash to the identical registered version. The loader refuses ambiguity or replacement of an ordinary stored object, preserves a still-valid original reference, and applies the existing policy/revision and connector lease guards. The old receipt remains immutable, so execute a fresh authorized job after restoring the reference. See the read-in-place section of the pilot documentation for the exact admin request. This is recovery behavior for a synthetic private copy, not a production backup guarantee.

## Feature and integration limits

Implemented pilot operations include policy-bound accounts, roles, workspace/source grants and revision fences; local/offline JWT verification, optional JWKS renewal, browser authentication and scoped SCIM/source synchronization; immutable source objects and in-place references; bounded managed quality, schema, approved finance sums and period comparisons, native text/Markdown and managed PDF text-layer search, exact two-source reconciliation, saved verified comparisons, approval-gated editable financial export and audit; bounded admission, cancellation, revocation and restart/receipt recovery. Optional model planning uses an operator-configured local/private trusted endpoint, schema-constrained proposals and explicit confirmation. It is not required for deterministic operations. Directly connecting AD/LDAP, Exchange, SharePoint, SQL Server or customer ERP needs customer-specific qualification, permission mapping, connector implementation and deployment checks. The loopback pilot is not a production external network service, full per-row/column access policy, multi-node/Linux worker fleet, SCIM provisioning server, or claims of measured large-customer concurrency. See the pilot documentation for specific tested versus simulated functionality and current roadmap.
