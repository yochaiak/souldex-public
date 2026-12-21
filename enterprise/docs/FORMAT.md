# Suggest a document format before searching

A colleague supplies a text file, a PDF and a Markdown note. You know how to read the note. For the other two files, choose **Detect format** and review the suggestions before starting a literal search.

**A suggestion identifies a candidate reader.** The full search can still reject a document. Detection alone provides no search result, citation or receipt.

## Try a mixed selection

Use the [pilot setup](ENTERPRISE-PILOT.md) with disposable documents you are authorized to inspect. Choose a phrase that appears in the text of at least one document.

1. Select the sources in the order you want to review them.
2. Choose **Detect format** for the text file and the PDF. Keep the Markdown file on the manual **TXT/Markdown** choice.
3. Review the ordinary search confirmation. Check all three sources, their order, the proposed formats, the manual choice and the exact phrase.
4. Confirm the search explicitly. The selected readers now validate all three sources. Check coverage as well as quotations before relying on the result.

Only the two automatic selections should appear in the detection request. The manually selected source remains part of the final search. If you know every format, you can select them manually.

## When a suggestion is missing or misleading

| What you see | What it means | What to do |
| --- | --- | --- |
| A PDF suggestion | The initial bytes look like a PDF. The structure and text layer still need checking. | Verify the file. A scan may have no searchable text layer. |
| A text suggestion | The inspected prefix looks like UTF-8. Later bytes can still be invalid. | Check that the file is complete and uses the expected encoding. |
| An unresolved format | The inspected bytes did not support a usable suggestion. | Inspect the source. Choose a supported format manually only if you know it, or remove that source and review the revised selection. |
| A source or permission change | A previous selection may no longer be authorized. | Check the current source versions and permissions before trying again. |
| The native worker is busy | Another task holds the exclusive work permit. | Retry after the current task finishes. |

A manual choice still requires the usual authorization and full reader checks. If the full reader refuses a document, treat the search as incomplete. A refusal is different from a verified result with no matches.

## For developers

Keep detection and search as separate operations. The gateway checks current identity, source access, immutable versions, source and scope byte limits and availability of the exclusive native worker.

- **Request.** Include only the ordered source references selected for automatic detection. Omit the search phrase, manual sources and everything outside the selection.
- **Integrity.** The gateway streams the complete authorized bytes for each automatic selection and checks the current SHA-256. Classification uses at most the first 8,192 bytes. This limit bounds the format inspection. It does not cap total bytes read.
- **Response.** Return only the source reference, byte lengths, candidate format and reason. Keep document text out of this response. Validate the returned references against the request before showing any suggestion. Withhold the preview for a mismatched or unresolved response.
- **Confirmation.** Preserve the original order and manual choices. Require the member to confirm the complete selection and exact phrase. Detection cannot submit a search automatically. It creates no durable search job or new receipt on success or failure.

## Three boundary cases from the recorded exercise

| Synthetic input | Recorded outcome |
| --- | --- |
| An 8,194-byte UTF-8 file with a Hebrew character split by the 8,192-byte boundary | Additional verified bytes existed, so the prefix could receive a text suggestion. An incomplete character at the actual end of a different file remained unresolved. |
| An 8,193-byte file with a valid prefix and an invalid later byte | The gateway suggested text. The full reader refused the document without a partial result. |
| A same-length edit beyond the inspected prefix | The complete digest check refused the changed bytes. Restoring the authorized bytes restored the original suggestions. |

The historical HTTP exercise also refused partial or reviewer access, duplicate references, stale or incorrect versions, source revocation and a busy worker. The browser exercise checked a mismatched source response, an unresolved candidate, a genuine explicitly confirmed mixed search and later revocation of PDF access. Existing reopening and approved report recovery were checked separately in the same development workflow.

The exercise used synthetic documents and a local development build. It establishes no general file recognition, semantic retrieval, PDF OCR, speed improvement or production deployment result. For setup, use the [evaluation guide](ENTERPRISE-PILOT.md) and the build instructions supplied with the complete source kit.
