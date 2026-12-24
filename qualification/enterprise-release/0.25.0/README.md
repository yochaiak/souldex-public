# Enterprise 0.25.0 receiver verification

The exact public candidate source commit is `7137b6326ad764a962a108373b86370c1eec71bf`. The two packaged archives and checksum file match the [pinned inputs](release-inputs.json). Local and hosted copies matched byte for byte. The [package builder](../build.py) reproduces the source assets from the commit.

| Scope | Verification |
| --- | --- |
| Native integrity and JSON Lines | Fresh locked offline builds with 229 registry crates passed on Ubuntu 24.04.5 LTS x86-64 and Apple silicon macOS 26.2. Each served the exact 171-file corresponding source and passed integrity, 24 JSON Lines refusal controls and guarded same-edition restart. Both configured managed modes on Linux refused before a listener opened. |
| Read-only connector pilot | Four native Apple silicon fixtures passed for two-tenant directory isolation, full HTTPS SCIM observation, exact source ACL replay and scheduled connector expiry, revocation and restart. The HTTPS fixture services used synthetic inputs and OS-confined loopback. |
| 0.24.0 to 0.25.0 upgrade | Three clean guarded stopped-copy exercises on Apple silicon produced identical receipts. A separately reviewed 0.25.0 checkpoint preserved the current identity and both tenant policy histories. One receipt from the unchanged tenant reopened; two receipts affected by a policy revision were withheld. A fresh authorized receipt persisted across guarded restart. Guarded rollback used a copy of the preserved 0.24.0 store and its matching approvals. Original and refused store inventories stayed unchanged. |

A successful guarded start advances the persisted identity observation generation, including when the static keyset is unchanged. An additional guarded restart requires an independently reviewed checkpoint captured from the current stopped authorization state. Keep guarded rollback on the preserved 0.24.0 store with its current approved policy.

The upgrade evidence is scoped to the model-free native integrity gateway with static identity on Apple silicon. Linux verification covers the native gateway and same-edition guarded restore. The connector pilot uses two synthetic local HTTPS providers.

[Native Linux run, repeated on 24 December 2026](https://github.com/yochaiak/souldex-public/actions/runs/51619564378) · [Linux receipt](linux-x86_64.json) · [Mac receipt](macos-arm64.json) · [Connector receipt](connectors-macos.json) · [Upgrade receipt](upgrade-024-to-025.json) · [Reproduce the upgrade](UPGRADE-REPLAY.md)
