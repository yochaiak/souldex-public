# Four rows, three possible parents

Open the two synthetic files, [Child.csv](Child.csv) and [Parent.csv](Parent.csv). The child records have four different IDs. Look at the references in the first column instead. P1 appears twice, P2 appears twice and P3 never appears. Every reference has exactly one destination in the parent table.

| Child rows | ParentRef | ParentId | Label |
| --- | --- | --- | --- |
| C1, C2 | P1 | P1 | NorthRegion |
| C3, C4 | P2 | P2 | SouthRegion |
| None | — | P3 | EastRegion |

## Ask the local application

Use a [build from this source](../../docs/INSTALL.md) with the local data reader. In a new conversation, open **Analyze data** → **Choose files or folders** and select just these two CSVs. Ask either question verbatim.

> Discover foreign-key relationships between the two selected tables across all rows

> גלה מפתחות זרים בין שתי הטבלאות בכל השורות

The expected result is **ParentRef → ParentId**, four matched child rows, two distinct references, three unique parent keys and one unused parent key. Reversing file order should preserve the direction. Inspect the two datasets yourself before using the match. The child amounts include different currencies.

התוצאה הצפויה היא ארבע שורות עם הפניה תקינה. שני מזהים שונים מופיעים בהפניות. בטבלת האב יש שלושה מזהים ייחודיים, ואחד מהם אינו בשימוש. בחירת הקבצים בסדר הפוך אמורה לשמר את כיוון הקשר. התאמה בין הערכים לבדה אינה מסבירה את משמעותם העסקית.

## Where the check stops

The operation considers both directions for at most eight eligible columns per table. It requires matching supported types, complete nonblank values and unique parent keys. A repeated child key can be valid. Two columns with the same values may qualify in both directions. A match can be accidental, and a new file version may change the result. This check covers single columns and the two selected versions only.

The [one-to-one invoice example](../reconcile/README.md) requires additional evidence before comparing amounts. No amounts are reconciled here. The [fixture and controls](../../apps/desktop/tests/data-key-discovery.test.mjs) also cover an unmatched reference, duplicate parent keys, changed permissions and invalid saved evidence. The first development run used a native test broker and synthetic files. An installed release requires its own checks.
