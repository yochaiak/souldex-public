# Enterprise 0.26.0 managed saved-queue load

The release-matched gateway SHA-256 was `cb36ceaa6ada15de66f74ccb9160af4df2c7d69377e67a0939ab842ada8f6723`. The separately reviewed standalone runtime manifest SHA-256 was `4d5d7702ff621b6760af132e43971f5bdabfd36a4d078c814b1aaf88fe70c904`. The candidate source commit was `cc43568f00cbeda90e02a6abcea2e2cd91806c4b`. This was an Apple silicon, macOS 26.2 native loopback fixture with two synthetic tenants and four ordinary fixture identities. One existing managed financial comparison held the actual worker for each phase; it was observed running through admission and explicitly cancelled outside the counted cohort. See [reproduction](LOAD-REPRODUCTION.md).

All eight measured phases passed. The counts below are per run, with both repeats producing identical counts. Each phase deliberately cancelled one still-queued Alpha task, then drained the remaining accepted work.

| Mode | Concurrent submissions | Accepted and observed queued | Refused | Cancelled | Completed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Global default | 4 | 4 | 0 | 1 | 3 |
| Per-tenant cap of 2 | 4 | 3 | 1 | 1 | 2 |
| Global default | 9 | 8 | 1 | 1 | 7 |
| Per-tenant cap of 2 | 9 | 4 | 5 | 1 | 3 |

Across both repeats, 38 of 52 submissions entered the queue, 14 were refused, 8 accepted tasks were cancelled and 30 completed. The opt-in cap admitted Alpha 2 and Beta 1 in each four-client run, and two per tenant in each nine-client run. Beta's two submitted requests were accepted in both nine-client cap runs. All five refusals in each cap run occurred at Alpha. The observed enqueue order does not establish scheduler fairness or reserved tenant capacity.

The completed receipts matched independent Decimal totals and coverage, actual artifact hashes and owner scope. Each completed comparison produced exactly one audited claim, completion and publication. A replay of an already queued task returned its exact prior state. Cross-tenant status read was denied. Refused IDs were absent from the stopped disposable SQLite store; cancelled tasks produced no published reports.

| Measurement | Observed envelope |
| --- | ---: |
| Accepted HTTP submit round trip | 3.583–17.163 ms |
| Refused HTTP submit round trip | 7.185–19.125 ms |
| Native queue creation to child claim | 250–1,997 ms |
| Native child claim to completion | 245–281 ms |
| Full phase including exact checks and drain | 862.809–2,370.301 ms |
| Gateway peak sampled RSS | 31,031,296 B |
| Worker peak sampled RSS | 85,098,496 B |
| Disposable allocated disk peak | 209,833,984 B |

Exactly one concurrent managed child was observed. Worker RSS used 30 ms sampling; gateway RSS and allocated bytes used 40 ms sampling. These are sampled maxima and can miss shorter transients. Native Apple silicon memory pressure was normal throughout the sampled run. Measurements cover local synthetic inputs and this release profile. The first draft harness used noncanonical task identifiers and stopped at HTTP 400; a fresh run with canonical test identifiers produced the qualifying receipt. No gateway, worker, admission setting, or memory bound was changed to address that draft fixture error.
