# Which ICU chart needs a second look?

A 15-step group workbook about **whether to request an additional senior chart review**, written as advice to **Riverbend University Hospital**, a hypothetical academic hospital modelled on Beth Israel Deaconess Medical Center (BIDMC), Boston, where our 2001–2007 ICU records come from. The proposed user is Riverbend's ICU clinical lead, who must weigh missed patients against limited senior review time. The endpoint is death **in the hospital by day 7 after ICU admission**, not all-cause mortality, ICU mortality, treatment benefit, or demand for beds. This is a retrospective class project, not a clinical tool.

**Start with `icu_review.ipynb`.** It contains a working development analysis, not a finished submission. The team owns the “So what?” answers, extra comparisons, final policy, and recommendation. A result that argues *against* a review list is a useful result. Don't paste the instructor's performance figures into the report.

## Run it

From this folder, with Conda installed:

```bash
# Apple Silicon: recreate the exact resolved artifacts, including transitive dependencies
conda create -n icu-review --file environment-osx-arm64.lock
# On another platform, use this instead: conda env create -f environment.yml
conda activate icu-review
python -m ipykernel install --sys-prefix --name icu-review --display-name 'Python (icu-review)'
python -m jupyterlab icu_review.ipynb
```

Select **Python (icu-review)**, leave `FINAL_RELEASE = False` in Step 2, then **Restart Kernel and Run All Cells**. The first run needs internet to download the small course extract; later runs verify the local copy and work offline. A checksum mismatch stops the run. `environment.yml` pins direct dependencies; `environment-osx-arm64.lock` is the full SHA-256 package lock for Apple Silicon. Other platforms can resolve different transitive builds; if you submit using one, export its actual environment with `conda list --explicit --sha256` as a separate platform lock.

| File | What to use it for |
|---|---|
| `icu_review.ipynb` | Main report. The 15 numbered headings follow the supplied assignment notebook. Outputs are cleared in the starter. |
| `utils.py` | Verified download, cohort rules, admission feature allowlist, fixed split, two-cause risk calculation, evaluation, the survival master table (C-index, and AUROC, AUPRC and Brier at days 7 and 30), the subgroup audit (gender, age band, ICU service), the training-score capacity cut-off and the controlled final release. |
| `survival_analysis.py`, `horizon_models.py`, `forest_explanation.py` | Development analyses for Steps 6–10: survival diagnostics, classifier tuning, and grouped forest explanations. No additional packages needed. |
| `calibration_decisions.py` | Development analyses for Steps 11–12: calibration summaries and a cross-fitted recalibration check, threshold and capacity tables, a sweep of what each amount of senior time buys, and decision curves for every candidate. Training and validation only. |
| `review_simulation.py` | Step 12 day-by-day projection: Poisson admissions resampled from evaluated stays, a fixed number of senior review slots, and either a cut-off with overflow to usual care or a daily top-k queue. Reports days over capacity and flags not reviewed within 24 hours. `review_desk/simulator.js` mirrors it; change both together. |
| `review_desk/` | Riverbend Review Desk: a browser planning tool built on the same simulator (see below). |
| `MODEL_CARD.md` | One clinician-facing handoff, following the supplied eight-section template. Distinguishes planned use from demonstrated performance. |
| [open_decisions.md](open_decisions.md) | Group meeting guide: choices to challenge, validation evidence, alternatives and a dated decision log for sign-off before the holdout. |
| `data/` | Generated and ignored: checked source archive, `split_manifest.csv` (stay ID and split only) and its SHA-256 sidecar. No manual data download required. |
| `artifacts/final_release/` | **Not created during development.** One final policy record, fitted bundle, and aggregate metrics, survival master table, calibration, workload and subgroup CSVs after release. Keep the frozen release with the submission. |

## Riverbend Review Desk

Open `review_desk/index.html` in any browser; no server, install or internet connection is needed. Inputs sit on the left (admissions a day, protected senior minutes on weekdays and weekends, minutes per review and the review rule) and results update as you type. Four modes replay the 781 validation stays day by day:

1. **Review desk:** days over capacity, early deaths reviewed and unnecessary reviews per 1,000 stays, and a chart of flags per day against the review slots. Hover a bar for its share of days; drag the dashed line (or use the arrow keys) to change the slots.
2. **Next 15 minutes:** early deaths reviewed per 1,000 gained from the next and the last 15 minutes of protected time, the reviews needed per extra death, and the curve from 0 to at least 180 minutes. Hover the curve to compare budgets; click it (or use the arrow keys) to use that budget.
3. **Who loses:** each age band's, ICU type's and gender's share of early deaths reviewed at your budget and at a smaller one.
4. **Silent pilot:** how long a silent pilot must run to observe a target number of early deaths and to measure the share reviewed to a chosen precision. The precision target is sized for a 50% share, the hardest case to measure, because a replayed share does not establish the share in a new cohort.

