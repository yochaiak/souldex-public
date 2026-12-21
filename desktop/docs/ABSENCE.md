# How much can one missing record tell you?

A question about an unknown publication can lead to two very different answers. “I cannot confirm the publication date from these materials” gives the reader a way to move forward. “No archive lists this publication” needs evidence about those archives.

The local answer check handles a narrow set of English and Hebrew phrases that claim a person, institution or entry is absent from a record. If the answer lacks independent support for that statement, the check can withhold it or narrow the claim to the available evidence. An exact supported quotation has a different status. The check performs no independent search and makes no extra model call.

## Try the two authored cases

After [setting up the Desktop source](INSTALL.md), run this from the repository root.

```sh
cd apps/desktop
node --test --test-concurrency=1 --test-name-pattern='unbound entity and record absence|the agent bounds unsupported absence claims' tests/factual-reliability.test.mjs tests/identity-learning.test.mjs
```

Read the fixture and its assertions together. The agent test supplies two drafts through a mock transport. The date stays unknown. The response should avoid turning incomplete evidence into a claim about every archive. Ask for the original title, a catalog identifier or a source that can be checked.

### מה אפשר להסיק מחיפוש שלא מצא תוצאה?

אם אי אפשר לאמת את תאריך הפרסום מתוך החומר הזמין, עדיין ייתכן שהפרסום מופיע בקטלוג אחר. בבדיקה בעברית מזינים טיוטה קבועה ובוחנים אם התשובה שומרת על חוסר הוודאות. אין חיפוש חדש במאגר חיצוני. אפשר להמשיך עם שם מדויק או מסמך מקור.

## Limits

Other unsupported inferences can remain, including speculation about whether an entity is fictional. These small examples exercise the wording check. They measure neither general factual accuracy nor the behavior of a fresh model. Never infer successful retrieval from a more cautious answer.
