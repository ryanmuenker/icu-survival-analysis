# Open decisions: should the ICU lead use a review list?

Steps 1–10 are a worked analysis, not decisions everyone has to endorse. Pick a question below to lead or challenge. Use training data to fit models and validation data to compare alternatives. For each choice, record **what you chose, which alternative you rejected, what evidence changed your mind, and who agreed**. A classroom assumption is not a hospital policy.

**Holdout boundary:** keep `FINAL_RELEASE = False` until sign-off. An early Step 3 draft displayed a pooled retained-cohort rate that included test stays; the revised comparison uses training stays only. Disclose that earlier aggregate exposure. No model was evaluated on the holdout.

## Which earlier choices are worth revisiting? (Steps 1–10)

| Decision | Working choice and why | What could change our choice? |
|---|---|---|
| Who acts, and when? | Score at ICU admission. The proposed user is the ICU lead; a senior physician gives a flagged chart an extra review within 24 elapsed hours, weekends included. A flag is not a treatment order. | Ask who actually owns the queue, covers weekends, handles overflow, and records overrides. Set A has no staffing or review timestamps. If the real decision happens on the next shift or at 48 hours, redefine the scoring time, eligible patients, and available inputs; don't just rename the action. |
| Who is represented? | Analyze 3,906 eligible historical adult stays with interpretable event times. The source already excludes ICU stays shorter than 48 hours; some additional exclusions depend on how deaths were recorded. | Compare the Step 3 exclusion reasons, not just the two mortality rates. Consistent clocks make labels usable but narrow the population. To claim applicability to *all* admissions, seek consecutive local data including short stays. Don't select a future length of stay when scoring a new arrival. |
| What event and horizon matter? | Predict **in-hospital death by day 7 after ICU admission**: a first-week endpoint for an early review. Use recorded death day for deaths and hospital length of stay for live discharges. A live discharge precludes an in-hospital death in that stay; later deaths elsewhere are not observed. | For a shorter response window, try an earlier horizon on development data. For a longer one, check the remaining risk set, event count and connection to the decision. Read the LOS-clock sensitivity before changing clocks. A new horizon changes labels, calibration, workload and every reported risk; rerun them together. |
| What is known at admission? | Use age and the three service indicators (`CCU`, `CSRU`, `SICU`; medical ICU is the reference) via `model_features()`. Recorded gender is for auditing. `Length_of_stay` is an outcome clock and a deliberately leaky Step 5 example, never a candidate predictor. | Compare age alone if service seems too specific to this hospital. Add a field only with source evidence it exists at **scoring time for survivors and nonsurvivors alike**. A “first” lab may still be too late. Better validation accuracy doesn't make it admissible. |
| How independent is evaluation? | The fixed, outcome-blind split gives 2,343 training, 781 validation and 782 holdout stays. Learn preprocessing and tune inside training folds; compare models and policies on validation. | The split separates stays, not necessarily people, hospitals or periods. Patient-linked, later-period or external evaluation would answer stronger questions but needs data we don't have. Do not try new splits to find a better result. Version any changed cohort and split explicitly. |
| Which model should inform a decision? | Use KM to explain time to event; use the death CIF for absolute risk with discharge as a competing event. The reference combines death and discharge Cox models. Compare simple fixed-horizon baselines and the forest on the same stays. | Inspect Step 7 for changes in hazard effects over time, Step 9 for dependence on service, and Step 10 for paired differences and intervals. A higher forest AUROC alone does not justify a switch: compare calibration, workload and interpretability too. A tree leaf with zero training deaths is not a safe exemption from review. Record the preferred model, rejected candidates and why. |

## What workload and trade-off are acceptable? (Step 12)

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

The numbers answer **two different questions**: how much unnecessary review is one correctly flagged event worth, and how many extra charts can the unit actually review?

