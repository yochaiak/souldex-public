# Verify the Enterprise 0.23.0 source gateway

**Note of 24 December 2026.** This page records 0.23.0. Later releases have their own [verification records](../enterprise-release/). The current one is [0.27.0](../enterprise-release/0.27.0/README.md).

The Apple silicon receiver workflow downloads the original published source ZIP, corresponding source offer and checksum file. It verifies all three against fixed SHA-256 values before extracting the source. It checks the 192-file kit inventory and the 171-file corresponding-source inventory and derives the registry archive inventory from the exact received lockfile. Cargo fetch is separate from the build. The build uses a new target and Cargo cache with both Cargo offline mode and macOS process-level network denial. The job explicitly tests that denial.

Under the loopback profile, the rebuilt gateway serves the exact corresponding source archive and runs the published eight-row integrity exercise with new synthetic identities. The published two-source JSONL exercise checks exact coverage and four documented field paths, including distinct literal and nested keys. It exercises authorized comparison, withheld access and restart and revocation with no managed worker. The receipt retains only counts and pass assertions from the synthetic JSONL run. A separate synthetic test uses the release's native administrator and restore scripts to check a normal grant followed by revocation, refusal to reconnect an earlier stopped copy, and a positive guarded restart. A retained actor can verify the original source after restart. A revoked actor cannot. The older stopped copy and the authoritative input are checked for changes.

The artifact is one sanitized JSON receipt. The workflow uploads no source kit, executable, identity configuration, raw service state or managed worker. The synthetic checkpoint is approved by the independent fixture assertions in the test. Real operations require the separate approval channel in the release guide. This workflow covers the fresh hosted Apple silicon source integrity path, without a managed worker or a claim about host-wide network isolation.

- [Published source and corresponding offer](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.23.0)
- [Build and verify offline](https://github.com/yochaiak/souldex-public/blob/aa9348e02d709f5d77787790586f88ea5f3a4749/enterprise/BUILD.md)
- [Eight-row source integrity exercise](https://github.com/yochaiak/souldex-public/blob/aa9348e02d709f5d77787790586f88ea5f3a4749/enterprise/evaluation/enterprise/README.md#first-success)
- [Guarded restore and current authorization](https://github.com/yochaiak/souldex-public/blob/aa9348e02d709f5d77787790586f88ea5f3a4749/enterprise/crates/enterprise/RESTORE-RECONNECT.md)
