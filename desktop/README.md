# SOULDEX Desktop

**Build locally. Review every change.** SOULDEX Desktop is a free, local-first AI workspace for software development, conversation and data on macOS and Windows. Select the files you want to work with, edit a private project copy, run supported checks and review the exact diff. Download one of two local models in the app for letters and open questions in English or Hebrew, or bring your own. Core offline work requires no account, paid API or subscription after preparation.

[Product site](https://yochaiak.github.io/souldex-public/desktop/) · [Release and verification](https://github.com/yochaiak/souldex-public/releases/tag/desktop-v0.77.1) · [עברית](https://yochaiak.github.io/souldex-public/he/desktop/)

## Platform and setup

Desktop runs on macOS and Windows. The current public release verifies the Apple silicon source setup. Follow [Windows setup, packaging and first-run qualification](https://github.com/yochaiak/souldex-public/issues/15) for the Windows path. The [source archive](https://github.com/yochaiak/souldex-public/releases/download/desktop-v0.77.1/SOULDEX-Desktop-0.77.1-source.tar.gz) is available separately from the Mac setup ZIP.

### Guided source setup on Apple silicon

Verify the [guided 0.77.1 source ZIP](https://github.com/yochaiak/souldex-public/releases/download/desktop-v0.77.1/SOULDEX-Desktop-0.77.1-macos-source-setup.zip) against the [published SHA-256 checksums](https://github.com/yochaiak/souldex-public/releases/download/desktop-v0.77.1/SOULDEX-Desktop-0.77.1-SHA256SUMS.txt), then extract it. In the extracted folder:

```sh
./SOULDEX.command ready
./SOULDEX.command setup
./SOULDEX.command open
```

Setup prepares pinned dependencies and builds the app locally. Check the [macOS toolchain, storage and installation instructions](docs/INSTALL.md). Chat needs a model. [Choose one of two models in the app](docs/LOCAL-MODELS.md). macOS asks before the download. The guided setup brings the matching Ollama along.

## Find the rows that do not add up

Attach a CSV or Excel table and ask **“Check this table for rows that don't add up”** or **“בדוק אם יש בטבלה שורות שלא מסתדרות”**. SOULDEX finds the exact rule that connects the columns, such as `Total = Net + VAT`, and lists the rows that do not follow it. You do not have to write the rule. The check runs on your Mac without a language model.

Ask the attached table: **“How much is not paid yet?”** or **“כמה לכל ספק?”** SOULDEX calculates on the whole table itself, without a language model, and says which rows it counted.

In the daily debt table of the U.S. Treasury, 5,500 of 5,501 complete rows follow `tot_pub_debt_out_amt = debt_held_public_amt + intragov_hold_amt`. One does not. On 1 February 2011 the published total is 14,109,842,878,903.50 and its two parts add up to 14,109,842,878,903.53, a difference of 3 cents.

[What is checked, what is proven and what is not](docs/DATA.md#finding-rows-that-disagree-with-a-rule)

## Write a letter and correct it in one sentence

Ask for a letter, a message or an invitation in English or Hebrew, then continue in your own words.

> Write a letter of recommendation for Dana Levi. She was our babysitter for two years. I am Mark Stein.
>
> It is for Noa Cohen, not Dana Levi.
>
> Make it shorter.

The text has no warnings or marks inside. One line below it names what is still missing and what was added. The second sentence changes the name everywhere in the letter, without a model, and SOULDEX says what it changed.

Then ask for the file: **“Save it as a PDF.”** or **“אפשר את זה ב-Word?”** SOULDEX makes it from exactly this text, without a model.

Every change is saved as a new version. **“Undo the last edit”** and **“Show me the original version”** go back without a model, and no file is deleted.

A local model writes the text, so read it before you send it. The Hebrew of the small model often needs rewriting. Gemma 4 12B writes much better Hebrew and needs a Mac with 24 GB of memory. [Compare both](docs/LOCAL-MODELS.md). In a conversation that also contains a project, a change to a document can still fail.

## Check a change before exporting it

- **Scope the files.** Select a trusted project. SOULDEX inspects the approved paths and keeps the originals intact while you work on its private copy.
- **Use supported checks.** Run the baseline and candidate checks locally. Review failures and test coverage before accepting the result.
- **Review the patch.** Inspect the exact changes between saved versions before confirming export.

Follow [the project guide](docs/PROJECTS.md) or try [the four-file Workbench exercise](docs/WORKBENCH.md#work-with-a-folder). See [background checks](docs/BACKGROUND.md), [permissions](docs/PRIVACY.md), and [journal recovery](docs/UPGRADE.md) for the details.

## Explore document and data workflows

[Data and formats](docs/DATA.md) · [Check exact quotes](docs/QUOTES.md) · [Save quotations in Word](docs/QUOTE-WORD.md) · [Check slides and email](docs/MESSAGE-QUOTES.md) · [Save quotations in Excel](docs/QUOTE-EXCEL.md) · [Source relationships](docs/CROSS-SOURCE-LAWS.md) · [Architecture and APIs](docs/API.md)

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

The [source edition](releases/compatibility.json) pairs Desktop and Workbench 0.77.1. Its [pinned SOUL Engine 0.1.0 source](releases/engine.lock) carries a local projective law extension and the `robust` module of the published Engine 0.4.0, which proves how many rows any other rule can fit. The product includes conventional verification, explicitly authored application rules and optional local integrations. Its chat results are evidence about individual tasks. Use the separate SOUL Research and Engine materials for controlled transfer experiments.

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
