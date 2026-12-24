# Reconnect a restored offline Enterprise workspace

Use the matched, approved Enterprise 0.28.0 gateway binary and its source edition. The native integrity procedure uses a stopped, complete restore and static identity configuration. Refer to this edition's receiver verification for the supported Linux x86-64 and macOS arm64 scope. A separately approved standalone worker is limited to the Apple silicon macOS path. The adapter requires an independently reviewed current checkpoint for the exact edition and executable. Each checkpoint belongs to the exact edition and executable that were reviewed. The 0.28.0 adapter refuses earlier-edition checkpoints. A successful startup records a new native identity observation generation, including when static keys remain identical. Capture and independently approve the current stopped observation before another guarded startup. Set the advertised capabilities accordingly. The gateway opens a loopback listener through its existing service command.

## Prepare a stopped 0.27.0 finance copy

Use the approved Apple silicon standalone worker and the matched 0.27.0 and 0.28.0 gateway builds. Stop dispatch and take a complete 0.27.0 snapshot, including the SQLite files and sidecars, lock, object inventory and receipts. Record its audit heads and managed source digests. Preserve the earlier installation and service state for rollback. Keep the approved identity, worker and checkpoint digests under separate operator control.

Stage an independent copy. Review the current authorization and audit state using the 0.28.0 gateway on a stopped inspection copy. Independently approve the capture for the exact 0.28.0 gateway and identity configuration before opening a standalone listener. The 0.27.0 checkpoint remains specific to the earlier installation.

Check historical receipt availability explicitly. A physically copied managed source can have the right bytes and a different object identity. Preserve the original receipt and audit history, and create a new report with current source authorization, approval and consumption if the old result cannot be recovered. For rollback, use the preserved 0.27.0 service state and matched binaries, with a currently valid 0.27.0 approval. Keep the staged 0.28.0 data separate.

## Prior stopped-copy upgrade evaluation

The separately published 0.25.0 evidence covers the model-free 0.24.0 to 0.25.0 exercise. Use those matching editions for that specific exercise. Stop 0.24.0 and freeze writes and policy changes. Validate the stopped store and inventory, including the gateway lock, database and sidecars, object store and receipts. Keep the preserved original and its matching 0.24.0 binary, configuration and approvals in protected storage. Stage a separate protected copy. Keep identity configuration and approval records outside the service state.

Inspect the current authoritative stopped service with the reviewed 0.25.0 executable using the capture procedure below. Review the complete tenant roster, current grants and audit heads, and confirm that the independently captured checkpoint binds the exact 0.25.0 binary and identity bytes. Independently approve that new digest before attempting to start the staged copy. A copied physical source can require fresh verification. Exercise a current allowed request and a previously revoked identity after startup.

For rollback, use the preserved 0.24.0 state and matching approved 0.24.0 executable and checkpoint, subject to the current policy. If any policy or identity has changed, reconcile and independently approve the current 0.24.0 checkpoint before reopening that state. Keep the 0.25.0 copy for review. The exercise does not convert or downgrade 0.25.0 state.

## Capture and approve current authorization

Stop every writer and keep policy changes frozen through reconnection. The policy custodian takes this checkpoint from the current authoritative service after the latest approved revocation or identity change. Use the complete tenant roster from the approved operations inventory. Keep the current identity configuration and checkpoint outside all service backups. Use canonical absolute paths.

    python3.11 -IBS tools/restore_preflight.py capture \
      --binary "$binary" --binary-sha256 "$approved_gateway_sha256" \
      --state "$authoritative_state" \
      --identity "$identity" --identity-sha256 "$approved_identity_config_sha256" \
      --tenant "$first_tenant" --tenant "$second_tenant" --checkpoint "$current_checkpoint"

An independent approver checks that the checkpoint came from current authority, covers the complete roster and includes the approved policy history, current identity-key observation and exact gateway and config digests. Use the digest received from that approval for startup. The capture output alone identifies a file awaiting approval. Repeat the capture and approval if authoritative policy or identity changes before reconnection.

## Start from the checked restore

Follow the [backup and restoration procedure](../../evaluation/enterprise/OPERATIONS.md#backup-upgrade-and-rollback). Restore into a separate protected directory and verify the complete backup inventory and audit heads. Preserve the existing native gateway lock file. Keep the original backup unchanged and the staged service stopped.

    python3.11 -IBS tools/serve_restored.py \
      --binary "$binary" --state "$staged_restore" --identity "$identity" \
      --checkpoint "$current_checkpoint" \
      --approved-checkpoint-sha256 "$approved_checkpoint_sha256" --mode integrity --port 0

For a previously approved standalone deployment, choose the explicit standalone mode and supply its independently approved worker and manifest digest.

    python3.11 -IBS tools/serve_restored.py \
      --binary "$binary" --state "$staged_restore" --identity "$identity" \
      --checkpoint "$current_checkpoint" \
      --approved-checkpoint-sha256 "$approved_checkpoint_sha256" --mode standalone --port 0 \
      --runtime "$approved_worker" --trusted-manifest-sha256 "$approved_manifest_sha256"

The approved worker directory belongs outside the restored service state. Use the separately approved local capsule and manifest for the matching host. The native gateway verifies that worker before listening.

The launcher holds the existing gateway lock while it checks the stopped state. Native administration reads a disposable protected copy of the SQLite files, including sidecars. The launcher checks the source database files again after inspection and leaves the backup and staged files untouched until the gateway takes over. It requires disabled connector schedules and a static keyset with an active native observation. The readiness output from the native listener stays on standard output. The checkpoint check result goes to standard error.

Keep administrative writes frozen through the handoff. After startup, check one allowed request and one denied request against the current policy before admitting normal work. A copied physical source can require a fresh authorized job instead of reopening an old analytical receipt.

## If a restore is refused

Keep the restored service stopped. Reconcile stale policy on an isolated copy through authorized operator procedures and obtain independent approval of the resulting current history. Keep the earlier backup and its approval records for audit. Handle referenced files, artifact integrity and migrations through the existing procedures. Use this guard with an approved static identity and complete tenant roster. The stopped-copy paths described above cover the 0.27.0 to 0.28.0 standalone finance exercise and the 0.24.0 to 0.25.0 native integrity exercise. Live providers, scheduled connectors and other upgrade pairs require separate qualification.