The defaults reproduce the Step 12 simulation. `review_desk/simulator.js` uses the same random stream, Poisson draw, selection order and capacity cut-off as `review_simulation.py`; across 16 input combinations the two gave identical results. The tool sizes the capacity cut-off from the unrounded capacity rather than the notebook's whole number per 100, so small budgets never round down to zero. At the defaults (40.4 rather than 40 per 100) it shows a 6.64% cut-off instead of 6.74%, but no validation stay scores between the two, so every outcome matches; other budgets can differ slightly from the notebook's capacity sweep. `review_desk/data.js` holds each validation stay's day-7 risk from the Cox CIF, day-7 outcome, age band, ICU type and recorded gender, plus the training risk scores used for capacity cut-offs; it contains nothing from the held-out test stays. Regenerate it with `python review_desk/export_data.py` in the pinned environment if the cohort, split or model changes. Results are projections that assume independent arrivals and treat every admission like an eligible validation stay; they rest on 42 validation deaths and carry no confidence intervals.

## Data and clinical choices

Source: Silva et al., [PhysioNet/CinC Challenge 2012, Set A v1.0.0](https://physionet.org/content/challenge-2012/1.0.0/) ([ODC Attribution v1.0](https://physionet.org/content/challenge-2012/view-license/1.0.0/)). We use the [instructor's derived CSV at a fixed revision](https://github.com/IE-ML-for-Healthcare/ICU_Survival_analysis/blob/76501dedc5da0681bc3b231301a28743bc0c080a/PhysionetChallenge2012-set-a.csv.gz). PhysioNet documents [original outcomes](https://physionet.org/files/challenge-2012/1.0.0/Outcomes-a.txt) separately from [timestamped admission descriptors](https://physionet.org/files/challenge-2012/1.0.0/set-a.tar.gz). These sources, not a feature's name or predictive power, establish when a variable was known.

- **Population:** 4,000 historical ICU stays; short ICU stays (<48 hours) were never in the source. Step 3 applies adult and consistent-time/event rules; 3,906 stays remain. Eligibility uses future information, **not** as a predictor but as a source of selection bias. At admission a clinician cannot know who will stay 48 hours. No claims about all new admissions without a new, consecutive cohort.
- **Hospital scenario:** Riverbend admits about 9.9 adults a day to its four ICUs (25,328 MIMIC-II stays at BIDMC over 2001–2007, [Saeed et al., 2011](https://pubmed.ncbi.nlm.nih.gov/21283005/)). A new ICU chart takes a median 9.2 minutes to read ([Nolan et al., 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC5802308/)); we allow 15 minutes per extra review and assume one protected senior hour a day. That gives **40 extra reviews per 100 admissions**. Admission volume and review time are published facts; the protected hour is our assumption, and Step 12 shows what more or less time would buy. Step 1 lists every input with its source.
- **Time and event:** `In-hospital_death` identifies the event; flagged deaths use the recorded `Survival` day. Live discharges use `Length_of_stay`, measured to **hospital** exit, including time after ICU discharge. Events are recorded in whole days. A death after live discharge does not become an in-hospital death. Exclude inconsistent or unknown endpoint times rather than treating them as zero. Step 3 gives mutually exclusive counts. The retained endpoint is fully observed; adding incomplete follow-up would change both CIF estimation and horizon labeling.
- **Leakage:** all candidates use only admission age and verified ICU-service indicators (`CCU`, `CSRU`, `SICU`; all zero = medical ICU). `Gender` is audit-only. No ID, outcome flag, survival time, length of stay, severity score, or aggregate physiology enters a candidate's `X`. The deliberately leaky LOS-only demonstration in Step 5 is never a candidate. Even `*_first` does not establish a measurement at admission.
- **One split:** sort unique stay IDs by a seeded hash, without using outcomes. Train 2,343; validation 781; holdout 782. Step 3 creates the split before Step 4 EDA; Step 5 documents it. No timestamp or person linkage in this extract: this is stay-disjoint, **not proven person-disjoint or temporal**. All learned preprocessing is fitted on training. The dataset is public; “sealed” means excluded from development, not access-controlled.
- **Fingerprints:** compressed source SHA-256 `8f92794cb8ecc4e61ba5aea6ab4b5d983e9aa362a15d10ba41c09b86bfb09894`; split SHA-256 `bddc290755539a7f65f86df2d279311666144c7d54a039a12b6dc92aee4e30f8`; seed `481207`. The notebook prints these. If cohort rules change, version the cohort and split rather than bypassing the guard.
- **Disclosure:** an earlier Step 3 draft displayed a pooled retained-cohort death rate that included test stays. Commit `0c4d56d` (18 Nov 2026) replaced it with a training-only comparison. No model, threshold or calibration has been evaluated on test stays.

## Walk through it together

| Steps | What runs now | What the group should be able to defend or add |
|---|---|---|
| 1–5 · Question and cohort | Clinical decision, ordered exclusion flow, training-only cohort table, risk sets, frozen split and feature list | Show why day 7 is useful **and** supported. Identify one excluded variable that would make performance look better for the wrong reason. Discuss representativeness and missing codes. |
| 6–7 · Time and competing events | Death-specific KM, net RMST, death CIF, age-group curves and log-rank, cumulative hazard and PH diagnostics, two-cause Cox reference and discharge sensitivity | Distinguish hospital death probability from instantaneous hazard and from the net KM curve; interpret the sensitivity analysis on validation, not as a new policy. |
| 8–10 · Models and uncertainty | Train-fold tuning with logistic-only standardization; tree leaves; grouped SHAP and permutation; real forest validation AUROC/AP versus 99 shuffled-training-label refits; age-only challenge, paired bootstrap and alternate fit seeds | Separate the conditional shuffled-label reference from uncertainty due to sampling new patients. A validation ranking is not proof of calibrated risk, a feasible review policy, or causality. |
| 11–13 · Trust and workload | Validation reliability plot with intervals, decision curve, threshold workload and subgroup checks | Read the top risk bin. If recalibrating, separate learning the correction from judging it. Agree costs and staffing with a stakeholder; inspect uncertainty and harms by group. Small event counts are not evidence of fairness. |
| 14–15 · Decision and handoff | Final release is **off**. A single-use evaluation path and model-card reporting fields are provided. | Freeze the complete candidate set, fitted models, calibration and rule together. Open the holdout once, report intervals and subgroup denominators, and translate mistakes into a recommendation. |

The **5% risk threshold** and Riverbend's **40 extra reviews per 100 admissions** are different quantities. The first encodes a trade-off (one early death found is worth up to 19 unnecessary reviews); the second is a staffing limit built from published admission and review-time data plus one assumed protected senior hour a day. Neither is measured hospital policy. On validation, flagging everyone at ≥5% projects to about 78 senior minutes a day on average, so the notebook proposes a capacity-limited list whose cut-off is set on training scores. That list fits on average, not every day: Step 12 simulates single days and shows the overflow a silent pilot must measure. If a rule exceeds capacity, report that it fails rather than changing it after seeing test results. An alert on someone who later dies is an event flagged, **not a death prevented**.

### Where to look in the professor's GitHub

Use the notebooks as worked examples, not as answer keys. Links point to the revision reviewed for this project.

- [01 · KM and CIF](https://github.com/IE-ML-for-Healthcare/ICU_Survival_analysis/blob/76501dedc5da0681bc3b231301a28743bc0c080a/01_ICU_Survival_analysis_KM.ipynb): §4.3 contrasts `1 − KM` with CIF; §5 compares groups. Ask what happens to someone discharged alive on day 3.
- [02 · Cox](https://github.com/IE-ML-for-Healthcare/ICU_Survival_analysis/blob/76501dedc5da0681bc3b231301a28743bc0c080a/02_ICU_Survival_analysis_CPH.ipynb): §§5.1, 6.5–6.6 connect assumptions, two-cause risks and calibration. Unlike the classroom LOS convention, our death clock follows the recorded death day. Unlike a first-48-hour score, our inputs must exist at admission.
- [03 · Fixed-horizon tree and forest](https://github.com/IE-ML-for-Healthcare/ICU_Survival_analysis/blob/76501dedc5da0681bc3b231301a28743bc0c080a/03_ICU_Survival_analysis_DT_RF.ipynb): §§7–9 cover calibration, paired uncertainty and threshold traps. Explore these on **validation**, not test.
- [04 · Tracking and explanations](https://github.com/IE-ML-for-Healthcare/ICU_Survival_analysis/blob/76501dedc5da0681bc3b231301a28743bc0c080a/04_ICU_ML_W%26B_MVP.ipynb): use the data/split versioning, shuffled-label check and reload comparison; a W&B account is not needed here.

### Final release and presentation

1. Keep `FINAL_RELEASE = False` for every practice run. Write and date the group's decision rationale before opening test outcomes. Include rejected candidates, PH remedies, calibration choice, threshold, capacity and what would make you recommend **no alert**. Extend the starter's bundle/report if you add models or recalibration.
2. When the team has frozen everything, set `FINAL_RELEASE = True` for one controlled run. Every run of Step 14 first rehearses the release on validation stays in a temporary folder, so a crash cannot use up the single evaluation; after the release, Step 14 displays the saved reports next to the validation results instead of reading the test stays again. Step 14 creates `artifacts/final_release/` exclusively, saves the policy and fitted bundle, checks reloaded validation predictions, and produces aggregate test reports. Preserve this directory, the environment, and the exact code. Reset the switch to `False`; read saved reports afterwards. If a release is interrupted, preserve it and document the incident; don't delete it to retry or retune.
3. Populate the model card from the frozen reports. The supplied `2026_AI4HC_Final_group.pdf` contains the README checklist on **p. 2**, integrated steps on **p. 3**, rubric/weights on **pp. 4–5**, and links between tasks and class notebooks on **pp. 6–7**. The supplied `.ipynb` has 15 steps despite the “14 steps” wording on p. 2. Page 2 lists a PowerPoint; prepare the final briefing separately using the same results.
4. Rehearse **18:00 of material + 2:00 buffer** within the strict 20:00. Lead and end with the recommendation. Swap sections: everyone should explain a live discharge, a rejected leakage field, the threshold versus capacity, and what evidence would change the recommendation. Translate performance into actions per 1,000 patients and senior minutes a day at Riverbend; do not reuse the prior project's threshold or base rate.
