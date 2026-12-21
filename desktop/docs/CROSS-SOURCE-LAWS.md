# Compose exact calculations across two local sources

Choose two complete local tables and allow access to each separately. Name
each source exactly as shown on its source chip. SOULDEX checks each acquired
relationship against all rows. Enter the conversion between the intermediate
fields explicitly.

1. `Find the exact mathematical relationship between X and Y in source "source-first.csv".`
2. `Find the exact mathematical relationship between U and Z in source "source-second.csv".`
3. `Compose the verified source relationships from X through Y mapped to U to Z; map with multiplier 1/2 and offset 1/2. Evaluate at 1/2, 0, 12, -3.`

Ask `Evaluate this source composition at 6.` to continue, or in Hebrew,
`חשב את הרכבת המקורות עבור 6, 12`.

For the synthetic relationships `Y = 60/X` and `Z = 24/(U - 3)`, the
entered conversion is `U = Y/2 + 1/2`. At `X = 1/2` the result is `48/115`.
At `X = 0` the first relationship is undefined. At `X = 12` the second is
undefined. At `X = -3` the result is `-48/25`.

The result is conditional on the supplied conversion and verified source
relationships. SOULDEX does not infer matching fields or units from their
names. Follow-ups that need a source no longer granted withhold the result.
No local or internet model is needed for this workflow.
