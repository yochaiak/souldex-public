![SOULDEX · Matching reordered invoices to payments reveals a 25-cent difference](docs/brand/banner.svg)

# SOULDEX Desktop

**Ask your files a question and trace the answer back to the source.** SOULDEX is a local AI workspace created by Yochai Akoka. It combines a conversation in English or Hebrew with scoped access to documents, exact checks, project history and optional local models.

[Check an invoice](examples/reconcile/README.md) · [Follow four references](examples/foreign-key/README.md) · [Match many payments to one invoice](examples/grouped/README.md) · [Export the result](examples/grouped/EXPORT.md) · [Build from source](docs/INSTALL.md) · [Explore the API](docs/API.md) · [Check an exact quotation](docs/QUOTES.md) · [Save quotations in Word](docs/QUOTE-WORD.md) · [Check slides and email](docs/MESSAGE-QUOTES.md) · [Save quotations in Excel](docs/QUOTE-EXCEL.md) · [Check a rational rule](docs/PROJECTIVE.md) · [Follow a rule through a conversation](docs/COMPOSER.md) · [Try a fraction as input](docs/RATIONAL.md) · [Compose two source relationships](docs/CROSS-SOURCE-LAWS.md) · [Compare current text keys](docs/PROGRAM.md) · [Recover earlier reports](docs/COMPATIBILITY.md) · [Check interrupted exports](docs/LIFECYCLE.md) · [Check an uncertain answer](docs/ABSENCE.md) · [Contribute](CONTRIBUTING.md) · [Support independent work](SUPPORT.md)

**Desktop and Workbench 0.73.0 · Source edition.** Run the sample locally with Python 3.11 or newer. The native developer build targets Apple silicon. [What runs locally](docs/DISTRIBUTION.md) · [Changes](CHANGELOG.md)

## Find the missing 25 cents

In the [starter example](examples/reconcile/README.md), two spreadsheets disagree by **25 cents**. The rows arrive in different orders, under different column names. SOULDEX finds a one-to-one correspondence, asks you to supply the meaning of the amounts, and checks every matched pair. Change a payment and the difference disappears. Introduce a second possible key and it stops.

In a source checkout, Python 3.11 or newer is enough to open the recorded session and verify the arithmetic directly from the example files.

```sh
python3.11 -IBS tools/preview-sample.py
```

| Inputs | Expected result |
| --- | --- |
| Original three invoices | 5,000 billed, 4,975 paid in USD cents. A102 differs by 25. |
| Corrected payment | 5,000 billed and paid. All three amounts match. |
| One payment in euros | No verified total. |
| Duplicated identifiers | Four plausible key pairs. No unique match. |

This preview reads a [saved local chat](examples/reconcile/receipt.jsonl). For a **fresh execution**, use the [native build and integration test](docs/INSTALL.md) or select the same two CSVs in the app. A first native build takes longer and requires an Apple silicon Mac. The example uses exact computations and synthetic records. It needs no model, cloud account or API key.

## Calculate from a Word document · 0.73.0

Create a Word document with two separate paragraphs, `A: 37 s` and `B: 2 min`. Attach it to a new chat.

> What is the difference between "A" and "B" in the attached document?

The [exact calculator](apps/desktop/src/chat/documentArithmetic.ts) links both original lines, converts two minutes to 120 seconds and reports **83 seconds apart**. It also gives the signed difference of −83 seconds. Change one unit to USD and ask again. Without compatible units, it should withhold the calculation. [Try the Hebrew example or a cross-file comparison](docs/WORD.md).

