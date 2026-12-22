# Exact inputs and deployment boundary

The Rust gateway includes the administrator, API and browser workspace. It embeds a fixed source ZIP built by [tools/source_offer.py](tools/source_offer.py) from [172 reviewed paths](releases/enterprise-files.txt). The local pilot checks the unauthenticated source endpoint against that list and those exact bytes. The outer package adds onboarding material, tests and the evaluation driver. The core source offer does not distribute private state or the separately supplied Desktop runtime.

## Rebuild offline

Use a new folder, a prepared Rust toolchain and the matching offline Cargo cache. Build only the gateway package. On the documented Linux x86-64 receiver or Apple silicon macOS, the following commands use the prepared local source and locked dependencies. The host must supply a native C compiler and linker for SQLite and ring, Python 3.11 or newer, and OpenSSL for the pilot. The Linux receiver verification records the exact platform and toolchain.

~~~sh
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=1
export CARGO_PROFILE_DEV_STRIP=symbols
export RUSTFLAGS="--remap-path-prefix=$HOME=/build"
cargo build --offline --locked -j 1 -p souldex-enterprise
python3 -IBS crates/enterprise/tests/source_offer.py target/debug/souldex-enterprise
python3 -IBS crates/enterprise/tests/audit_http.py target/debug/souldex-enterprise
python3 -IBS evaluation/enterprise/pilot.py --binary target/debug/souldex-enterprise
~~~

An earlier private arm64 evaluator used a development profile and the Rust linker’s local executable handling, without an owner signing identity. Its binary can vary between toolchains and paths. Confirm source contents and behavior independently. Use source compilation if the operating system does not accept a prebuilt binary. Never disable host protections. For managed finance add `--app "$APP"` to the final command. The Python driver reads the shipped synthetic CSV and makes a disposable local test namespace.

## What travels with each package

The source edition carries original content, project notices and dependency declarations. Bring reviewed registry crates, a linker and host tools separately. The earlier, separate private arm64 evaluation added the executable and collected third-party notice files under `notices/`. Its dependency graph records target and build dependencies conservatively. Local registry archives were checked against Cargo.lock. Declaration checks and collected texts alone cannot establish distribution clearance. Production requires a review of the exact binaries, license choices, corresponding sources, release authorization, signing and deployment environment. No third-party model weights or Desktop bundle are included.

The manifest verifier checks the files listed by this kit. It does not authenticate an archive supplied with its own checklist. Obtain a separately trusted digest. Modification to any of the 172 inputs requires a new build and a matching source ZIP. Keep the complete source package and license notices alongside the executable.

Compile this revision from source. Earlier executables cannot demonstrate the new diagnostic or serve this source revision. The optional [managed runtime tests](crates/enterprise/DEPLOYMENT.md) use Python 3.14 for the test driver.

## Independent runtime input

The [standalone procedure](crates/enterprise/DEPLOYMENT.md#repeat-the-comparison-locally) describes the two additional command modes, source check and local comparison. Use the same gateway build for the source offer and both trust modes. Treat an earlier executable and its archive as a separate pair. Check the served offer byte for byte before any deployment. The first-party worker sources live under apps/desktop/scripts. The source offer includes neither host executables nor wheel payloads. Runtime distribution requires a separate review.
