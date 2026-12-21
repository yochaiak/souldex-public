# Follow a rule through a conversation

A synthetic table had seven rows and six distinct integer inputs. A local Chromium exercise found a rule that fit the table. The conversation then moved from English to Hebrew after the local journal was closed and reopened. Could the same rule still give an answer?

## Check one answer by hand

The allowed family was **Y = (aX + b)/(cX + d)**. For this example the coefficients were 0, 18, 1 and 2, giving **Y = 18/(X + 2)**.

Start at X = 3. Add 2 to get 5, then divide 18 by 5. Multiplying the result by 5 gives 18 again. At X = −2 the denominator is zero. No finite value multiplied by zero gives 18, so the interface must withhold a number.

## Follow the four recorded turns

Each row below describes one request in the development exercise. The values are requests and answers under the fitted rule. They do not reconstruct the original table.

| Turn | Requested X → displayed Y | Native data queries |
| --- | --- | --- |
| 1 · English discovery | 3 → 18/5, −5 → −6, −2 → undefined, 100 → 3/17 | 2 cold queries |
| 2 · English reuse | 5 → 18/7, −2 → undefined, −9 → −18/7 | 0 queries and 2 current permission checks |
| 3 · Hebrew after reopening | 2 → 9/2, −2 → undefined, 8 → 9/5 | 2 cache hits |
| 4 · Hebrew discovery | −4 → −9, −2 → undefined, 5 → 18/7 | 2 cache hits |

Compare the two answers for X = 5. Both give 18/7. Now find X = −2 in each turn. The pole remains undefined in both languages.

The earlier [12/x example](PROJECTIVE.md) used a different table. Its denominator vanishes at zero. In the present example, the added 2 moves that boundary to −2. Neither example establishes that a rule inferred from one source applies to another.

## Account for reuse

The second turn could use a current proof after checking access twice. On reopening, the authorized source and selection were unchanged. Desktop still had to establish the source proof again. A cache hit counts as a query.

Across one four-turn session there were **six native data queries**, including four cache hits. The test also counted **four numeric context advisory calls** separately. The targeted session and the full-suite session repeated the same case. The counts describe one session and provide no measurement of overall speed.

## What should disappear?

- **Changed ownership.** A deliberately forged owner in the saved record caused Desktop to withhold the result text, table, copying, speech and later numerical reuse.
- **Disconnected source.** Disconnecting through the interface revoked the source grant. The user’s next question was saved exactly as written without a new data or model request.
- **Clipboard boundary.** The copy control used an isolated in-memory clipboard in the test browser. The system clipboard was outside the check.

## Limits

The rule family and the exact acceptance checks were supplied. Ordinary interpolation with the same information produces the same rule. Matching the selected rows cannot guarantee that an unseen row follows it.

The exercise covered the development interface, the native journal and one authorized synthetic table. It used no model or external network. It does not establish installation success or performance on other sources. For setup requirements, see the [installation guide](INSTALL.md).
