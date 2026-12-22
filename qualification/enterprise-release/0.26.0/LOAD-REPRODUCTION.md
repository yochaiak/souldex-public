# Native managed queue admission and drain

The fixture uses the exact 0.26.0 source kit's finance, issuer and worker-sampling test helpers and a separately prepared, reviewed standalone worker. It creates two tenants, four identities with separate approval roles, two independently checked synthetic ledgers and one 100,000-row wide synthetic comparison. That wide comparison holds the single real worker and is explicitly cancelled after synchronized submissions are observed pending. No application pacing or runtime changes are used. If the wide job finishes before overlap is demonstrated, the fixture fails.

Compare the default global eight-slot limit with the opt-in cap of two waiting slots per tenant. Run each combination with four clients (three Alpha, one Beta) and nine clients (seven Alpha, two Beta), twice in counterbalanced order. Cancel one pending Alpha comparison in each phase. Drain the other accepted work and independently check its exact Decimal two-period totals, hashed parent and child receipts, owner scope and one claim, completion and publication per result. Denied requests have no scope-visible task; cancellation remains unpublished. The blocker is a control and is excluded from the workload counters.

Submit round trip uses the monotonic client clock. Queue delay is measured from the enrolled task's creation to the native child claim in the durable audit log; claim-to-completion is also from the native audit. These are scheduler/worker timings rather than end-to-end HTTP measurements. Phase wall time includes all validation and the drain. Resource evidence is sampled (worker every 30 ms; gateway and disposable allocated files every 40 ms), so peaks may omit shorter transients. The 20 GiB internal reserve remains in force, the synthetic fixture has a 384 MiB storage ceiling, and the managed worker uses the native application's restrictions and local loopback fixture.

From the folder containing this script, use the source tree extracted from the verified archive and the exact qualified binary. Pass the separately received worker pin, not a digest freshly derived and self-approved by the test operator.

```sh
python3.11 -IBS managed_queue_load.py \
  --source "$candidate_source" --binary "$candidate_executable" \
  --binary-sha256 "$approved_candidate_executable_sha256" \
  --runtime "$independently_approved_worker" \
  --approved-runtime-sha256 "$approved_worker_manifest_sha256" \
  --work-dir "$protected_synthetic_work_dir"
```

The receipt describes a single native Apple silicon host, two synthetic tenant scopes and the exercised managed saved-comparison route. Ordinary release qualification for interrupted pending work, current-policy restore, revocation and rollback is measured separately on the same candidate.
