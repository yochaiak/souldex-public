# Enterprise 0.24.0 to 0.25.0 native integrity replay

This receiver fixture checks a stopped, protected source-integrity store on Apple silicon macOS with synthetic identities and two tenants. Download the public 0.24.0 source and corresponding offer signed out. Verify the release-input manifest and archive checksums before extraction. Prepare exactly the registry artifacts from each edition's lockfile, then build both gateways offline in separate initially empty targets. Use the gateway digests recorded by the receiver qualifications as the fixture's independent executable pins.

The fixture runs the shipped tools and native gateway on loopback. It keeps existing receipts and the audit and policy histories in the stopped 0.24.0 original. It captures an independent 0.24.0 policy observation and checks it against the earlier administrator-authorized actions, both tenant histories and the synthetic static identity. It recaptures that same current policy using the 0.25.0 adapter and pinned executable on a separate frozen authority copy. The 0.25.0 checkpoint must preserve the current policy and identity observation and pin the 0.25.0 binary. The fixture reviews the output against its independent synthetic controls and approves only the matching checkpoint. An actual operator obtains approval of the exact checkpoint hash separately, under the current authorization policy.

The guarded reopen uses another stopped copy. A 0.24.0 checkpoint presented to the 0.25.0 adapter must be refused before a listener opens, as must a stale policy snapshot and a 0.25.0 checkpoint presented to the previous adapter. On the valid 0.25.0 copy, the unchanged tenant's original receipt reopens exactly. The two historical receipts under the changed tenant policy, current revoked access and a cross-tenant request remain denied. A fresh check by the actor still authorized under current policy verifies the original source, gains one durable result and reopens on restart. Both tenant policy histories and the original integrity audit-chain prefixes stay intact. Each audited original or fresh operation has one durable submission, claim and completion.

Each successful native start records a new static identity observation, even if the reviewed keyset and trust policy did not change. A second guarded start refuses the checkpoint bound to the earlier observation. On the second stop, repeat independent capture and approval from current authority. The fixture compares both observation generations, verifies that the trust and keyset digests, key deadline and both tenant histories remain intact, and then verifies the successful guarded restart with the newly reviewed checkpoint.

Rollback uses a fresh copy of the preserved 0.24.0 original with the matching reviewed 0.24.0 executable and independently approved 0.24.0 checkpoint. The 0.24.0 gateway must reopen the unchanged tenant's original receipt, maintain current revocation and changed-tenant receipt fences, and withhold the job created solely under 0.25.0. The fixture never starts 0.24.0 on the upgraded store. The preserved original, protected approval copy and rejected snapshots must match their original inventories after verification.

For reproduction from already built, qualified package inputs, invoke the receiver script with the exact source trees and binary pins:

```sh
policy='(version 1)(allow default)(deny network*)(allow network-bind network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))'
sandbox-exec -p "$policy" python3.11 -IBS upgrade_replay.py \
  --old-kit "$baseline_source" --old-binary "$baseline_executable" --old-pin "$baseline_sha256" \
  --new-kit "$candidate_source" --new-binary "$candidate_executable" --new-pin "$candidate_sha256"
```

Only the sanitized first-party test results are retained. The run creates disposable protected state and ephemeral test credentials in a temporary directory. External identity, production data, managed workers, active connector schedules, cross-host store migration and any downgrade of a 0.25.0 store are outside this receiver's measured scope.

## Exact receiver result

Three fresh synthetic runs on Apple silicon macOS 26.2 produced byte-identical sanitized receipts. The 0.24.0 released source commit was `19a4aaa2529d147acd73a021733aa5fb7a405156`; the 0.25.0 candidate was `985ec940c1f3896b86cd9b00b7181b84c35fac64`. Both receivers used Rust 1.97.1 and separate initially empty build targets. See the baseline qualification, exact public release input pins, and candidate qualification alongside this fixture.
