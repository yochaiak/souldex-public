# Disposable ARM64 guest

This private development worker accepts an in-memory TypeScript project and runs a single fixed Node entry in a fresh Apple Virtualization VM. It never mounts the repository. Its only data channel is a bounded console protocol.

## Build and qualify

Run these commands from this directory on the reference Mac. The initial build obtains only the eight public components in `assets.json`. Every dependency is checked against its pinned digest. Subsequent builds can use the local cache while disconnected.

```sh
./build
./identity
python3 -I -B test.py -v
```

Use `OFFLINE=1 ./build` to require cached archives. The build uses the Apple Command Line Tools, Python 3.11+ at the Homebrew arm64 location and Go 1.25. The Swift helper is signed locally with the virtualization entitlement. This is a development signature. Review source and package rights separately before any distribution.

The hidden `.local/` directory holds fetched archives, Linux kernel, initramfs, binaries and the canonical SHA-256 manifest. Keep it private. The runtime verifies the manifest, runtime files and source digests before each invocation. Set the trusted `SDX_GUEST_DIGEST` in the launcher from a previously frozen identity. Never derive a fresh pin from the working tree during an evaluation. A changed toolchain, ad hoc signature, dependency or source can change the identity. Requalify before freezing a new evaluation.

## Interface

```sh
printf '%s\n' '{"entry":"check.ts","files":{"check.ts":"console.log(JSON.stringify({n:2+3}))"},"cpu_ms":10000,"wall_ms":30000}' | ./run
```

- Input is one JSON document on stdin, at most 2 MiB. Close stdin after writing. Up to 64 files are allowed. Each is a relative ASCII path ending in `.ts`, `.mts`, `.mjs`, `.js` or `.json`. The worker controls the ESM package manifest and prohibits supplied package and compiler settings. It receives no runtime paths or arbitrary commands.
- The supervisor launches Linux ARM64 Node 22.19.0 with tsx 4.23.16 and native esbuild 0.28.2. Node receives no forwarded host credentials or host paths. Content arrives over the console and is materialized only in VM memory. No child receives the VM console handles.
- One successful task yields exactly one JSON line on stdout, up to 128 KiB. Output is untrusted. Anything other than exit status zero, expected JSON structure, and valid accounting must fail closed. Exit status is nonzero on startup, execution, integrity or budget failure. The parent should enforce its own deadline beginning before it starts the worker and kill the helper on cancellation.
- The helper emits metadata on stderr as JSON. `guest_cpu_us` charges the larger of whole-guest busy time from Linux counters or startup CPU plus cgroup workload time. The former has 10 ms precision. `guest_peak_kib` is the job cgroup memory high-water mark. This excludes the guest image, kernel and Swift process. `wall_us` is measured by the Swift helper. Separately account for launcher time, CPU, shared setup and teardown from the broker. Negative or unavailable counters mean incomplete instrumentation. Count no result as verified if required counters are missing.
- CPU defaults to 10 s per call with a maximum of 30 s. Wall defaults to 30 s with a maximum of 60 s. The broker must reduce limits to remaining phase and task budgets. CPU checks occur approximately every 10 ms. Account for any actual overshoot and reject that attempt.

## Isolation and grading

The host configures two virtual CPUs, 2 GiB RAM, a read-only boot payload, entropy and one console. There is no network adapter, disk, shared filesystem or vsock. The VM drops job privileges to UID/GID 65534 with no new privileges. Guest files are read only to the job, with 256 MiB of disposable scratch under `/tmp`. The job cgroup limits descendants, memory and CPU. An untrusted program can still perform operations inside that guest. The boundary is the VM.

**Candidate-visible data.** Every file in the packet is readable by the program, including `check.ts`, as are ordinary runtime modules. The host wrapper is absent. PID 1 is not readable by the job. The candidate can affect the JavaScript context and spoof an apparent check result. Supply only invocations and individual input data. Keep expected outputs, reference implementations, scoring logic, hidden labels and other cases outside. The independent host grader must compare actual outputs and validate count, type, digest and exit status. A line of JSON alone cannot establish a pass. Do not persist sensitive task parameters in filenames or command arguments.

**Build trust.** The Linux 6.12.122 Alpine virt kernel is extracted from the pinned arm64 APK. Libraries come from pinned Debian bookworm packages. Node and npm archives come from their upstream release endpoints. There are no guest downloads, project scripts during setup or host mounts. Digest checks pin the locally reviewed inputs. There is no external attestation, immutable release signing or defense against an administrator replacing the host toolchain.

## Recorded development validation

The current offline build is `bd20c30febf01f244e7de504f86c5696305e954d51ff15026be58b800203914c`. The host now prefixes each compact JSON body with eight ASCII hexadecimal digits. Linux hvc0 can intercept a binary 0x0f byte before raw terminal handling. The former framing failed on synthetic 69,395-byte and 69,647-byte bodies containing that byte in different header positions. Both passed `Guest.test_11_console_header` with the new framing in 3.799 seconds total. Qualification of this identity is separate from the earlier run below.

On 16 December 2026 the locally built worker identity was `696a3169361b05f2f9a0a4a62584b28d194c2c8d1242a6f4bfdd2704ae8efa7a`. The eleven conformance tests completed in 17.450 seconds. These tests use synthetic files only.

The TypeScript import and isolation probe reported 1,931,713 µs VM wall time, 1,670,000 µs guest CPU and 46,212 KiB peak job memory. Tests also checked identity rejection, read-only inputs, absence of host mounts and external interfaces, fresh scratch, forbidden paths, CPU limit, excess output, extra output lines, nonzero exit, large request and Unicode response, wall limit and candidate visibility. These checks do not establish the quality of any model or benchmark result.
