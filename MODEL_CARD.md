# Model card: an extra ICU chart review by day-7 in-hospital death risk

**Decision today: do not use this score for live care.** This is a development workbook for a class, written for **Riverbend University Hospital**, a hypothetical hospital modelled on BIDMC, Boston. On validation, the 5% rule asked for more reviews than Riverbend's one protected senior hour a day allows; a capacity-limited list fits and is proposed for a silent pilot (Step 12). The test set has not been evaluated. A final recommendation requires a locked evaluation and a cohort that matches the intended setting.

| Field | Development record |
|---|---|
| Version and last run | Development v0.2 (Riverbend scenario, PRs #1–#11). Last development update: 2026-12-02. Final test evaluation: not run (`FINAL_RELEASE = False`). |
| Ownership and contact | AI for Healthcare Group 2 (Leen, Angel, Ryan, William, Lea). Designate a maintainer and monitored contact address before any handoff. No clinical service has accepted ownership. |
| Notebook and saved model | `icu_review.ipynb`; no final model released. Step 14 will save `artifacts/final_release/fitted.joblib` alongside the policy and results. |
| Data, split and software | Source SHA-256 `8f92794cb8ecc4e61ba5aea6ab4b5d983e9aa362a15d10ba41c09b86bfb09894`; split SHA-256 `bddc290755539a7f65f86df2d279311666144c7d54a039a12b6dc92aee4e30f8` (Steps 3, 5). Versions: `environment.yml`; full Apple Silicon lock: `environment-osx-arm64.lock`. |

## 1. Model details

At ICU admission, the reference model estimates two rates: dying in hospital and being discharged alive. It combines them to estimate the chance of dying **in this hospital stay by day 7**. Development compares it with logistic regression, a decision tree, a random forest and a constant training-average forecast. The fitted candidates use age and ICU service at admission; none uses later labs, severity scores, length of stay or whether a death date is recorded. The classifiers are tuned within training folds. No model or cutoff has been selected for clinical use, and no recalibration is fitted. **Sources: Steps 2, 5, 7–10.**

## 2. Intended use and human oversight

The proposed user is Riverbend's ICU clinical lead deciding whether an **additional senior chart review** merits further study. A clinician can override any suggestion; every patient continues to receive usual care. **Out of scope:** treatment orders, refusing a review or ICU bed, predicting deaths after discharge, pediatric care, and use in another unit or all new admissions without new validation. **Source: Step 1.**

## 3. Data, privacy and sampling

Historical, de-identified [PhysioNet Challenge 2012 Set A](https://physionet.org/content/challenge-2012/1.0.0/); public under ODC Attribution v1.0. Analysis uses the course's fixed extract; admission calendar dates are not supplied. Of 4,000 stays, the ordered rules excluded 6 for age, 61 for unknown or too-short hospital duration, 26 for inconsistent death times and 1 for conflicting live-discharge timing. Of 3,906 eligible stays, 2,343 train, 781 validate and 782 are held out. These are counts, not performance estimates. Disclosure: an earlier development draft displayed a pooled death rate that included held-out stays; it was replaced by a training-only comparison (commit `0c4d56d`), and no model, threshold or calibration was evaluated on held-out stays. No outcome-based oversampling. The split is by **stay**; repeat people cannot be identified. Report day-7 prevalence for each evaluated split, with denominator; do not inspect held-out outcomes to complete this draft. **Sources: Steps 3–5 and the generated split manifest.**

## 4. Performance and uncertainty

**No test estimates exist yet.** A good ranking does not guarantee useful probabilities. Populate this section from the frozen release, not from a validation figure or the professor's example. Give the horizon, test n, number of deaths, estimate and 95% interval; report paired differences on the same stays.

| Question for the lead | Evidence to carry into the final card |
|---|---|
| Are higher-risk stays ranked ahead of lower-risk stays? | AUROC and average precision alongside event prevalence; compare Cox, logistic and any added candidate. For Cox, the C-index over the stay and AUROC, AUPRC and Brier at days 7 and 30. |
| Are probabilities closer to the truth than the average forecast? | Brier error and skill versus the training-average forecast. |
| Do the highest scores overstate or understate risk? | Predicted versus observed risk in the top bin, n, events and observed-rate interval. |

**Sources: Steps 10–11 for development; Step 14 `metrics.csv`, `survival.csv` and `calibration.csv` for final reporting.** Bootstrap intervals describe variation from resampling evaluated stays, not all uncertainty about new hospitals or refitting.

## 5. Fairness and subgroups

Check age below 65 versus 65 and older, recorded gender including unknown, and ICU service. State, by group, n, deaths, observed versus predicted risk, sensitivity with its interval, within-group AUROC where there are at least 10 deaths and 10 survivors, and flags per 100. Flag fewer than 10 events as **too few to judge**; zero observed events does not prove safety. Investigate service mix and missingness before suggesting any policy change. No test subgroup claim yet. **Sources: Steps 13–14, `subgroups.csv`.**

## 6. Decision threshold and workload

Riverbend admits about 9.9 adults a day to its ICUs; with 15 minutes per extra review and one protected senior hour a day it can take **40 extra reviews per 100 admissions on average**. Admission volume and review time come from published data; the protected hour is an assumption the ICU lead must confirm. The proposed rule flags admissions at or above a cut-off set on training scores so that about 40 in 100 are flagged, and judges it at a **5% trade-off** (one early death found is worth up to 19 unnecessary reviews). On validation the 5% rule itself projected to about 78 senior minutes a day. The proposed list fits on average, not every day: in a Step 12 simulation of single days it overflows on about a third of days, overflow goes to usual care, and about 18% of flags miss the 24-hour review target. Before release agree what overflow means. At the frozen rule report flags per 1,000 evaluated stays, deaths among flagged stays, flags on stays without an early death and deaths not flagged, and net benefit if every flag were reviewed against reviewing everyone and no one, with paired 95% intervals for both differences, read by the rule fixed before release in the Step 12 decision record. The held-out stays have no admission dates, so they count flags, not completed reviews, and cannot show whether the list fits each day; only a silent pilot can. On validation, the list's edge over reviewing everyone is not established (0.0108; 95% interval −0.0013 to 0.0209). An event flagged is **not** a death prevented. **Sources: Steps 1, 2, 12, 14; `workload.csv`, `decision.csv`.**

## 7. Limitations and risks

The source excluded ICU stays under 48 hours. That fact is unknown at admission, so this is not evidence for scoring every arrival. Death day and hospital-exit day are not always equal; integer-day timing and exclusion of inconsistent records can change who counts as an early death. Service can reflect referral patterns rather than illness biology. The discharge model's constant-effect assumption needs investigation; incorrect discharge rates can distort the predicted chance of death even when the death model ranks well. Historical associations cannot show that an extra review helps. False alerts divert clinicians; missed alerts must never block usual escalation. **Sources: Steps 3, 6–7, 9 and 12–14.**

**Tree benchmark:** The tree predicted zero risk for 136 validation stays (110 in cardiac surgery recovery and 26 younger surgical-ICU stays); three of those patients died in hospital by day 7, two of them in cardiac surgery recovery. Zero means no deaths were observed in the corresponding training leaves, not that a patient is safe. Any positive tree-score cutoff would miss all three. The tree is reported for comparison, not as a rule to withhold review. **Source: Step 8, validation leaf table.**

## 8. Monitoring and maintenance

If development warrants further study, seek approval for **silent** validation on consecutive local admissions with timestamps and patient linkage. A clinical lead and named model owner should track missing admission fields, service mix, day-7 death rate, calibration, missed events by group, flags a day, days with more flags than review slots, and flags that would not be reviewed within 24 hours. Compare the cut-off rule with a daily queue of the highest scores. If overflow exceeds what the lead accepts, top-bin risks repeatedly disagree with observations, or a documentation change breaks predictor timing, pause the study and investigate before retraining. No automated recalibration or live alert rollout. **Sources: Steps 12–15.**

Structure adapted from the supplied course model card, based on Mitchell et al. (2019), Sendak et al. (2020) and the CHAI Applied Model Card (2024 draft).