- The **5% individual risk cutoff** is the starter's example, not a staffing target. Under the [BMJ decision-curve framework](https://doi.org/10.1136/bmj.i6), a false alert is weighted 1/19 as much as a correctly flagged event at this threshold. Ask the lead how much review burden is acceptable; do not assume this is their preference.
- There is a clinical precedent for testing 5%: [NELA, audit measure 6](https://ncab.hqip.org.uk/guides/national-emergency-laparotomy-audit-nela-context-page/) includes ≥5% mortality risk among criteria for consultant presence at emergency laparotomy. That surgical pathway is not evidence that 5% is right for day-7 mortality review at ICU admission. Neither source supplies our **10 reviews per 100** staffing assumption.
- Evaluate any alternative on validation, reporting both workload and missed events. Freeze the chosen rule before test. If it exceeds the agreed ceiling, report **not feasible as specified**; do not retune on test or quietly switch to “the top 10%.”
- The trade-off and the ceiling have to be agreed with a stakeholder (the ICU clinical
  lead) **before** the candidate set, calibration and threshold are frozen for Step 14.
- An alert on someone who later dies is an **event flagged, not a death prevented**.
- If the evidence cannot support any list that fits capacity, **no alert at all** is an
  acceptable recommendation.

**Alternatives to take to the meeting:** (1) keep a fixed cutoff if its trade-off is defensible and its workload fits; (2) evaluate a capacity-limited queue if the real constraint is a fixed number of charts per shift; or (3) keep usual care with no model-triggered extra review. A queue needs a time window, an ordering rule using only scores available then, a tie rule, and an overflow owner. Selecting the top tenth of the entire validation cohort would use later arrivals and would not demonstrate that a live queue works. For any proposed rule, report reviews, unnecessary reviews, events flagged and events missed per 100. An unflagged day-7 death is a **model miss**; a flagged chart that nobody reviewed is a **workflow miss**, not measurable here.

## What still needs a group judgment? (Steps 11–15)

| Step | Decision and evidence to bring | What to write down |
|---|---|---|
| **11 · Calibration** | Near the proposed cutoff and in the highest-risk bin, compare mean predicted risk with observed deaths, bin size and interval. Overprediction can trigger extra reviews; underprediction can leave patients below the cutoff. With few deaths, a gap may be too uncertain to act on. | Agree what error would change the decision. Keep the original probabilities, test a correction, or decline to use absolute-risk cutoffs. If fitting a correction, separate fitting from assessment (out-of-fold or separate subsets) and recheck workload on independent predictions. No fitting on test. |
| **12 · Action and capacity** | Take the table above to the ICU lead, or explicitly label the discussion as a classroom scenario. Ask for both a defensible trade-off and staffing in real units such as reviews per shift. Compare net benefit with review-all and review-none at the **same** trade-off. | Name the action, cutoff or queue, assumed capacity, and who handles overflow. The proposed rejection rules are excess workload or failure to beat both comparators. If the assumptions are unconfirmed or no rule passes, say so; no alert is a valid recommendation. |
| **13 · Who might be missed?** | For age <65 versus ≥65 and each recorded gender category (including unknown), compare stays, deaths, observed vs predicted risk, reviews per 100, and sensitivity with intervals. Check service mix or missingness before interpreting a gap. Age 65 is an audit boundary, not a clinical cutoff. | Identify which gap merits investigation and which groups cannot be judged. Fewer than 10 deaths is a warning, not a safety threshold; wide intervals matter even above 10. Agree what uncertainty would block a pilot. Do not make group-specific rules from a few observed misses. |
| **14 · Freeze, then evaluate once** | Before viewing holdout outcomes, date the cohort, clock, horizon, features, candidates and selected model, calibration choice, alert rule, capacity, uncertainty method, subgroups and rejection criteria. If changing the policy, make sure the release code actually evaluates it. | Compare the *unchanged* policy on validation and the 782 holdout stays, with intervals. Report a failed gate even if ranking looks good. Preserve the release artifacts; do not tune or rerun against test. Recommend stopping, revising with new data, or seeking silent prospective validation—not deployment. |
| **15 · Handoff and ownership** | Use the same frozen results in the notebook, [model card](MODEL_CARD.md) and 20-minute briefing. Lead with the decision for the ICU lead, workload per 100, and the most important reason it might not generalize. | Assign owners/contact, enter actual run date and versions, and say where not to use it. Swap sections for rehearsal: each person should be able to defend someone else's choice and name evidence that would reverse it. |

### Record the group's call before Step 14

Add one row per resolved decision. Distinguish **confirmed by stakeholder**, **group scenario assumption**, and **unresolved**. Leave a question open rather than recording consent that nobody gave.

| Date / owner | Decision | Choice and rejected alternative | Evidence (notebook step) | Stakeholder status / reason to revisit |
|---|---|---|---|---|
| 2026-11-28 / Angelotxx271 | Discharge model and its PH problem (Step 7) | Keep the unstratified discharge model for scoring and report the remedies; rejected switching to a service-stratified or period-specific discharge model | Step 7 remedy tables: neither remedy changes day-7 death risk by more than 0.16 percentage points on average (largest 0.97); Brier 0.0506 either way; the stratified model still fails PH for age on 3 of 4 time scales | Group scenario assumption, pending group review. Revisit if a longer horizon is used, where the changing age effect matters more |
| 2026-11-28 / Angelotxx271 | Calibration (Step 11) | No recalibration (`CALIBRATION = 'none'`). We tried three corrections (intercept-only, Platt scaling and isotonic regression), each learned on part of the validation stays and checked on the rest; none improved the Brier score, so we keep the model's original probabilities | Step 11 recalibration table: cross-fitted Brier changes of −0.0001 to −0.0002, every interval includes zero; intercept −0.12 and slope 0.85 with intervals that include perfect calibration | Group scenario assumption, pending group review. If the locked test shows clear miscalibration in the top bin, report it; never refit on test |
| 2026-11-28 / open | Review rule and selected model (Step 12) | Options: (A) 5% cut-off judged at the 5% trade-off, reported as "not feasible as specified" with no alert recommended; (B) a capacity cut-off frozen from training scores; (C) usual care with no model-triggered review. Selected model proposed: Cox CIF | Step 12 threshold, capacity and decision-curve tables | **Unresolved**: needs a group decision before Step 14 |
