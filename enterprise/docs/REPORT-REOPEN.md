# Return to an approved document report

A report was released. The connection failed before you saw the reply. You need the same files after reloading the page. Use the requester account and the original workspace.

## Reopen safely

1. Follow the [two-person approval exercise](ENTERPRISE-PILOT.md#release-a-document-report). Use synthetic documents in a disposable workspace. If a release reply disappears, check the approval status. When it shows that the approval was used, choose **Recover released document files**.
2. From the verified report choose **Copy report reopen code**. Save it only in an authorized place. The code contains identifiers and fingerprints. Do not paste it into a public issue or share it with a sponsor.
3. Reload the workspace. Return to the same document search area and source context. Paste the saved code and choose **Verify and reopen**.
4. Review the original search and the current approval separately. For a previously used approval, explicitly choose **Recover released document files**. Check the receipt and both files against the earlier release before relying on them.

If the report cannot be verified, stop. Do not request a second release to get around a failed check. The search may still reopen after a separate verification of its own. A current search result does not authorize recovery.

## What the code can restore

The report code combines a search locator with the approval identity and fingerprints of the action and artifact. The locator refers to ordered source versions, access revisions and the original receipt. The code contains no query, quotations, file bytes, session keys or credentials. It grants no access by itself. Treat the references as private metadata.

The gateway checks current permissions, versions and the recorded result. The workspace checks the current policy, owner, ordered selection, approval and artifact before making recovery available. Only an explicit request can recover a completed release. A saved code cannot create a new release or approval. An earlier search-only code still follows the search-only route.

## Two recorded outcomes

The first exercise used a mixed text, PDF and Markdown report. The requester recovered a lost reply, saved the code and reloaded the page. An altered artifact fingerprint allowed the original search to be independently reverified, while the workspace withheld approval and file controls. The original code restored the consumed approval. Explicit recovery returned the same receipt, 1,259-byte CSV and 6,072-byte JSON.

In a separate report, access to one selected PDF was revoked. Recovery stopped even though the report had no quotation from that file. All selected documents matter.

These observations come from a local development run with synthetic documents. The source package does not contain test identities or service data. The recorded results establish no deployment assurance or OCR performance. See [format detection](FORMAT.md) for the limits of reader suggestions.
