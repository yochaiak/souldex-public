# Enterprise 0.26.0 managed queue and recovery verification

The exact release source commit is `3aa6bd678a89a6aa04a68e69b9475ee886c71edd`. The independently staged packages and hosted receiver assets matched byte for byte. The [input record](release-inputs.json) identifies all three release assets. The Apple silicon gateway was built offline from that package and used the [separately reviewed standalone worker](worker-approval.json).

## Managed queue

The managed Apple silicon receiver ran a real synthetic comparison to occupy the single worker while submitting from two tenants and four fixture identities. Each mode ran twice with four and nine simultaneous requests. The control comparison is excluded from the table. One accepted pending task was deliberately cancelled in each phase.

| Queue setting | Concurrent requests | Accepted and queued | Refused | Cancelled | Completed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default eight global waiting slots | 4 | 4 | 0 | 1 | 3 |
| Two waiting slots per tenant | 4 | 3 | 1 | 1 | 2 |
| Default eight global waiting slots | 9 | 8 | 1 | 1 | 7 |
| Two waiting slots per tenant | 9 | 4 | 5 | 1 | 3 |

The table shows one run of each condition. Both repeats produced identical counts. At nine requests with the optional ceiling, each tenant had two admitted tasks. A request over the bound received HTTP 503 without creating a durable task. An authorized exact replay reused its previously admitted task.

The full eight-phase count was 38 queued, 14 refused, eight deliberately cancelled and 30 completed. Exact independent totals and report hashes matched. Each completed comparison had one audited claim, completion and publication. Native queue delay was 250–1,997 ms. Gateway and worker sampled RSS peaked at 31,031,296 and 85,098,496 bytes. Peak allocated space in the disposable service and fixtures was 209,833,984 bytes.

This is an operating envelope for the bounded native Apple silicon test. The 102,400-row wide control is synthetic. The earlier integrity-only busy responses isolate another gateway mode, with different work and timing.

[Queue receipt](managed-queue-load.json) · [Detailed results](LOAD-EVIDENCE.md) · [Reproduction](LOAD-REPRODUCTION.md)

## Pending work, revocation and stopped-store recovery

The managed recovery fixture checked durable queued work across a stop, explicit resume under the active ceiling, and exact saved receipts after restart. The active comparison whose source access was revoked produced no report. Guarded current-policy restore and rollback used separate copies with the approved worker and cap of two. Fresh authorized work published once on each; an older policy snapshot was refused before a listener opened. The preserved original and refused store inventories were unchanged.

Managed receipts retain their physical source binding. The recovery control preserves completed metadata and audit history after a stopped copy, withholds old bound report payloads on the copy and obtains fresh authorized receipts there. At a later guarded start, independently capture and approve the current stopped identity observation and policy.

## Native gateway regression

Fresh locked offline builds checked all 229 registry crates on Apple silicon macOS 26.2 and Ubuntu 24.04 x86-64. Both native gateways served all 171 corresponding source files and passed integrity, 24 JSON Lines refusal controls and guarded current-policy restore. Configured Linux managed modes refused startup before opening a listener. The managed evidence above belongs to Apple silicon only.

[Apple silicon receipt](macos-arm64.json) · [Linux receipt](linux-x86_64.json) · [Linux receiver run, repeated on 24 December 2026](https://github.com/yochaiak/souldex-public/actions/runs/51619568504)

[Managed recovery receipt](managed-queue-recovery.json) records two clean passes with matching logical results. Both reopened eight reports after native restart and kept three pending cancellations. Four pending jobs were interrupted before explicit resume. On separate current-policy restore and rollback copies, the per-tenant cap of two persisted. Each copy required one fresh authorized comparison and retained exactly-once replay. The worker peak sampled across the recovery repeats was 84,869,120 bytes. One repeat ran under host memory-pressure warnings and satisfied the same controls.
