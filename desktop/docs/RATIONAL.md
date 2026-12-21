# Can a rule fitted to whole numbers answer a question about a fraction?

The original tables had integer coordinates. Desktop checked a rule against the selected observations, then accepted explicit requests for other values in English or Hebrew. A fraction in a request does not add an observation to the table. Each answer is conditional on the chosen rule continuing to hold.

## Check one answer by hand

The Hebrew browser exercise used **Y = (X²+9)/9**. Substitute **−1/2** for X. Squaring gives 1/4. Adding 9 gives 37/4. Dividing by 9 gives **37/36**. You can check the result without rounding by multiplying 37/36 by 9 and subtracting 9 to recover 1/4.

| Requested X | Displayed Y |
| --- | --- |
| −1/2 | 37/36 |
| 2/3 | 85/81 |
| 0 | 1 |

The interface kept both columns left to right within the Hebrew conversation.

## Find the point where the answer disappears

A separate Hebrew browser case used **Y = 18/(X+2)**. Follow the copied rows in order. The final request repeats the first one.

| Requested X | Answer | Denominator |
| --- | --- | --- |
| 1/2 | 36/5 | 5/2 |
| −3/5 | 90/7 | 7/5 |
| −2 | לא מוגדר (מכנה אפס) | 0 |
| 1/2 | 36/5 | 5/2 |

At −2 the denominator vanishes. The Hebrew message means “undefined (zero denominator)”. Preserve that distinction when copying results. A zero answer would give a different mathematical claim.

The [earlier conversation](COMPOSER.md) used this same formula for integer requests. The [12/X example](PROJECTIVE.md) has a different boundary at zero.

## Read the other recorded checks

These separate evaluation cases help distinguish a change of input from a change of rule.

| Family | Rule | Requested X → answer |
| --- | --- | --- |
| Affine | (X+5)/3 | 1/2 → 11/6, −3/5 → 22/15, 0 → 5/3 |
| Polynomial | (X²+9)/9 | −5/2 → 61/36, 2/3 → 85/81, 0 → 1 |
| Projective | 45/(2X−3) | 1/2 → −45/2, −3/5 → −75/7, 3/2 → undefined, 0 → −15 |

Here the polynomial starts at **−5/2**. The browser example above starts at **−1/2**. In the last row, setting 2X−3 to zero explains why 3/2 is undefined.

## What Desktop and the Engine each checked

Desktop handled signed fractions, reduction and the conventional checked arithmetic for affine and polynomial rules. The existing portable SOUL Engine evaluator handled rational inputs for projective rules. Desktop independently checked the resulting receipts with integer arithmetic using BigInt. The original integer source checks and receipt format stayed in place.

The development cases included malformed fractions, overflow, changed access and forged records. A saved conversation with integer and fractional requests was reopened. Even with an unchanged source grant, the local journal exercise required two native rechecks. A visible answer in a previous turn is insufficient authority to reuse it.

These historical checks used synthetic data and zero model calls. The rule families were supplied. The exercise does not establish the correct rule for an unseen row, support for fractional observations in the original table, a speed advantage or behavior in an installed application.
