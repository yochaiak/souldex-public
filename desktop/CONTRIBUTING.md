# Contribute to SOULDEX

**A clear disagreement is a contribution.** Yochai Akoka maintains SOUL independently. You can challenge a claim, clarify a message or test a boundary without funding the project or writing code. SOUL Research and SOUL Engine are available publicly. SOULDEX has a separate source edition.

[Read the project](README.md) · [Review decisions](GOVERNANCE.md) · [Report privately](SECURITY.md) · [Support the work](SUPPORT.md)

## Start in five minutes

**Follow a single record.** Open the [invoice example](examples/reconcile/README.md). Explain the changed payment in cents. Or try the two-line [Word document example](README.md) in a local build and replace a value. Does each reference point to the current source?

A useful first report could start like this.

> I attached a second invented document and changed one label. The current quotation pointed to…

Copy these fields into a local note. Replace the sample with your own observation. Keep negative results and incomplete attempts.

```text
Project, version and platform
Smallest synthetic input or study ID
Steps, in order
What I expected
What happened, including errors or withheld answers
One thing I would change
Checks I could not complete
```

## Choose a deeper task

- **Improve a first-run instruction.** From the [source guide](docs/INSTALL.md), identify the earliest missing prerequisite on your platform. Include an exact step and the safe fix.
- **Check a changed column.** Make a tiny synthetic pair of tables with one amount heading. Rename the heading after the first conversation and repeat the request. Check that stale evidence cannot supply a verified answer.
- **Check a recovery step.** Use a disposable journal with synthetic messages to try the [transcript migration](docs/UPGRADE.md). Verify that old attachments and access grants stay out of the imported copy.

## Where to take it

Use these templates to prepare a local note. Keep sensitive material on the private reporting route described below. [SOULDEX project](https://github.com/yochaiak/souldex-public)

| You have | First step |
| --- | --- |
| A reproducible problem | Use the [problem form](.github/ISSUE_TEMPLATE/problem.yml) in this repository. |
| Agreement, disagreement or an incomplete replay | Use the [reproduction form](.github/ISSUE_TEMPLATE/reproduction.yml). Give the exact evidence, including failed checks. |
| A usage question | Use the shared Questions discussion in SOUL Research when open. Identify SOULDEX in the subject. |
| A design proposal | Use the [design form](.github/ISSUE_TEMPLATE/design.yml) before implementing a new dependency, target, incompatible contract or support commitment. |
| A sensitive finding | Stop public discussion and use [private reporting](SECURITY.md). |
| A concern about conduct | Follow the [conduct policy](CODE_OF_CONDUCT.md) privately. |

If the host is unavailable, keep a local patch and use the independently verified alternate contact in the release record when available. You can make the change locally with the source kit.

Use invented file names, column headings and amounts. Describe permission changes in words without attaching grants, chats, journals or files. Strip personal paths, access details, user data, private receipts, full logs and credentials. Never attach production data. Give the precise revision, platform, prerequisites, ordered steps, expected behavior and what happened instead.

## Test the change

The [offline example](examples/reconcile/README.md) needs Python only. For the label parser run `node --test tests/document-fields.test.mjs` in a prepared `apps/desktop` tree. From the source root, use the first command to check the source and the saved example. Run the second only on a prepared Mac with the [required tools and caches](docs/INSTALL.md).

```sh
python3.11 -IBS tools/check-release.py
python3.11 -IBS tools/check-release.py --build
```

For a fix, supply one failing case before, a passing case after and one adverse control. For prose, walk through the changed steps in a fresh directory. Include limitations, untested configurations and observed costs. State which checks you skipped and why. Keep archived inputs, failed trials and older conclusions intact. Link any correction to its original record and explain exactly what changes.

## Send one focused patch

An extracted archive has no Git history. Keep any local edits separate and describe the changed paths and checks. The steps below require a full Git checkout.

1. Start a topic branch in a local checkout of the reviewed version. Preserve credit and notices. State the origin, version, license and build impact of every added input, including media.
2. Read the [Developer Certificate of Origin 1.1](https://developercertificate.org/). Sign off each contribution only if you can certify it. **Your name and email in a public commit and sign-off are persistent.** Choose suitable project contact details before committing.
3. Run `git diff --check` before staging selected files. Then run `git diff --cached --check`, inspect `git diff --cached`, then use `git commit -s` yourself. A sign-off is a contribution statement. It grants no authority to publish a release.
4. Submit a focused [pull request](.github/PULL_REQUEST_TEMPLATE.md) or use `git format-patch -1 --stdout > ../contribution.patch` for a single-commit offline handoff. Inspect metadata and content before sharing. In a full checkout, `python3 -B .github/check_dco.py "$(git rev-parse HEAD^)" "$(git rev-parse HEAD)"` checks the latest non-merge commit's sign-off after a parent exists.

Contributors keep their copyright. Submit under the receiving file’s terms. Original code uses [AGPL-3.0-only](LICENSE). Ask before contributing materials with unclear terms. No assignment or separate commercial grant is requested.

The founder may accept a change, ask for one revision, defer it with a condition for reconsideration or decline with a reason. Include a narrower counterexample to reopen a technical decision. Read [governance](GOVERNANCE.md) for credits, conflicts and queue limits.
