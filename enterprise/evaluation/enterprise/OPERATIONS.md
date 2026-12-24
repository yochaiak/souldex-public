# Running the Enterprise evaluation

## Host requirements

For the Linux x86-64 integrity path, prepare Rust and Cargo 1.97.1, the native C compiler and linker, OpenSSL, Python 3.11 or newer and an offline Cargo cache populated for this lockfile. The gateway build invokes `python3`. Keep a matching copy of the complete checkout and its dependency notices. The basic exercise starts only the gateway.

Managed finance uses Apple silicon macOS and an independently approved standalone capsule or a sealed SOULDEX.app with its matching DataRuntime, packaged DuckDB extension and Homebrew Python 3.11. See the 0.23.0 managed qualification. Linux gateway startup with a managed runtime is refused.

Reserve at least 20 GiB free on the internal volume for managed work. This is the gateway’s free-space guard. Run one evaluation at a time. Allow room above that threshold for a local build, the runtime and the backup. A clean one-job development build with debug information and incremental compilation disabled used about 490 MiB of build output on the test machine. Expect host-dependent results. The exercise prints the stopped service’s size. Its eight rows provide no production memory or throughput estimate. Watch free space, memory pressure, worker limits and competing jobs. Measure representative data before sizing a deployment.

For an offline installation, stage the source and tools first. The build uses `cargo build --offline --locked`. If it reports a missing crate, prepare a reviewed cache for this lockfile on an authorized machine. A private binary kit may skip the build. Keep the read-only installation and disposable state separate. No package manager is invoked during the pilot.

## Synthetic connector path

