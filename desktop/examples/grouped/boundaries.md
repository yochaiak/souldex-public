# Why are there 43 detail keys for 42 differences?

In the synthetic 74-payment example, the selected key links every payment to one of 45 invoices. Group the payments first. Count each invoice once, including the eight with no payments. The signed result in USD cents is **9,007,199,254,745,911 received − 9,007,199,254,747,077 expected = −1,166**.

The 42 invoices with unequal amounts contribute 1,608 cents in absolute differences. Another invoice, `INV-005`, expects zero and has no payments. That invoice belongs in the detail even though its difference is zero. The result reports all 43 qualifying keys and shows the first 32 in key order. Every total uses the full tables.

## A separate Hebrew example

בדוגמה הקטנה נבדקו 14 תשלומים מול 8 חשבוניות. לחשבונית אחת אין תשלומים. ההפרש הכולל הוא מינוס סנט אחד, וסכום ההפרשים המוחלטים הוא 53 סנט. כל שש החשבוניות עם הפרש או בלי תשלום מופיעות בפירוט.

## What the recorded checks cover

The user chooses both tables, the key direction, amount and currency fields, one currency and all rows. Each new calculation requires a verified single-column relationship under the current permission. Keys must match exactly with the same type. Signed amounts use integer minor units. The procedure assumes the user has identified the business relationship.

Four synthetic cases returned verified results. Sixteen withheld a result, including revoked or missing permission, unmatched payments, duplicate invoice keys, mixed currencies, invalid amounts and corrupted evidence. In the saved-view checks, malformed proofs suppressed the stored narrative, result tables and raw rows in copied text.

A wide CSV amount was read as text. Separate native DuckDB `HUGEINT` cases returned an exact difference of 2 near the limit and withheld both an overflowing source sum and an overflowing per-invoice calculation. In the latter case both source totals were zero.

These checks used a local development broker and the source renderer. They cover synthetic data only. They establish no performance advantage, automatic accounting interpretation, exchange-rate conversion or installed-app qualification.
