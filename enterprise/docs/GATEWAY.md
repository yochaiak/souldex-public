# SOULDEX Enterprise · source edition

This is the operator-managed gateway 0.23.0. Its authorization, tenant identity, audit and durable storage stay separate from Desktop. It can run independently of Desktop for service operations. Some data endpoints additionally require an approved matching data runtime.

Build from the archive root with Rust, Python 3.9 or later and the locked Cargo cache.

```sh
cargo build --offline --locked -p souldex-enterprise
cargo test --offline --locked -p souldex-enterprise --lib
python3 -IBS crates/enterprise/tests/source_offer.py
python3 -IBS crates/enterprise/tests/gateway_http.py
python3 -IBS crates/enterprise/tests/audit_http.py
```

The local fixtures generate disposable identities and synthetic files. They require OpenSSL and a loopback listener. They make no connection to an external identity provider. Keep production keys, journals and datasets outside any source tree.

The build embeds only [reviewed paths](../releases/enterprise-files.txt) in a fixed ZIP. A public GET to `/source` on the loopback service returns those bytes without an account. The workspace footer links to this endpoint. Preserve direct access through any managed boundary. Include all changes and build instructions in the manifest, deploy the matching source with the program and check the served bytes from a clean client. Any edition with additional dependencies needs its own delivery review. The endpoint supplies the project source. Registry dependencies use the separate Cargo lock and normal source retrieval.

Consult the [operator manual](ENTERPRISE-PILOT.md) for configuration, protocol, policy, backups and recovery. Keep all source grants explicit. Before upgrades, quiesce requests, record the executable and runtime pair, settle pending work with its original runtime and retain a safe backup. Restore into a separate location. Recheck authorization, old receipts and revocations before reopening access. An independently operated pilot remains unqualified. Do not present this source edition as a supported service.

For managed analysis, check the [signed runtime and recovery requirements](../crates/enterprise/DEPLOYMENT.md) before enabling a data worker.

For the new explicit runtime mode, read [standalone managed runtime](../crates/enterprise/DEPLOYMENT.md#standalone-managed-runtime). The project supplies first-party scripts and the source builder. An operator must supply the approved runtime, host and independently trusted digest. The optional workspace support address is read-only. The source download remains available without a contribution.
