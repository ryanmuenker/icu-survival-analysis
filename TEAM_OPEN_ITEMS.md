# Team open items

Development decisions for the group meeting; no clinical policy has been approved. `FINAL_RELEASE` stays `False`. An earlier Step 3 draft displayed a pooled retained-cohort rate that included test stays. The revised comparison uses training stays only. Disclose that prior aggregate exposure; no test-model evaluation was performed.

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

- The **5% individual risk cutoff** is the starter's example, not a staffing target. Under the [BMJ decision-curve framework](https://doi.org/10.1136/bmj.i6), a false alert is weighted 1/19 as much as a correctly flagged event at this threshold. Ask the lead how much review burden is acceptable; do not assume this is their preference.
- There is a clinical precedent for testing 5%: [NELA, audit measure 6](https://ncab.hqip.org.uk/guides/national-emergency-laparotomy-audit-nela-context-page/) includes ≥5% mortality risk among criteria for consultant presence at emergency laparotomy. That surgical pathway is not evidence that 5% is right for day-7 mortality review at ICU admission. Neither source supplies our **10 reviews per 100** staffing assumption.
- Evaluate any alternative on validation, reporting both workload and missed events. Freeze the chosen rule before test. If it exceeds the agreed ceiling, report **not feasible as specified**; do not retune on test or quietly switch to “the top 10%.”
- The trade-off and the ceiling have to be agreed with a stakeholder (the ICU clinical
  lead) **before** the candidate set, calibration and threshold are frozen for Step 14.
- An alert on someone who later dies is an **event flagged, not a death prevented**.
- If the evidence cannot support any list that fits capacity, **no alert at all** is an
  acceptable recommendation.

## 2. Decisions to agree before the holdout

| Item | Proposal and sign-off question |
|---|---|
| Workflow | Score at ICU admission; an extra senior chart review within 24 elapsed hours, including weekends. Who owns the queue, handles overflow and records overrides? No staffing or review timestamps in Set A; this window is a scenario, not a finding. |
| Miss definitions | Report model false negatives: no flag and in-hospital death by day 7. Track uncompleted flagged reviews separately in any future pilot; this dataset cannot measure them. |
| Endpoint and clock | Prefer recorded death day for flagged in-hospital deaths, LOS for live discharges, and day 7 to match the first-week objective. Keep the LOS-clock sensitivity results. Restrict conclusions to the eligible historical cohort. |
| Recommendation gates | Withhold a policy that exceeds the agreed workload ceiling or fails to beat both review-all and review-none at the same trade-off. Agree tolerable calibration error and subgroup evidence requirements before release. Fewer than 10 subgroup events is an uncertainty flag, not evidence of safety. Publish results even when unfavorable. |
| Accountability | Group members record the date, decision and rationale before Step 14. Distinguish their classroom assumptions from actual stakeholder input. No alert is an acceptable outcome. |

`Length_of_stay` is an outcome clock and a negative example in the leakage demonstration only. Production-candidate training and scoring must select the four admission inputs via `model_features()`.
