# Check a grouped report before release

Use only synthetic data and a temporary evaluation store. The requester must own the completed grouped comparison. The reviewer must be independent. Confirm that all permissions, sources, definitions and the original job are still current.

1. Request the two-file report twice with the same approval key. Expect the same proposal and two file digests. A peer without export rights must be denied.
2. Check both source references in their original order. A reviewer with only one source must be denied. A reversed search must exclude the request and opening it with that order must fail.
3. Match the report and its exact decimal difference to the independent calculation. Compare both file hashes and byte counts with the proposal. The CSV must preserve typed values and the JSON must identify the original receipt. No raw record keys should appear.
4. Refuse a different receipt or action digest and any release before approval. Approve the exact action as the independent reviewer. Allow one release by the requester. Check that consumption persists across restart and cannot be repeated.
5. Revoke the relevant source grant. Confirm that access stops. In the separate browser fixture check that the old view disappears. Files already downloaded remain on the receiving device.

See [the walkthrough](../../../docs/ENTERPRISE-PILOT.md#release-a-grouped-report) for commands, prerequisites and limits.
