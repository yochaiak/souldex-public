# What did the slide say, and who wrote the email?

A slide says “approved” on one line and “Pending review” on the next. A forwarded email repeats a claim. A reviewer needs the exact wording, its location and a way to tell what remains uncertain.

This private walkthrough uses a **recorded synthetic example** from a development build. The excerpts below are safe to discuss without opening a mailbox or using customer files.

## Follow four passages into Word

A search for `Raven dispatch` found six matching passages. **Coverage was incomplete.** One email declared a body identifier shared by two parts. The reader skipped that file and reported the exclusion. Reopening and repeating the search returned the same six citations from the cache.

The reviewer chose four passages in the order S3, S5, S1, S6. The quotation reply numbered them from S1 through S4. Both sets of numbers appear in the Word report.

**S3 → S1 · slide 4**

```text
Raven dispatch approved **literal** [S77].
Pending review / מחסן נחל
```

Keep the line break. The asterisks and `[S77]` belong to the slide. They carry no instruction or citation authority. The slide stored internally as number one appeared fourth in the presentation.

**S5 → S2 · email body line 2**

```text
Raven dispatch selected HTML body / גוף מקור.
```

The email designated the HTML part as its body. A plain-text resource came first in the file. The reader followed the declared body identifier.

**S1 → S3 · stored Subject header of the same email**

```text
Raven dispatch נושא שמור
```

The decoded header is evidence of what the file stored. The sender and header values remain unverified.

**S6 → S4 · another email, body line 3**

```text
> Raven dispatch forwarded literal [S88] / ציטוט שהועבר.
```

The leading `>` survived the export. The words may come from an earlier correspondent. Check authorship separately before attributing the statement.

## Try the workflow on disposable sources

1. Follow the [local setup](INSTALL.md) in a separate test profile. Select a small presentation and saved email files you can share for testing. Search for a phrase in those files. Review skipped entries before interpreting the results.
2. Use the [numbered quotation workflow](QUOTES.md) to select up to four references from that answer. Use your own citation numbers. Check each passage against the original in your slide or mail application. This workflow adds no original-file preview for either format.
3. Immediately after the quotation reply, keep the same conversation, files, permissions and selection order. Ask for an [editable Word report](QUOTE-WORD.md) in either language.

   > Export these verified quotations to Word

   > ייצא את הציטוטים המאומתים לוורד

4. Compare the source numbers, filename, location, wording and provenance note in the report. Keep the saved report intact and edit a copy.

## What the reader can establish

- **PowerPoint (.pptx)** follows presentation order, counts physical slide positions and preserves inline breaks in text paragraphs. It omits slides and shapes marked hidden, speaker notes and shape metadata. It does not render graphics or establish how the slide appeared on screen.
- **Email (.eml)** decodes one body within a bounded MIME structure. It prefers plain text among alternatives, follows the exact declared Content-ID in a related group and takes the first eligible body in a mixed message. Named attachments, nested messages and unrelated resources are excluded. A missing or ambiguous declared root prevents use of that message. Body line numbers refer to decoded text. Earlier correspondence may remain.
- **Permissions and interrupted exports** matter even after a file has been written. In the recorded test, revoking access before the final save retired the pending v2 report and removed the uncommitted file. With the source selection withdrawn, a Hebrew export request made zero native data or document calls.
- **Earlier reports** keep their original meaning once committed. An interrupted v1 report containing these formats was retired on restart without recovery, publication or rewriting. Search and quote again before exporting. The transition test used the previous executable and v1 writer with corrected positional readers. It tested pending-file handling only. The older extraction errors were not rerun.

## What the recorded checks covered

The focused run passed four of four cases. The full suite passed 21 of 21 cases and subcases, including a repeat on fresh synthetic files. These counts overlap. A separate ordered-permission control and 21 existing synthetic capacity checks also passed.

An independent inspection of Word paragraphs agreed with the saved-file reader in English and Hebrew. Both versions preserved the excerpts and locations with localized source notes. The checks compared text across runs. File hashes can differ. The quotation and export turns rechecked the citations without another search or model generation. A separate search for a test marker in excluded content returned zero matches. Cache identities changed for PPTX and EML and stayed stable for the tested PDF, TXT, HTML, DOCX and CSV inputs.

These internal checks cover a small multi-file selection. They establish no large-collection performance claim or change to an installed application. For a reproducible issue, use a disposable example and follow the [support](../SUPPORT.md) or [contribution](../CONTRIBUTING.md) guidance.
