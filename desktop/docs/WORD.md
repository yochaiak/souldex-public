# A difference you can trace

The local Word workflow, introduced in Desktop 0.73.0, handles literal labels in English and Hebrew. It uses current, authorized documents, supplied conversion rules and exact decimal arithmetic. Its measured results concern the application alone. The inquiry programs in SOUL Research take no part in these calculations.

## Try a bilingual question

In a new chat, attach a Word document with each of the following records in its own paragraph.

```text
Before: 2.75%
After: 3.125%
```

Ask either question.

> What is the difference between "Before" and "After" in the attached document?

> חשב את ההפרש בין "Before" ו-"After" במסמך המצורף

The absolute difference is **0.375 percentage points**. Subtracting the second value from the first gives **−0.375 percentage points**. Open the source links to see which two records supplied the operands. Change the figures in a fresh attachment and check the new references.

## Compare files

In another new chat attach two Word documents. Put `Balance: 1220.5 USD` in June.docx and `Balance: 1500 USD` in August.docx.

> Calculate "Balance" in "August.docx" minus "Balance" in "June.docx" from the attached documents

The result is **279.5 USD**. Now try matching names with conflicting balances, or replace USD in one document with EUR. The exact route should withhold the calculation. A single ambiguous dollar sign cannot establish a shared currency.

## Ratios and percentages

Put `A: 8 USD` and `B: 32 USD` in separate paragraphs of one fresh attachment. Try each prompt in a new chat with that document.

| Question | Expected result |
| --- | --- |
| Calculate the ratio of "A" to "B" in the attached document | 8 ÷ 32 = 0.25 |
| What percentage of "B" is "A" in the attached document? | 100 × 8 ÷ 32 = 25% |
| מהו האחוז של "A" מתוך "B" במסמך המצורף? | 25% |

The first quoted value in the English percentage question supplies the denominator. Check both citations. Replace the two records with `A: 2` and `B: 6` to see `1/3` and `(100/3)%` without rounding. A zero denominator, conflicting values or mismatched currencies should withhold the calculation. Percentages require a nonnegative numerator and a positive denominator. A question about percentage change falls outside this rule.

The [examples in the tests](../apps/desktop/tests/document-fields.test.mjs) supply synthetic text directly. They cover the calculation after extraction. The historical measurements below predate these ratio cases.

## What the route can do

- Look up standalone labels, compare a field across documents, subtract named values, sum two to four values, and calculate extrema and differences.
- Convert explicitly supported standard durations. For example, 37 s minus 2 min is 37 − 120 = −83 s. Unit symbols are case sensitive.
- Show the original source lines. A missing value, an ambiguous filename, incompatible units or too many matches can prevent a calculation.
- Let requests outside the grammar or authorized scope continue to the regular workflow. An unsupported request may use a model or receive a refusal.

Follow the [current attachment selection](../apps/desktop/src/chat/documentFields.ts), [calculation rules](../apps/desktop/src/chat/documentArithmetic.ts) and [focused tests](../apps/desktop/tests/document-fields.test.mjs). The [source installation guide](https://github.com/yochaiak/souldex-public/blob/main/desktop/docs/INSTALL.md) lists the renderer prerequisites. Run `node --test tests/document-fields.test.mjs` from `apps/desktop` with dependencies prepared. The tests use synthetic fixtures and a simulated native transport. They do not recreate the model timing study.

## What was measured

| Recorded check | Result |
| --- | --- |
| Initial comparison on six requests | Desktop 0.72.0 with a local model took 144.609 s in total. The initial deterministic candidate took 0.110 s for four calculations and two abstentions. It made zero model calls. |
| Final replay of those requests | Five calculations and one abstention after adding explicit duration conversion. No new timing was collected. |
| Final independent review across 43 original, 14 numeral and 12 duration cases | 35 exact numeric answers, three text comparisons and 25 responses withholding calculation. Those 63 replies needed no model inference. Six ineligible requests passed to the regular workflow. All 69 outcomes matched the final contract. |
| References | Reviewers checked 136 of 136 current source locations and 18 of 18 displayed duration factors or products. |

The original candidate missed two numeral cases and declined a duration conversion that the model handled correctly. The final checks include separate numeral and duration challenges. Neither the six-request timing nor the earlier [four-request literal lookup](../README.md) estimates overall application speed or the cost of learning.
