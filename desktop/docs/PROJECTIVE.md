# Check a rational rule

What value fits a missing row? What happens at a division by zero? This local example uses only an authorized synthetic table. You can check the arithmetic yourself before building anything.

For the worked example, the allowed family has the form y = (ax + b)/(cx + d). The four coefficients are shared across the selected table. The denominator must be nonzero for every observed input. Proportional coefficient sets can describe the same rule.

## Follow the recorded example

The development test used seven rows with six different integer inputs. Its fitted coefficients were 0, 12, 1 and 0. That gives y = 12/x. Try substituting each of these values.

| Requested input | Answer under this rule | Check |
| --- | --- | --- |
| 5 | 12/5 | 5 × 12/5 = 12 |
| −5 | −12/5 | −5 × −12/5 = 12 |
| 0 | Undefined | No finite number multiplied by zero gives 12. |
| 100 | 3/25 | 100 × 3/25 = 12 |

These are conditional predictions. A match on the selected rows cannot establish which relationship governs an unseen row. The family, exact arithmetic and acceptance checks were supplied. Standard interpolation on the same information can obtain the same rule.

## Follow the source checks

Start with the [installation guide](INSTALL.md). The synthetic development exercise requires a compatible native test binary and prepared dependencies. Use disposable data. Inspect the fixture in `apps/desktop/tests/data-affine.test.mjs` and the proof checks in `apps/desktop/src/chat/dataProjectiveProof.ts`. Keep the source selection and permissions in force.

The exercise checks one authorized table and integer-valued columns. Fitting three pairs alone does not authorize a result. The full selected population, distinct inputs, integer values, denominators and cross-products must agree. Contradictions, missing values and arithmetic limits can prevent a result. Never treat an unavailable answer as zero. The checked implementation can stop on intermediate overflow even when the final mathematical value would fit.

## What reuse cost

| Phase in the development run | Native data queries | Query bytes | Sum of native query times |
| --- | ---: | ---: | ---: |
| First proof | 2 | 65 | 232 ms |
| Same process with current proof | 0 | 0 | 0 ms |
| Reopened journal and unchanged authorized source | 2 cache hits | 65 | 222 ms |

The middle row still required two current permission checks and local arithmetic. Reopening required a new source proof. Query totals exclude inspection, arithmetic, access checks and the interface. No end-to-end speed comparison follows from these observations.

The recorded application entry and native journal checks made zero model calls. They do not establish a successful install, a browser run, automatic reuse across unrelated tables or a general data-analysis capability. See the [security policy](../SECURITY.md) before reporting a concern.

## Optional native test dependency

The synthetic HUGEINT overflow test requires a local Python 3 environment with the duckdb module available to `python3 -IB`. This fixture creates a temporary table. Reading the example above requires no installation.
