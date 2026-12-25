# Install from source

Use an unpacked source archive or the repository root. [Read the example first](../examples/reconcile/README.md) with Python 3.11+ on any platform. A native installation needs a Mac and takes longer.

## 1 · Check the source

```sh
python3.11 -IBS tools/check-release.py
python3.11 -IBS tools/preview-sample.py --transcript
```

Run both commands in the directory containing `tools/` and `releases/`. Use a fresh extraction on a Unix system with Python 3.11 or newer. A Git checkout also needs Git. The source check compares file names against the manifest. Keep notes and generated files outside this tree.

These commands check the Engine copy, reviewed source list, dependency declarations, sample, migration and developer sign-off helpers. They neither build the app nor contact a registry.

## 2 · Prepare the Mac

Use a private, writable, local directory on Apple silicon. Allow at least 22 GiB free for local packaging **after** compiling. Keep the directory out of synchronized drives and shared folders.

| Required for the checked configuration | Purpose |
| --- | --- |
| macOS with Apple developer command line tools, macOS 26 SDK, Swift, Clang, codesign, sandbox-exec and OpenSSL | Native build, local checks and isolated helpers |
| Rust and Cargo 1.97.1 | Three locked workspaces |
| Node 22.19.0, npm 11.6 | Web build and chat tests. Keep the selected Node executable in place after building. |
| Homebrew Python 3.11 and 3.14 under `/opt/homebrew`, including `/opt/homebrew/bin/python3` | Data reader, preparation tools and Mac helpers |
| Google Chrome or a local Chromium executable selected with `CHROMIUM_BIN` | Offline renderer check for literal document references and journal reopening |
| uv 0.11.26 | Installs pinned Python packages under `.private/` |
| Ollama 0.30.10, made for macOS 26 and newer | Runs the chat models. The guided setup brings it along. A build by hand needs [exactly this version](LOCAL-MODELS.md#a-build-without-the-setup-kit) |

Use `node --version`, `npm --version`, `rustc --version`, `uv --version` and `xcrun --sdk macosx --show-sdk-version` to compare your setup. This is one tested development environment. Other host combinations and distribution to another Mac need their own qualification.

## Check the working directory

Use a fresh, owner-controlled local checkout with protected parent directories. Start with an empty location. Never reuse an existing runtime folder from a different source or a signed application. The optional setup tools check the checkout, pin lists, runtime directories and unpacked files before loading Python packages. They require owner-only runtime directories and use separate copies of dependency files. A linked, shared or unexpected path can stop preparation. Keep the original folder intact and retry in a clean location. A directory check cannot authenticate the source or a registry.

For a local check with simulated installers and temporary files, run this command on the Mac.

~~~sh
python3.11 -IBS qa/workbench/test_prepare_runtime_guards.py
~~~

## 3 · Populate a fresh cache

These commands **download dependencies** unless already cached. Use an approved network or provision the dependency caches from a trusted machine of the same architecture. Inspect [third-party terms](../THIRD_PARTY_NOTICES.md) and the [inventory](../releases/dependencies.csv) first. Skip this section when your local caches are already populated.

```sh
cargo fetch --locked --target aarch64-apple-darwin
cargo fetch --locked --target aarch64-apple-darwin --manifest-path crates/workbench/Cargo.toml
cargo fetch --locked --target aarch64-apple-darwin --manifest-path apps/desktop/src-tauri/Cargo.toml
(cd apps/desktop && npm ci --ignore-scripts --no-audit --no-fund)
tools/prepare-data
tools/prepare-office
```

The Python environments are local to this tree. The data interpreter resolves through the Homebrew `python@3.11` installation. Missing, untrusted or unsupported interpreters must be repaired at the toolchain level. Keep the native sandbox in place.

## 4 · Exercise the product offline

For a smaller check after preparing the Desktop npm packages and browser, run the following from the source root. Use Chrome or export `CHROMIUM_BIN` with the absolute path of your local Chromium executable.

```sh
(cd apps/desktop && npm run check && node --test --test-concurrency=1 tests/document-fields.test.mjs tests/factual-reliability.test.mjs)
```

These renderer checks use synthetic input and a substitute journal. They cover [document calculations](WORD.md) and reopening a saved answer. Native import and file permissions require separate checks. For the full build, prepare all the tools and caches above, then run this command from the source root.

```sh
python3.11 -IBS tools/check-release.py --build
```

The command replaces `apps/desktop/node_modules` using the offline cache, checks TypeScript, builds all three Rust workspaces, runs selected library and chat suites and checks native permissions. It also runs the [two-table walkthrough](../examples/reconcile/README.md) against fresh selections, then compares the result with every line of the saved transcript. The app tests use a temporary home. No web provider, model download or API key is needed.

Start the local development shell in a fresh conversation namespace.

```sh
export SOULDEX_LOCAL_ONLY=1
export SOULDEX_STUDIO_NAMESPACE="$(openssl rand -hex 16)"
printf 'Session ID  %s\n' "$SOULDEX_STUDIO_NAMESPACE"
apps/desktop/src-tauri/target/debug/souldex-desktop
```

The development build keeps separate Studio and Workbench journals in the checkout’s `.private` directory. Keep this checkout and the session ID to reopen both stores. Packaged builds look under their selected home. [See privacy and storage](PRIVACY.md).

## 5 · Local build limits

Use the development shell for this source edition. Packaging requires a separate Mac recipe with offline dependency caches, verified Node modules and a host Node executable. A local ad hoc seal has no publisher identity. Keep local builds private. The native build, startup, journal transition and optional features have separate [distribution checks](RELEASE.md).

## Optional Hebrew image OCR

When a picture’s Hebrew text recognition is unverified, paste the text into chat or attach a document with selectable text. The source reader still shows the image and any available observations.

The default build uses macOS Vision. To test bilingual image recognition with
the optional Hebrew model, use a fresh local build copy after the source checks
above pass. Obtain `heb.traineddata` from the exact upstream revision in the
[resource notice](../apps/desktop/src-tauri/resources/ocr/NOTICE). Keep the
adjacent Apache 2.0 license. This file and the Tesseract library are separate
inputs.

The Apple silicon build detects a Tesseract 5 C header at
`/opt/homebrew/include/tesseract/capi.h`. It loads
`/opt/homebrew/opt/tesseract/lib/libtesseract.5.dylib` at runtime if present.
Prepare both from the same compatible Homebrew installation before building.
With the verified dependencies available offline, set `souldex_ocr_input` to
the local model file and run from the fresh source copy.

```sh
set -eu
souldex_ocr_path=apps/desktop/src-tauri/resources/ocr/heb.traineddata
test ! -e "$souldex_ocr_path"
test ! -L "$souldex_ocr_path"
printf '%s  %s\n' \
  '11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db' \
  "$souldex_ocr_input" | shasum -a 256 -c -
cp "$souldex_ocr_input" "$souldex_ocr_path"
cargo test --locked --offline --manifest-path apps/desktop/src-tauri/Cargo.toml \
  --features hebrew-ocr \
  studio::vision::tests::local_image_reader_extracts_bilingual_text_and_returns_only_a_preview \
  -- --exact
```

The feature embeds the verified language file in the locally built executable.
Keep this optional build copy separate from the reviewed source archive.
Include the OCR license in the separate review of any compiled distribution.
The standard invoice example needs neither Hebrew OCR nor a chat model.

## Common failures

| Symptom | Check |
| --- | --- |
| Missing package in offline mode | Populate the matching Cargo, npm or uv cache. Keep lockfiles unchanged. |
| Local capability unavailable | Check the named interpreter and executable locations. Restart after restoring a dependency. |
| Permission or unsafe directory error | Use a private home owned by the current account. Inspect existing profile paths for links or shared permissions. |
| Unsupported historical journal | Keep the original intact. Read the [transcript import limits](UPGRADE.md) before any transfer. This development build cannot open the importer’s destination. |
| OCR or model unavailable | Both are optional. See [Hebrew image OCR](#optional-hebrew-image-ocr) and [local model setup](LOCAL-MODELS.md). |