The native connector evaluation on Apple silicon covers a loopback HTTPS directory and source endpoint, exact subject and source bindings, complete observations, replay, and expiry or withdrawal of access. Keep the read-only provider credentials outside service backups. Disable connector schedules before a guarded offline restore. See the [connector scope](../../docs/ENTERPRISE-PILOT.md#read-only-scim-directory-synchronization) and the [prior stopped-copy upgrade evaluation](../../crates/enterprise/RESTORE-RECONNECT.md#prior-stopped-copy-upgrade-evaluation).

## Managed pending work and recovery

Use the separately approved Apple silicon worker for the managed saved-comparison queue. The gateway permits one running worker and up to eight saved comparisons waiting across tenants. Its optional pending ceiling limits new waiting work per tenant. Record the current setting and keep result receipts private. Use the release verification to check the measured scope for cancellation, current grants at restart and stopped-store recovery. See [queue configuration](../../crates/enterprise/DEPLOYMENT.md#limit-the-waiting-queue) and [guarded restart](../../crates/enterprise/RESTORE-RECONNECT.md).

## Operator and accounts

The terminal operator is the administrator. The evaluation calls the installed binary’s `admin` command over stdin, then starts `serve` on port zero. It makes a temporary directory with owner-only access, generates a fresh test identity configuration using the project’s [gateway fixture](../../crates/enterprise/tests/gateway_http.py), and discards the local signing key and service files at normal exit. The issuer is an inert example domain. No production sign-in is needed. The [sample account declaration](account.example.json) is illustrative. Provisioning the account alone confers no role or grant.

| Subject | Role | Read | Analyze | Export |
| --- | --- | --- | --- | --- |
| planner | member | yes | yes | no |
| reviewer | metric_reviewer | yes | no | no |
| observer | member | yes | no | no |
| auditor | auditor | no | no | no |

Source authorization binds the tenant, workspace, object digest and ACL revision. Grants expire with the synthetic source lease. The temporary identities issue short-lived local access tokens. No token is printed. Do not reuse fixtures or test identities outside the example. After an interrupted process, confirm that its gateway has stopped and remove only that evaluation's temporary folder. The generated reports are separate files owned by the caller.

## Self-hosting beyond the disposable exercise

Use a separate local service account with a dedicated private directory. The [operator manual](../../docs/ENTERPRISE-PILOT.md#host-administration) specifies the identity schema, signed access-token requirements, service command, role changes and source registration. Set the following variables to a reviewed executable, a new isolated service directory and an administrator-controlled identity configuration. `PORT` is a free local port. The configuration is intentionally absent from this archive.

~~~sh
umask 077
mkdir -m 700 "$SERVICE"
"$BINARY" serve "$SERVICE" "$IDENTITY" "$PORT"
~~~

Append the resolved sealed DataRuntime path and the desired timeout to enable managed data operations as described in the manual. Keep records and backups outside any distribution input. Leave SCIM, remote key refresh, model planning, network connectors and spill disabled unless they have been separately qualified. The HTTP workspace requires a separately configured browser identity flow. Review public access to the exact source ZIP before serving the software over a network. Obtain explicit authorization for any external deployment.

## Backup, upgrade and rollback

1. Stop new work. Finish or cancel jobs and settle pending approvals under their original runtime and policy. Record the gateway build digest, served source ZIP digest, signed DataRuntime identity, policy revisions and expected audit heads.
2. Stop every writer. Copy the entire service directory including SQLite files and sidecars, managed objects and receipts into a fresh private backup. Verify file digests against an independently retained inventory. Keep identity configuration, approved external files, storage and recovery material under separate operator control.
3. Restore into a new empty location with the original software first. Compare inventory bytes and all audit heads and preserve the native lock file. [Capture, independently approve and verify current authorization before reconnecting](../../crates/enterprise/RESTORE-RECONNECT.md). Recheck source access, one permitted analysis and a denied action. A directory copy can invalidate original physical file bindings. Preserve original records and handle `source_unverified` explicitly. Check the bytes, grant, ACL and source identity. Follow the [reference recovery procedure](../../docs/ENTERPRISE-PILOT.md#read-in-place-file-ingestion) for referenced files. Perform a new authorized calculation for the copied evaluation object. Never edit SQLite or receipts to manufacture a passing status.
4. Stage a candidate alongside the previous installation. Repeat the checks on a separate copy for the new build. Test any schema and data migration on the copy. Record which old receipts still verify. Validate the new gateway’s source endpoint against its own manifest. Promote only after operator review.
5. To roll back, stop the candidate and restore the preserved earlier software, matched runtime, policy and pre-upgrade storage. Keep the failed candidate and its data separate until reconciled. Never open migrated storage with an older binary without a tested migration path.

The automated example covers steps 1–3 for local managed objects with no external references. It verifies four scope-specific audit chains with the native administrator, cold-copies every file twice, checks the digests and verifies access in a fresh process. It runs no live backup and performs no database migration between versions. The original job status on the copied file returned HTTP 409 in this environment. New authorized work succeeded. A full cross-host restore, real identity rollover, off-machine backups and historical receipt availability need independent validation.

The 0.28.0 [stopped-copy finance exercise](../../crates/enterprise/RESTORE-RECONNECT.md#prepare-a-stopped-0270-finance-copy) stages 0.27.0 and 0.28.0 separately with the same approved Apple silicon worker, static local identity and synthetic inputs. Keep the rollback copy and its exact matched approvals independently protected.

## Boundaries for production

Before handling real information, require named administrators and recovery owners, an approved identity provider, protected transport, organizational retention policy, tested restore and key lifecycle, least-privilege storage, isolation and capacity tests, monitoring, and incident procedures. Review model and connector egress separately. The local evaluation carries no service commitment or certification.

## Signed runtime checks

Follow the [preflight and larger synthetic workflow](../../crates/enterprise/DEPLOYMENT.md) using a gateway compiled from these sources. Keep the eight-row and thirteen-row evaluations separate. The latter checks the original receipt after a same-object restart, then verifies that a physical copy requires fresh authorized work.

## Standalone service recovery

The eight-row pilot accepts either a separately approved standalone worker or a signed app. For the separate standalone comparison use the [operator procedure](../../crates/enterprise/DEPLOYMENT.md#repeat-the-comparison-locally). The fixture exercises a disposable runtime and never enrolls a service. For a changed worker or host, [restore a trusted set](../../crates/enterprise/DEPLOYMENT.md#restore-or-upgrade) before restarting. A failed check leaves the worker unavailable.
