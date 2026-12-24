# Enterprise 0.24.0 receiver verification

The released source commit is `bdc68c809f907c787bf769d59bb2832f8e49b4d6`. The published release assets match the [pinned input record](release-inputs.json) byte for byte. The [package builder](../build.py) reproduces the outer source archive and corresponding source offer from that commit. Independently built candidate packages on Apple silicon and native Linux matched all three digests.

| Receiver | Qualification |
| --- | --- |
| Ubuntu 24.04.5 LTS x86-64 | Fresh target, 229 pinned crate archives, Rust 1.97.1, GCC 13.3.0 and glibc 2.39. The offline build phase denied network sockets. The loopback service verified integrity, 171 byte-exact source entries, JSON Lines, current-policy restore and both configured managed-startup refusals before opening a listener. |
| macOS 26.2 Apple silicon | Fresh target, Rust 1.97.1 and process-level network denial during build. The local native integrity and JSON Lines checks, byte-exact source offer and guarded restore passed on the same published source and offer. |

Both core runs used fictional data and tested 24 JSON Lines refusals including nine authorization controls. Current-policy restore succeeded, an old policy snapshot was refused and the revoked actor received HTTP 403. The verified Linux scope covers the native integrity gateway. Managed finance and PDF require the separately approved Apple silicon macOS worker path. Production identity, cross-version migration, high availability and multi-host capacity have separate gates.

[Native Linux run, repeated on 24 December 2026](https://github.com/yochaiak/souldex-public/actions/runs/51619533432) · [Linux receipt](linux-x86_64.json) · [Apple silicon receipt](macos-arm64.json) · [Release](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.24.0)
