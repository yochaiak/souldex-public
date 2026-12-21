# Prepare a Desktop source release

The release unit is the matched Desktop and Workbench source tree. The [source workflow](../.github/workflows/source.yml) checks the recorded synthetic example and package reproducibility without publishing or signing.

1. Check the [version pair](../releases/compatibility.json), [Engine pin](../releases/engine.lock), three Cargo locks, npm lock, Python requirements, [dependency inventory](../releases/dependencies.csv) and [third-party notices](../THIRD_PARTY_NOTICES.md). Retain credit, license terms and contributor sign-offs.
2. Review each changed path against [the complete source manifest](../releases/desktop-files.txt). Stage only approved materials. Exclude credentials, signing records, journals, working data, local app bundles, generated dependencies, third-party model packs and raw studies. Keep the file list sorted and unique.
3. Rehearse the source package twice from the same clean Git index. Choose a new directory outside the checkout. Record the Git tree ID and digest. Confirm the extracted source independently.

```sh
set -eu
out="$(mktemp -d)"
git write-tree
python3.11 -IBS tools/source_kit.py "$out/souldex.tar.gz"
python3.11 -IBS tools/source_kit.py "$out/rebuild.tar.gz"
cmp "$out/souldex.tar.gz" "$out/rebuild.tar.gz"
shasum -a 256 "$out/souldex.tar.gz"
tar -xzf "$out/souldex.tar.gz" -C "$out"
(cd "$out/souldex" && python3.11 -IBS tools/check-release.py)
```

4. Record native checks separately. With [the supported toolchain and offline caches](INSTALL.md), use `python3.11 -IBS tools/check-release.py --build` in a clean extraction. Record skipped tests. Check [the two-table example](../examples/reconcile/README.md), refusals, grant revocation, journal recovery and the rollback path. Never infer that a source check exercised the renderer.
5. Review the exact scope before publication. Only after separate authorization may the maintainer bind the tree ID, immutable tag and archive digest in an authenticated record with the owner-controlled offline signing key. Verify the signature and fingerprint independently against a trusted channel, then verify the downloaded bytes. Keep real keys outside the tree and CI. A checksum alone cannot authenticate a publisher.

## Separate native distribution

A public Mac app requires the exact third-party notices, redistribution and corresponding source review, the appropriate platform signing and notarization, and a clean-account install, upgrade and rollback. Keep local builds private. Suspend promotion on source drift, incomplete notices, a mismatched version or broken recovery. Preserve the previous release and its signature.