For a percentage, use `A: 8 USD` and `B: 32 USD`. Ask **What percentage of "B" is "A" in the attached document?** Look for **25%** and both source lines. [Check the order of the operands and try a zero denominator](docs/WORD.md#ratios-and-percentages).

The earlier calculation review predates these ratio examples. In 69 independently authored cases the final route handled **63 without model inference**, including 25 deliberate refusals to calculate. Six others passed to the regular workflow. Reviewers verified all 136 source references. [See the earlier timed candidate and the untimed final replay](docs/WORD.md#what-was-measured).

## Try a literal document lookup · 0.72.0

In a local build, create a Word document containing these two lines as separate paragraphs. Attach it to a new chat.

```text
Minimum interval: 17 seconds
Cutoff: 42 minutes
```

> Extract "Minimum interval" and "Cutoff" from the attached document.

The [exact lookup](apps/desktop/src/chat/documentFields.ts) can cite both current records without asking a model. Change the cutoff in a new attachment. Follow the new reference and verify the time came from that document. Two different values with the same label should remain visible. Broader interpretation follows a separate route.

The [fourteen focused tests](apps/desktop/tests/document-fields.test.mjs) cover new attachments, conflicting records, revoked access, exact arithmetic, duration conversion, ratios, percentages and reopening a saved reply. The browser test uses the real renderer with a simulated app transport. With the desktop dependencies prepared and Chrome installed, run the checks below. For a local Chromium executable, set `CHROMIUM_BIN` to its absolute path.

```sh
cd apps/desktop
node --test tests/document-fields.test.mjs
```

On four selected requests over already extracted text, the 0.71.0 model-backed workflow took 82.877 seconds in total. The 0.72.0 exact lookup path took 0.076 seconds with zero model calls. Both returned all five requested components. Ordinary indexing can supply the same literal evidence. These timings apply to the recorded requests alone.

## Choose a workflow

| I want to… | Start here |
| --- | --- |
| Analyze a folder or disconnect a source | [Data and permissions](docs/DATA.md) |
| Inspect project versions and changes | [Projects](docs/PROJECTS.md) · [Office edits](docs/OFFICE-EDITS.md) |
| Work locally without optional integrations | [Privacy](docs/PRIVACY.md) · [Optional models](docs/LOCAL-MODELS.md) |
| Move an older conversation safely | [Upgrades & rollback](docs/UPGRADE.md) |
| Trace a computation or replace the pinned dependency | [Architecture, interfaces and boundaries](docs/API.md) |

## Release status

The [source preview](releases/compatibility.json) pairs Desktop and Workbench 0.73.0. This edition adds a local projective law extension to its [pinned SOUL Engine 0.1.0 source](releases/engine.lock). The published Engine API is unchanged. The product includes conventional verification, explicitly authored application rules and optional local integrations. Its chat results are evidence about individual tasks. Use the separate SOUL Research and Engine materials for controlled transfer experiments.

This source edition ships without prebuilt binaries, an installer or model weights. The [source guide](docs/INSTALL.md) distinguishes the saved example from a complete local build.

## Participate

**A useful first check** is a synthetic document with conflicting values, an empty label or a source replaced mid-conversation. Tell us which exact record the interface showed, or where you expected an explicit refusal. Keep personal documents private and use the [security policy](SECURITY.md) for sensitive findings.

[Contributor guide](CONTRIBUTING.md) · [Maintainers](MAINTAINERS.md) · [Support](SUPPORT.md) · [Community standards](CODE_OF_CONDUCT.md) · [Governance](GOVERNANCE.md)

Original explanatory materials use [CC BY 4.0 with exclusions](RIGHTS.md). The application, Workbench and scripts use [AGPL-3.0-only](LICENSE). Keep [third-party notices](THIRD_PARTY_NOTICES.md) with the source. Follow [the release checks](docs/RELEASE.md) before preparing a new archive. Please credit the original work and record the exact revision you used.

## Keep independent tools open

I’m Yochai Akoka. I maintain SOUL independently. [Sponsor monthly](https://github.com/sponsors/yochaiak?frequency=recurring), [give once](https://github.com/sponsors/yochaiak?frequency=one-time) or [support as an organization](https://yochaiak.github.io/soul-research/support.html#organization). You choose the amount on [GitHub Sponsors](https://github.com/sponsors/yochaiak). All public code is available on the same terms to everyone.

[Local data guide in Hebrew](docs/DATA.he.md)

[Review two claims in the same sentence or check a one-word answer](docs/CLAIMS.md) in English and Hebrew.

[Find the original worksheet cell or slide](docs/OFFICE-SOURCE.md) before relying on a preview.
