# Architecture and interfaces

Desktop runs locally. The renderer presents the conversation, the native broker enforces file permissions and a paired Workbench performs local tasks.

```mermaid
flowchart LR
  subgraph Desktop["Desktop · 0.75.0"]
    U["Chat · English / Hebrew"] --> T["Tauri broker"]
    T --> R["Versioned file grants"]
    U --> F["Current Word records"]
    F --> A["Exact decimal operations"]
    R --> D["Local data reader"]
    T --> J["Studio journal"]
    T --> X["Pinned SOUL Engine 0.1.0"]
    T --> W["Paired Workbench via IPC"]
  end
```

## Trace a local answer

1. The [chat client](../apps/desktop/src/chat) interprets the authored request. An instruction, a label and a selected source each have separate roles.
2. The [native broker](../apps/desktop/src-tauri/src/studio.rs) checks the calling window and operation. The [data subsystem](../apps/desktop/src-tauri/src/studio/data.rs) enforces file grants, versions and revocation. User selection supplies authority. Model text and saved responses cannot authorize a file.
3. The [data scripts](../apps/desktop/scripts) examine the authorized input. [Pinned script digests](https://github.com/yochaiak/souldex-public/blob/main/desktop/releases/data-runtime.json) let reviewers compare the reader with the expected source. The [example](../examples/reconcile/README.md) documents the exact row format used in the receipt.
4. A changed or unsupported source can produce a refusal. Display it intact. A prior successful answer is historical evidence and cannot substitute for rechecking new bytes.

For an eligible [Word request](WORD.md), the [field router](../apps/desktop/src/chat/documentFields.ts) checks the current scope and binds quoted labels to source records. The [calculator](../apps/desktop/src/chat/documentArithmetic.ts) handles a bounded English or Hebrew grammar with explicit units and exact decimals. The lexical lookup remains independently usable. Both paths are conventional application logic.

The [identity verifier](../apps/desktop/src/chat/identityLearning.ts) uses the conventional current-query proof in automatic mode. Experimental history ranking did not improve the matched comparison. The presence of the numerical dependency does not imply every task uses it. In particular, the invoice example exercises exact data checks.

## Developer interfaces

| Boundary | Contract | Stability |
| --- | --- | --- |
| [SOUL Engine](../vendor/soul-runtime/src/lib.rs) | Rust crate `soul-runtime`. See [pin](../releases/engine.lock) and [native bridge](../apps/desktop/src-tauri/src/soul.rs). | Exact source version |
| Tauri | [Registered commands](../apps/desktop/src-tauri/src/main.rs) communicate with a bundled webview. Only the native side owns file grants. | Internal to a paired build |
| Workbench | `souldex-workbench ipc` reads structured requests. Its summary must match the shell version. | Internal to a paired build |

In a fresh disposable checkout, inspect the Workbench summary after a native build. This initializes an empty Workbench store under the checkout’s `.private` directory. Use a new namespace even for this empty query. No project is created.

```sh
scratch="$(mktemp -d)"
printf '%s\n' '{"op":"list","view":{"focus":""}}' |
  HOME="$scratch" SOULDEX_STUDIO_NAMESPACE="$(openssl rand -hex 16)" crates/workbench/target/debug/souldex-workbench ipc
```

Expect `ok` true, `workspace` equal to `local` and `runtime.host.version` matching [the release pair](https://github.com/yochaiak/souldex-public/blob/main/desktop/releases/compatibility.json). A summary omits detailed patches and check payloads. The [Workbench walkthrough](WORKBENCH.md) explains their separate review.

## Updating the numerical dependency

The build consumes a local source copy. To check an independently obtained Engine tree without changing this copy, run `python3 -B tools/prepare-engine.py --from-engine /absolute/path/to/soul-engine`. If the local copy is missing, the command materializes it only after validating every pinned file. New Engine versions require review of the source delta, license, receipt parity and tests before updating the pin and manifests. Keep study data, developer profiles and research scripts out of the product.
