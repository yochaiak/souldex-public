# Enterprise 0.28.0 verification

The release source is `8f53c961334bdbaa61a84e7dcc09ea859d612c59`. The package has 203 files, and 196 of them are listed with a checksum. The gateway serves 176 source files, and each one matches the package. Both ZIP files were built twice with identical bytes. The clean builds used 229 verified locked crates and had no network. [Release downloads](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.28.0) · [Linux workflow](https://github.com/yochaiak/souldex-public/actions/runs/51543198312)

| Receiver | Verified workflow |
| --- | --- |
| Apple silicon macOS 27.3.1 | Locked offline source build, integrity, JSON Lines, current-policy restore, managed finance and PDF with an approved worker, two-role browser review and delivery, stopped-copy upgrade and rollback |
| Ubuntu 24.04 x86-64 | Unprivileged locked offline source build, integrity, JSON Lines and current-policy restore. Both managed start modes were refused before listening. |

All 68 test runs passed with the gateway from the clean macOS build. [`tests.json`](tests.json) lists the command of each one. Replace the words in capitals with your own paths. 110 Rust tests passed, and nine more passed with the managed worker.

## Can people reach data or reports they are not allowed to?

| Situation | Result |
| --- | --- |
| A member of another tenant who holds every role there repeats requests of the first tenant | All 82 routes that work with tenant data refused. The audit holds every attempt. |
| A source permission is revoked while a comparison, a record comparison or a document or PDF search runs | The job publishes nothing. The audit has no completed event. |
| A report is not approved, was already released, lost its export permission after approval or its source changed | The release is refused. The person who requests a release cannot approve it. |

## Does work survive a crash?

| Situation | Result |
| --- | --- |
| The gateway is killed around the release of seven approved reports | Every approval was used once. The owner received the exact approved files. |
| One comparison runs, eight wait and a ninth arrives | The ninth is refused without a record. After a kill the waiting ones finish with exact results. |
| The operator allows two waiting comparisons per tenant | The third is refused. Another tenant still finds a place. |
| The gateway starts with a worker that is not approved | Refused. The stored data stays unchanged. |

## Upgrade from 0.27.0 and back

Two reports were approved on 0.27.0. The reply to one release was cut off on purpose. [`upgrade.py`](upgrade.py) repeats the whole check.

| Path | Result |
| --- | --- |
| Upgrade on the original storage | Both reports were collected again with identical bytes, also after a second guarded restart. Each approval still had one use. |
| Upgrade on a physical copy | Both old receipts returned HTTP 409 `source_unverified`. A new calculation gave the expected figures. |
| Rollback to 0.27.0 from the copy kept before the upgrade | A new report was calculated, approved, released and recovered. The kept copy stayed unchanged. |

A checkpoint of the older edition and an outdated identity observation were refused before the gateway listened.

## Known vulnerabilities

`cargo audit` found no known vulnerability in the locked crates on 24 December 2026. It reports `chrono` 0.4.46 as no longer maintained. The sign-in library requires it. DuckDB 2.0.1 and pypdf 7.4.1 in the approved worker had no entry in the OSV database.

The worker is approved together with the Python 3.11 of its computer, here 3.11.13. Python 3.11.18 was current on that day and fixes security flaws. A Python update changes approved files, so the worker needs a new approval afterwards.

## Outside this check

The runs used invented data and disposable local identities on one Mac and one hosted Linux computer. They ended the gateway process and did not cut the power. An external identity service, a restore on another computer and production load were not tested.
