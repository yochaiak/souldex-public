# Enterprise 0.27.0 verification

The release source is `c496c743786bb08de4b239d8c4b1e45880459eae`. The verified distribution includes 193 declared source files in the 200-member package, a 172-member gateway source offer, and SHA-256 checksums. The clean builds used 229 verified locked crates. Source offer members matched the outer package exactly. [Release downloads](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.27.0) · [Linux workflow](https://github.com/yochaiak/souldex-public/actions/runs/51081680968)

| Receiver | Verified workflow |
| --- | --- |
| Apple silicon macOS 26.2 | Locked offline source build, integrity, JSON Lines, current-policy restore, approved standalone finance, two-role browser review and delivery, stopped-copy upgrade and rollback |
| Ubuntu 24.04 x86-64 | Unprivileged locked offline source build, integrity, JSON Lines and current-policy restore. Managed app and standalone startup both refused before listening. |

The [personnel walkthrough](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.27.0/enterprise/evaluation/enterprise/README.md#reconcile-personnel-and-payments) runs the archived fixture with an independently approved worker and verifies exact source pins. May's difference was 0.00 ILS and June's difference was −39.44 ILS. The independent review recalculated both results from the input rows using scaled integers. The approved aggregate CSV and JSON matched the reviewer preview, release response and live and restarted recovery byte for byte, with one consumption. The payments-only principal was denied before work admission. A duplicate transfer key was refused without a new receipt. Personnel revocation denied both recovery and report status while leaving payment grants intact.

| Recovery path | Result |
| --- | --- |
| Upgrade on the same physical sources, followed by guarded restart | Recovered exactly the original 0.26.0 reviewer-approved files after an interrupted release and retained one original consumption. |
| Guarded physical cold restore on 0.27.0 | Preserved history and returned HTTP 409 `source_unverified` for the earlier receipt. Fresh authorized analysis produced the expected figures on the copied sources. |
| Rollback from a preserved 0.26.0 copy | Preserved the original backup. The copied sources rejected the earlier receipt with HTTP 409. Fresh authorized analysis, independent approval, export and exact recovery passed. |

Four standalone checkpoint reviews independently matched the exact binary, identity, stopped authority, complete tenant roster and policy history before guarded startup. An earlier edition, mismatched policy or stale identity observation was refused before readiness. The [operating procedure](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.27.0/enterprise/crates/enterprise/RESTORE-RECONNECT.md#prepare-a-stopped-0260-finance-copy) explains the separation of original and restored storage and the current authorization check.

The managed receivers used synthetic sources and disposable local identities on a trusted Apple silicon host. Personnel labels and source rows stayed private. The operating measurement was a local test observation. In the upgrade receiver the highest sampled worker RSS was 83,558,400 bytes and allocated scratch at the end of the bounded run was 255,512,576 bytes. The guard retained a 20 GiB storage reserve. External identity, cross-host restore and production throughput remain outside the verified scope.
