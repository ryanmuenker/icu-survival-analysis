# Team open items

Recorded during the Steps 1–5 work (development run, 2026-11-18). Nothing here has been
acted on yet: the holdout is still sealed, `FINAL_RELEASE` is still `False`, and
`artifacts/final_release/` has not been created.

## 1. The illustrative 5% threshold does not fit the 10-per-100 review capacity — open

Verified on the **validation** split only, with the starter's Cox CIF model:

| Threshold | Extra reviews per 100 | Events found per 100 | Missed events per 100 | Net benefit per stay |
|---|---|---|---|---|
| 2% | 88.0 | 5.38 | 0.00 | 0.0369 |
| **5% (illustrative)** | **52.4** | 4.10 | 1.28 | 0.0156 |
| 10% | 14.6 | 0.90 | 4.48 | −0.0063 |

Capacity ceiling assumed by the starter: **10 extra reviews per 100 stays**. At the 5%
threshold the policy asks for roughly five times that; even at 10% it exceeds the ceiling
and net benefit turns negative. The starter's own Step 12 cell already prints
`Within scenario capacity: False`.

How this must be handled:

- The threshold and the ceiling are **different quantities**: the 5% threshold encodes a
  hypothetical trade-off (one future death treated as worth up to 19 unnecessary reviews),
  the 10-per-100 figure is a staffing ceiling. Neither is measured hospital policy.
- If the frozen policy does not fit the agreed ceiling, the report says **"not feasible as
  specified"**. We do not move the threshold after seeing results, and we do not equate the
  threshold with "the top 10%".
- The trade-off and the ceiling have to be agreed with a stakeholder (the ICU clinical
  lead) **before** the candidate set, calibration and threshold are frozen for Step 14.
- An alert on someone who later dies is an **event flagged, not a death prevented**.
- If the evidence cannot support any list that fits capacity, **no alert at all** is an
  acceptable recommendation.

## 2. Also open (technical, from the same review)

`Length_of_stay` is now a column on the frames returned by `prepare_development` and
`load_final_test`, because the Step 3 clock-sensitivity analysis and the Step 5 leakage
demonstration need it. `model_features()` is still an allowlist, so the field cannot reach
`X`, but this should be confirmed by a second pair of eyes before the release is frozen.

## Not touched by this change

Steps 6–15, `MODEL_CARD.md` and `presentation/icu_review_briefing.pptx` are unchanged.
