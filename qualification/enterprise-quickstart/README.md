# SOULDEX Enterprise 0.23.0 pilot quickstart

[עברית](README.he.md)

**Note of 24 December 2026.** This guide is for Enterprise 0.23.0. The current release is [0.27.0](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.27.0), with its own [verification record](../enterprise-release/0.27.0/README.md).

Start with the integrity pilot to check source delivery, access and audit recovery without a model or managed worker. Then, if you have an independently approved worker, run a synthetic budget calculation and verify report recovery. The published source was independently evaluated on Apple silicon with macOS 26.2 and disposable loopback identities. Managed workers in this edition require macOS on Apple silicon. Production identity, multi-host operation and cross-version migration have separate qualification requirements.

## Verify and build the published source

Use Apple silicon macOS with Rust and Cargo 1.97.1, a native linker, OpenSSL, Python 3 and Python 3.11. Download all three assets into a new directory. The source ZIP is the build kit. The smaller gateway source ZIP is the expected byte-for-byte response at `GET /source`. Use the checksums from the official release and verify both archives before extraction. [Source ZIP](https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/SOULDEX-Enterprise-0.23.0-source.zip) · [Expected gateway source ZIP](https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/SOULDEX-Enterprise-0.23.0-gateway-source.zip) · [SHA-256 checksums](https://github.com/yochaiak/souldex-public/releases/download/enterprise-v0.23.0/SOULDEX-Enterprise-0.23.0-SHA256SUMS.txt)

```sh
shasum -a 256 -c SOULDEX-Enterprise-0.23.0-SHA256SUMS.txt &&
unzip -q SOULDEX-Enterprise-0.23.0-source.zip &&
cd souldex-enterprise &&
python3.11 -IBS verify-kit.py
```

The kit check should match 192 listed files. If the locked dependencies are absent, stage them on an approved connected machine with `cargo fetch --locked` from this exact source directory. The clean receiver checked 229 crate archives against the lockfile. Use the prepared cache on the evaluation machine and run the following from the extracted source root. [Exact build inputs and corresponding source](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/BUILD.md)

```sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --offline --locked -j 1 -p souldex-enterprise
python3.11 -IBS crates/enterprise/tests/source_offer.py target/debug/souldex-enterprise \
  --expected-archive ../SOULDEX-Enterprise-0.23.0-gateway-source.zip
```

The source check should find 171 files and match the downloaded offer exactly.

## Run the model-free integrity pilot

The pilot creates temporary identities and data and stops its loopback service on completion. Use new output names on a repeat run. Keep the generated JSON and HTML local. [Source integrity exercise](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/evaluation/enterprise/README.md#first-success)

```sh
python3.11 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise \
  --report integrity.json --html integrity.html
```

Open `integrity.html` locally. The expected mode is `source integrity only`. The planner verifies the source (200), the auditor can read the audit (200) but cannot verify the source (403), and anonymous audit access is refused (401). The pilot compares the source and audit chains on a stopped copy. A separate receiver check refused stale policy before opening a listener, allowed restart under current policy and denied a revoked identity after restart. [Guarded restore and current authorization](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/crates/enterprise/RESTORE-RECONNECT.md)

## Optional managed finance on Apple silicon

Use a separately reviewed standalone runtime and the exact `runtime-manifest.json` SHA-256 supplied independently by your administrator. The source kit ships the worker source and dependency declarations. The operator supplies the approved capsule, compatible Homebrew CPython 3.11, matching DuckDB 2.0.1 and the approved host inventory. Reserve at least 20 GiB of free space on the internal disk, plus room for the build and backup. Use only synthetic data. [Standalone worker requirements](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime)

Set `standalone_runtime` to the approved absolute path and `trusted_manifest_sha256` to the separately issued value. Run the pilot only if the gateway's worker preflight succeeds.

```sh
binary=target/debug/souldex-enterprise
"$binary" verify-standalone-runtime "$standalone_runtime" "$trusted_manifest_sha256" &&
python3.11 -IBS evaluation/enterprise/pilot.py --binary "$binary" \
  --standalone-runtime "$standalone_runtime" --standalone-digest "$trusted_manifest_sha256" \
  --report finance.json --html finance.html
```

The expected totals are ILS 16,000.00 for 2024 and ILS 18,000.00 for 2025, a difference of ILS 2,000.00. The planner's self-approval must fail and a separate reviewer must approve. A repeated request with the same idempotency key returns the same receipt. Keep the evidence from `finance.json` and `finance.html` privately. [Synthetic inputs, approval and expected results](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/evaluation/enterprise/README.md#run-the-approved-calculation)

## Recover the exact report

After an interrupted release response, sign in as the original requester, select the original authorized source and open **Financial reports**. Enter the approval ID, select **Check financial approval status**, then **Recover released financial files** if the release already committed. The verified English and Hebrew browser flow returned the same CSV, JSON and consumption receipt. Revoking the export grant withheld the download controls and access to the files. A separate synthetic workflow confirmed exact recovery across a service restart. After restoring the source to a new physical copy, recheck current authorization and calculate again for a fresh receipt. [Exact report recovery](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/docs/REPORT-REOPEN.md) · [Reproduce restart and revocation](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/crates/enterprise/DEPLOYMENT.md#reproduce-the-synthetic-ministry-workflow)

[Published release](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.23.0) · [Operator guide](https://github.com/yochaiak/souldex-public/blob/enterprise-v0.23.0/enterprise/evaluation/enterprise/OPERATIONS.md) · [Public integrity qualification](https://github.com/yochaiak/souldex-public/tree/main/qualification/enterprise-source)
