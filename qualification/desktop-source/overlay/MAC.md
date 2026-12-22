# Install and maintain Desktop on a Mac

The [quick example](README.md) requires Homebrew Python 3.11. Full native setup is for Apple silicon, an interactive macOS session and an APFS home directory. Allow at least 24 GiB free at the start, plus space for your data, dependency caches and backups. Staging retains a 20 GiB reserve. The reference environment is macOS 26.2. The guided setup uses the reviewed 863-file source archive and retains the existing recovery protections. Use synthetic data for the first check.

## Prepare once

Install Apple's developer tools with the macOS 26 SDK or newer. Use Homebrew's
Apple silicon installation at `/opt/homebrew` for Python 3.11 and 3.14.
The reference versions are Rust/Cargo 1.97.1, Node 22.19.0 with npm 11.6,
and uv 0.11.26. Use a local Chrome or Chromium for optional browser checks.
The included runtime uses Homebrew's Python paths. Keep compatible
versions available after installing. The readiness command reports missing
tools and space together.

```sh
./SOULDEX.command ready
./SOULDEX.command setup
./SOULDEX.command open
```

The common free toolchain components can be installed through your existing
Homebrew setup with `brew install python@3.11 python@3.14 uv rustup`. Set up
Rust/Cargo 1.97.1 with your Rust toolchain manager and put the selected
Node and npm on PATH. The launcher also discovers standard Homebrew and
Rust paths, and the documented Node version under the default nvm directory.
The verified dependency pins are in the included source archives.

Setup prepares the Rust, npm and uv caches from the locked and pinned source
dependencies. npm dependency scripts are disabled during preparation.
Assembly runs in the existing offline mode, with the existing staging reserve,
integrity checks, model-discovery protection and probe-before-activation.
The local app does not need a SOULDEX account, Apple signing credential
or language model to run the invoice example.

For a Mac with prepared caches and no network access, run
`./SOULDEX.command install` instead of `setup`.

## First local session

Start with **open** from the launcher. Launching an embedded app directly would skip the dedicated home and the installation lock. Keep real documents out of an evaluation. The local-only environment disables provider downloads. Select **Local models** to review pack sizes, memory and license details. A compatible local model and runtime must be installed separately for model-backed chat. If you have a matching licensed pack, review **Import**, select the pack locally and then use **Test & use**. Stop with **Cancel test** if needed. The checked CSV example needs no model. No pack is bundled, downloaded or selected by setup.

The launcher creates `~/SOULDEX Local/`. Each release has a private copy of the app and a separate profile with a `.souldex` folder. The current selection is in `installation.json`. The app runs as your macOS user and can discover that account’s Ollama model catalog. A different journal directory provides data separation only. Use a separate account for an independent security boundary. Journals, exports and snapshots can contain readable private text. Protect your account, disk and backups. Avoid shared or synced storage.

## Update, restore or leave

Quit the app first. Keep an independent backup of the closed folder. The commands below are individual actions. Run each only when required.

| Action from this kit | Effect |
| --- | --- |
| `./SOULDEX.command status` | Shows installed version and previous-selection availability. |
| `./SOULDEX.command verify` | Checks the installed file inventory and local seal, starts a disposable profile and checks that no background jobs were scheduled. |
| `./SOULDEX.command backup` | Copies the closed profile's entire `.souldex` into a local snapshot. Keep the returned 32-character ID. Start the app once first. |
| `./SOULDEX.command restore ID` | Verifies a matching-version backup and switches to a fresh copy. The prior profile remains available. |
| `./SOULDEX.command import "$HOME/Copy/conversations.sqlite"` | Reads a closed, owned legacy database, copies allowed conversation text into a new namespace and leaves its source alone. Files, access grants and capabilities do not transfer. Reconnect selected sources explicitly. |
| `./SOULDEX.command install` from a newer reviewed kit | Validates a separate app and copies the previous managed journal before switching. Keep the earlier profile until you check your data. |
| `./SOULDEX.command rollback` | Verifies the existing conversation journal in the previous profile before switching its executable, profile and namespace together. An ordinary profile can still be empty. Later edits remain in their own profile. Only one previous selection is tracked. |
| `./SOULDEX.command uninstall` | Removes verified app copies only. Retains profiles and snapshots. Keep this source kit for a matching reinstall and restore. |

Stop on a hash mismatch, linked content, an unexpected owner or an open SQLite journal. Never delete WAL, SHM or journal files to force a copy. Close all sessions and use the original app's supported checkpoint procedure. A snapshot covers the local journal tree only. Back up selected documents, external indexes and exports separately. After recovery, reopen a sample and confirm that permissions, messages and exported values match your expectation. Keep the old app and profile paired. Remove retained data manually only after checking the independent backup.

### Imported conversations

An explicit import needs its original private Studio folder and its own closed conversations.sqlite database. The installer checks names, ownership, links, permissions, basic database structure and integrity before selecting that profile. An empty conversation list is allowed. An empty database file is refused. Status reports the saved selection only.

If an import is missing, preserve the entire local folder. Keep the original database and its sidecar files together. Do not create an empty database or rename another profile to satisfy the check. Restore a separately verified snapshot with the matching version or roll back to a verified previous selection. This recovery route requires an intact release and profile directory. Never edit installation.json or delete journal files to bypass a refusal. These checks do not authenticate a journal against deliberate substitution.

### If setup stops

- **Unexpected helper inventory.** Leave the release directory intact. Compare the complete kit with the separately supplied ZIP digest. The installer now refuses to delete an altered, linked or unrecognized helper inventory. Preserve any unrelated files.
- **Directory or journal refusal.** Keep the original closed profile. Inspect missing or linked folders and owner-only permissions. Recover from an independent backup. Avoid recursive permission changes. An imported profile requires its journal root.
- **Update interrupted.** Reopen the launcher and use **status**. The installer switches the app and profile together. If an earlier selection is available and verified, **rollback** returns to that pair. Keep each profile intact until you have verified the contents.
- **Restore needed.** Keep the backup ID and the matching kit. Restore into a separate profile, then check a known conversation and an exported value. Backups cover managed journals only. Missing databases, original attachments and external workspaces need their own independent recovery copies.

These checks were exercised with synthetic profiles. An interruption around the selection change differs from sudden drive failure. Installer checks do not provide publisher authentication or a backup service.

## Delivery boundary

The local build recipe uses an ad hoc code seal. This archive ships no native application, Apple Developer ID signature or notarization. A checksum or ad hoc seal alone cannot verify a publisher. Apple’s [Developer ID certificates](https://developer.apple.com/help/glossary/developer-id-certificate/) require program membership. [Enrollment](https://developer.apple.com/help/account/membership/program-enrollment) can require an annual fee, subject to local terms and possible eligibility for a waiver. No membership, signing credential or purchase is needed for this local path. Do not redistribute the locally built executable. A public binary requires the rights review, owner authorization, an appropriate signing and notarization process and clean-account qualification.
