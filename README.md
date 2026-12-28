![SOULDEX developer workspace for local AI](https://yochaiak.github.io/souldex-public/assets/social.png)

# SOULDEX

**Your AI. Your machine. Your rules.**

SOULDEX Desktop is a free, local-first AI workspace for software development, conversation and data on macOS and Windows. Inspect a selected project, work on a private copy, run supported checks and review the diff before exporting a patch. Download one of two local models in the app for letters and open questions, or bring your own. The Desktop core runs offline after preparation and requires no cloud account, paid API or subscription.

[Product site](https://yochaiak.github.io/souldex-public/) · [Development walkthrough](https://yochaiak.github.io/souldex-public/#demo) · [Enterprise](https://yochaiak.github.io/souldex-public/enterprise/) · [עברית](https://yochaiak.github.io/souldex-public/he/)

## Platform and setup

Desktop runs on macOS and Windows. The public **0.77.1** release verifies the Apple silicon source setup. It has no Windows installer, and a Windows setup has not been verified yet. Follow [Windows setup, packaging and first-run qualification](https://github.com/yochaiak/souldex-public/issues/15) for that work. The [source archive](https://github.com/yochaiak/souldex-public/releases/download/desktop-v0.77.1/SOULDEX-Desktop-0.77.1-source.tar.gz) is available separately from the Mac setup ZIP.

### Guided source setup on Apple silicon

Download the guided source setup and verify the ZIP with the published SHA-256 file. Extract it, then use the commands below in the extracted folder.

```sh
./SOULDEX.command ready
./SOULDEX.command setup
./SOULDEX.command open
```

Setup prepares the pinned toolchain inputs and builds locally. Use the [source build guide](desktop/docs/INSTALL.md) for operating system, toolchain and storage requirements. Chat needs a model. [Choose one of two models in the app](desktop/docs/LOCAL-MODELS.md). macOS asks before the download. The guided setup brings the matching Ollama along.

[Guided source ZIP](https://github.com/yochaiak/souldex-public/releases/download/desktop-v0.77.1/SOULDEX-Desktop-0.77.1-macos-source-setup.zip) · [SHA-256 checksums](https://github.com/yochaiak/souldex-public/releases/download/desktop-v0.77.1/SOULDEX-Desktop-0.77.1-SHA256SUMS.txt) · [Release verification](https://github.com/yochaiak/souldex-public/releases/tag/desktop-v0.77.1)

## Write a letter and correct it in one sentence

Ask for a letter, a message or an invitation in English or Hebrew, then continue in your own words.

> Write a letter of recommendation for Dana Levi. She was our babysitter for two years. I am Mark Stein.
>
> It is for Noa Cohen, not Dana Levi.
>
> Make it shorter.

The text has no warnings or marks inside. One line below it names what is still missing and what was added. The second sentence changes the name everywhere in the letter, without a model, and SOULDEX says what it changed.

Then ask for the file: **“Save it as a PDF.”** or **“אפשר את זה ב-Word?”** SOULDEX makes it from exactly this text, without a model.

## Find the rows that do not add up

Attach a CSV or Excel table and ask **“Check this table for rows that don't add up”** or **“בדוק אם יש בטבלה שורות שלא מסתדרות”**. SOULDEX finds the exact rule that connects the columns, such as `Total = Net + VAT`, and lists the rows that do not follow it. You do not have to write the rule. The check runs on your Mac without a language model.

Ask the attached table: **“How much is not paid yet?”** or **“כמה לכל ספק?”** SOULDEX calculates on the whole table itself, without a language model, and says which rows it counted.

In the daily debt table of the U.S. Treasury, 5,500 of 5,501 complete rows follow `tot_pub_debt_out_amt = debt_held_public_amt + intragov_hold_amt`. One does not. On 1 February 2011 the published total is 14,109,842,878,903.50 and its two parts add up to 14,109,842,878,903.53, a difference of 3 cents.

[What is checked and what is not](desktop/docs/DATA.md#finding-rows-that-disagree-with-a-rule)

## Start with a checked code change

1. Open a trusted project or the bundled TypeScript exercise. Choose which files the app can read and edit.
2. Inspect the baseline and propose a change in a private project copy. Supported Node and Python checks run locally.
3. Compare the results and review the exact diff. Confirm patch export only after the evidence matches your request.

[Desktop guide](desktop/) · [Project checks](desktop/docs/PROJECTS.md) · [Workbench exercise](desktop/docs/WORKBENCH.md) · [Privacy and access](desktop/docs/PRIVACY.md)

## SOULDEX Enterprise

Enterprise is a separate self-hosted product for authorized investigations, review, audit and exact report recovery. Choose the source edition that matches the workflow you want to evaluate.

- **Enterprise 0.28.0 safety tests and SQLite fix.** The workspace keeps the selected source after a refresh and offers recovery when the reply to the release of a finance or grouped report is lost. A newer SQLite closes a memory exposure. New tests cover tenant separation, a crash during a release and queue limits. The stopped-copy upgrade from 0.27.0 and the rollback were verified on Apple silicon. Native Linux x86-64 covers integrity and JSON Lines. [Source, scope and verification](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.28.0)
- **Enterprise 0.27.0 governed personnel and payments.** On Apple silicon, verify synthetic staffing and payment reconciliation, an independently approved report and guarded recovery after a stopped-copy upgrade from 0.26.0. Native Linux x86-64 covers integrity and JSON Lines. [Source, scope and verification](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.27.0)
- **Enterprise 0.26.0 managed queue evaluation.** The source kit covers the managed queue, optional per-tenant pending ceiling and guarded recovery on Apple silicon. Native integrity and JSON Lines run on Linux x86-64 and Apple silicon. [Source, scope and verification](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.26.0)
- **Enterprise 0.25.0 connector and upgrade evaluation.** The source kit covers native integrity on Linux x86-64 and Apple silicon, the synthetic read-only connector pilot on Apple silicon, and a verified stopped-copy upgrade from 0.24.0 on Apple silicon. [Source, scope and verification](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.25.0)
- **Linux x86-64 integrity gateway.** Enterprise 0.24.0 qualifies a native offline build, source integrity, authorized JSON Lines inspection and current-policy restore with synthetic data. [Source and verification](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.24.0)
- **Apple silicon macOS pilot.** Enterprise 0.23.0 qualifies local integrity and an optional, separately approved managed worker for budget calculations and exact report recovery. [English quickstart](qualification/enterprise-quickstart/README.md) · [מדריך בעברית](qualification/enterprise-quickstart/README.he.md) · [Source and checksums](https://github.com/yochaiak/souldex-public/releases/tag/enterprise-v0.23.0)

## Development and participation

Desktop's roadmap includes larger repositories, broader approved execution, Git-native workflows, and longer recoverable tasks. Track public work and share reproducible reports with synthetic data. SOUL Engine and SOUL Research maintain their own source and verification records.

[Public issues](https://github.com/yochaiak/souldex-public/issues) · [SOUL Engine](https://github.com/yochaiak/soul-engine) · [SOUL Research](https://yochaiak.github.io/soul-research/) · [Confidential reporting](SECURITY.md)

Review the [Desktop license](desktop/LICENSE), [Desktop third-party notices](desktop/THIRD_PARTY_NOTICES.md) and [Enterprise license](enterprise/LICENSE) before redistributing.
