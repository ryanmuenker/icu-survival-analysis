# Riverbend University Hospital : 5-Presenter Playbook & Repo Audit

**Presentation files (both identical, 13 main slides + 4 quiet appendix slides):**
- Editable PowerPoint (with speaker notes): `presentation/riverbend_icu_briefing.pptx`
- Interactive Browser / Print-to-PDF Deck (press `N` for notes, `T` for 20-min timer, `Ctrl+P` for PDF): `presentation/riverbend_icu_briefing.html`

---

## 1. Storyline & 5-Presenter Division (13 Main Slides · Max 3 per Person · Strict 20:00)

**Core rule:** Deliver in plain hospital language for **Riverbend University Hospital's ICU Clinical Lead**. Lead and end with the exact same recommendation. Professor Ivan already has the repository for deep code checks : our job is to prove we understand **what the hospital should actually do, under what assumptions, and where the limits lie**.

| Presenter | Slides | Count | Target Time | Act / What You Own | Handoff Line to Next Presenter |
|---|---|---:|---:|---|---|
| **Presenter 1** | **Slides 1–3** | **3** | **3:10** | **The Ask, Up-Front Verdict, Riverbend Budget & Data Caveat** | *"Now that you know our budget and who is missing at the door, how did we build an honest score without peeking at the future?"* |
| **Presenter 2** | **Slides 4–6** | **3** | **3:30** | **No Leakage, Competing Exits (`CIF` vs `1−KM`), Risk Drivers & Why Simple Won** | *"So our score is honest and transparent, but modest. What does it actually buy Riverbend inside one protected senior hour a day?"* |
| **Presenter 3** | **Slides 7–9** | **3** | **3:35** | **Per-1,000 Policy Cost, The Daily Overflow Plot Twist & Budget Sweet Spot** | *"We know the time cost and the overflow trap. Before Riverbend spends a single senior hour, who could this rule leave behind : and what could go wrong?"* |
| **Presenter 4** | **Slides 10–11** | **2** | **2:35** | **Subgroup Blind Spots (`<65`, Women, MICU, CSRU) & Hospital Pros / Cons / Guardrails** | *"Putting it all together: what is the exact sequence of gates Riverbend should approve tomorrow, and what would make us stop?"* |
| **Presenter 5** | **Slides 12–13** | **2** | **2:35** | **3-Gate Roadmap (Correct Order!), Governance, Pause Triggers & Q&A Moderation** | Opens Q&A; routes survival/Cox → **P2**, budget/overflow → **P3**, fairness/policy → **P4**, cohort/governance → **P1/P5**. |
| **Q&A Buffer** | *In-between + End + B1–B3* | *(4 appendix)* | **4:35** | **Interactive questions during & after talk (Total = 20:00)** | Keep the 4 Appendix slides one click away : do not present them unless asked. |

> **Rehearsal rule (from README):** Swap sections once in practice so **every member** can answer four essentials: (1) what a live discharge does to risk, (2) why length of stay is leakage, (3) why a 5% threshold ≠ staffing capacity, and (4) what evidence would flip our recommendation to *"no alert"*.

---

## 2. Word-for-Word Spoken Script (Matches Speaker Notes in PPTX & HTML)

Total speaking time: ~15:00 at a natural pace (~135 wpm), leaving ~5:00 inside 20:00 for pauses, handoffs, and questions.

### Person 1 (Slides 1-3, ~3:10)

[Slide 1 | 0:00 to 0:50]

Good afternoon. Today we are advising Riverbend University Hospital's ICU leadership on one practical question: when a new adult arrives in the ICU, can admission facts alone pick which charts deserve a second look from a senior doctor?

[Point to the recommendation box]
Here is our answer up front. Do not turn on live alerts today. First, we run one locked check on our sealed historical test set. Only if that holds, we recommend a silent shadow pilot inside one protected senior hour a day, testing a Daily Top-4 Queue side by side against a fixed cutoff.

In a silent pilot, scores are logged invisibly, so routine care never changes. And remember: a flagged death is a chart reviewed, never a life proven saved.

---

[Slide 2 | 0:50 to 2:00]

Before judging any model, we have to ask how many extra charts Riverbend's senior doctors can actually read.

[Point to the boxes on the left]
We modelled Riverbend on Beth Israel Deaconess Medical Center in Boston, where our data come from: 9.9 adult ICU admissions a day. Time-motion studies show reading a new ICU chart takes about nine minutes, plus five minutes to document and talk to the team, so fifteen minutes per review. Intensivists are already fully loaded, so Riverbend would need to protect sixty senior minutes a day. That buys four extra reviews a day, or forty per hundred admissions.

[Point to the top-right box and table]
A flag only triggers a senior chart read, with a target of twenty-four hours; routine care never stops. Volume, read time, and workload limits are published facts. The sixty-minute budget and five percent trade-off, valuing one early death like nineteen extra reviews, are assumptions Riverbend's lead must confirm.

---

[Slide 3 | 2:00 to 3:10]

Here is who is in our data, and who is missing.

[Point to the funnel on the left]
From 4,000 historical ICU stays from 2001 to 2007, we excluded 94 records for patients under eighteen or inconsistent timing. That leaves 3,906 adult stays, split once blind to outcomes: 2,343 to train, 781 to validate, and 782 sealed for one final test.

[Point to the three cards on the right]
Three limits matter at the door. First, the database excluded stays shorter than forty-eight hours, roughly half of all ICU arrivals. Since clinicians do not know stay length at admission, we must validate locally on all arrivals. Second, the data are from 2001 to 2007, so local recalibration is needed. Third, our 782 test stays remain locked; we disclose transparently that an early draft printed a pooled rate including test stays, fixed in November, and zero models ever touched test.

Next, how did we build an honest score without peeking at the future?

---

### Person 2 (Slides 4-6, ~3:30)

[Slide 4 | 3:10 to 4:15]

An admission score is only honest if it uses facts truly known at minute zero.

[Point to the two cards on the right]
We selected age and ICU unit as predictors; recorded gender was reserved for auditing and never enters the score. Everything measured later stays out: length of stay, labs, vitals, and severity scores like SAPS and SOFA, which are scored over the first 24 to 48 hours.

[Point to the bar chart on the left]
Look at the orange bar to see why this matters. A cheating model using only length of stay jumps from 0.654 to 0.785, where 0.50 is a coin flip. Even a clean random split cannot fix leakage because both halves hold finished charts. The lower teal score is the honest one you can actually run.

---

[Slide 5 | 4:15 to 5:25]

Next, how we calculate mortality risk matters just as much as our inputs, because most ICU patients go home alive.

[Point to the left panel]
Every stay ends one of two ways: in-hospital death or live discharge. By day seven, 6.3 percent of training patients die in hospital while 29 percent are already home. By day thirty, 80 percent go home alive. Leaving alive ends the chance of dying in hospital; we call that a competing event.

[Point to the right panel]
Now look at the dashed orange line, one minus Kaplan-Meier. That common shortcut treats discharged patients as missing, pretending they could still die in hospital. By day thirty it claims 27.4 percent mortality, more than double the real 12.9 percent.

[Point to the bottom banner]
Planning senior staffing on naive math would more than double perceived risk, which is why our model tracks both dying and going home together.

---

[Slide 6 | 5:25 to 6:40]

So what drives the score, and which model should Riverbend keep?

[Point to the top-left plot]
Two patterns stand out. Each extra ten years of age goes with a 1.30 times higher daily death rate among hospitalized patients; a speed ratio, not a thirty percent probability or a cause. Cardiac surgery recovery has roughly one quarter the daily death rate of medical ICU, reflecting planned surgery versus acute illness.

[Point to the bottom-left plot]
All four models rank similarly on validation, around 0.65 to 0.67, sorting a patient who dies ahead of one who does not about two times in three. Random forest's 0.014 edge crosses zero, so complexity did not earn its keep.

[Point to the three cards on the right]
We keep simple Cox because it handles discharge directly, whereas the decision tree called 136 patients exact zero percent risk and three of them died. On calibration, Cox is right on average at 6.0 versus 5.4 percent, high in the top fifth at 11.8 versus 7.1, and recalibration did not help. Use it to rank charts, not quote exact odds.

Now let us see what this modest score buys inside one senior hour a day.

---

### Person 3 (Slides 7-9, ~3:35)

[Slide 7 | 6:40 to 7:55]

Let us put performance in Riverbend's real units: per thousand eligible stays, those lasting at least 48 hours, about six and a half months of Riverbend admissions, where roughly 54 patients die in week one.

[Point to the table on the left and the bars on the right]
Reviewing everyone takes 149 minutes a day, impossible. Option A, flagging at five percent risk, catches 41 early deaths and misses 13, but demands 524 flags per thousand, or 78 senior minutes a day against our 60-minute budget. Not feasible as specified.

Look at Option B in teal. Freezing a 6.74 percent cutoff from training scores asks for 385 flags per thousand, 57 minutes a day on average. It flags 33.3 of the 53.8 early deaths, 62 percent, misses 20.5, and enriches risk 1.6 times over average. If every flag were reviewed, its net benefit beats reviewing no one clearly, though its edge over reviewing everyone still spans zero on validation, another reason not to deploy live today.

[Point to the dark card at bottom right]
Remember too: these historical counts measure flags, not completed reviews, alongside 352 unnecessary flags, and a flagged death is never a life proven saved.

---

[Slide 8 | 7:55 to 9:15]

Option B fits 57 minutes on average, and most teams stop there. We stress-tested real days, and averages lie.

[Point to the orange bars and top-right card]
Arrivals come in waves. Across 3,650 simulated Riverbend days at 9.9 arrivals and four senior slots a day, Option B overflows on 34 percent of days, one in every three days. Overflow drops back to usual care, leaving 18 percent of flagged charts unreviewed within twenty-four hours. Projected early deaths reviewed fall from 33 to 27 of 54, just half, and under-65 capture drops to 15 percent.

[Point to the teal bars and bottom-right card]
Inside the exact same sixty minutes, a Daily Top-4 Queue avoids that by design: rank each day's admissions and review the top four. It cannot overflow because it never picks more than four charts, which says nothing yet about real turnaround. Projected reviewed deaths rise to 31 of 54, 58 percent, and under-65 capture doubles to 31 percent, with the same net benefit though more reviews on quiet days.

Because our dataset lacks calendar dates, the sealed test checks Option B while the silent pilot must test both rules side by side on real waves and real weekend staffing.

---

[Slide 9 | 9:15 to 10:15]

Hospital management will naturally ask: what if we protect less than an hour, or more?

[Point to the curve on the left]
This curve tracks net benefit, assuming every flag is reviewed, from under twenty senior minutes a day all the way to reviewing everyone at 149 minutes.

[Point to the first points on the left]
At the five percent trade-off, the tested Cox lists at about sixteen and twenty-two minutes fell below reviewing everyone; the thirty-minute list was the first tested to exceed it. Budgets in between were not tested, so thirty minutes is not a proven minimum.

[Point to the teal sweet spot at 60 minutes]
Value climbs steeply to our sixty-minute budget and then flattens; spending 78 minutes under Option A buys almost no extra net benefit.

[Point to the bottom-right card]
Keep in mind these minutes assume unseen stays under forty-eight hours flag at the same rate, which only a silent pilot can verify.

Now let us check who this rule misses and what policy risks Riverbend must weigh.

---

### Person 4 (Slides 10-11, ~2:35)

[Slide 10 | 10:15 to 11:35]

Before spending a single senior hour, we have to see who slips through.

[Point to the top two bars]
Shrinking the list to fit one hour hits younger patients hardest. Option B flags 88 percent of early deaths aged sixty-five and over, 22 of 25, but only 24 percent under sixty-five, just 4 of 17. Because age is one of only two predictors, far fewer younger patients clear the cutoff, and daily overflow drops them to 15 percent, whereas the Daily Top-4 Queue doubles that to 31 percent.

[Point to the lower bars and middle card]
Two more blind spots stand out. Inside the Medical ICU, where nearly half of all deaths happen, the score reduces to age alone and ranks at a coin flip, AUROC 0.48. Women are flagged slightly more than men yet have lower capture, 50 versus 71 percent, with overlapping intervals. And cardiac surgery has zero patients flagged and only two deaths.

[Point to the bottom-right card]
Under ten deaths means too few to judge, never safe and never proven fair. We never tune noisy group cutoffs; usual escalation stays universal, and the silent pilot must audit missed younger, female, and medical-ICU deaths directly.

---

[Slide 11 | 11:35 to 12:50]

Putting the hospital picture together, here are the pros, cons, and guardrails for Riverbend.

[Point across the top three cards]
The pros are clear: a structured daily second look inside one capped hour, 1.6 times enrichment over random picks, and zero overflow as a Daily Top-4 Queue.

The cons are just as real: 290 to 369 unnecessary reviews per thousand admissions, 23 to 27 early deaths still unreviewed, weak ranking inside the Medical ICU, and alert-fatigue risk, where ICU studies report 49 to 96 percent override rates.

That requires three hard guardrails. The sixty-minute senior hour must be funded and protected, never piled onto 1-to-14 capped intensivists. Overflow always routes to usual care. And the score never orders treatment, denies a bed, or blocks a clinician's review.

[Point to the stakeholder table]
In short, the ICU lead manages one daily list, senior doctors stay inside one protected hour, patients keep full usual care, and management funds roughly 365 hours a year with strict stop gates.

So what exact sequence of gates should Riverbend approve next?

---

### Person 5 (Slides 12-13, ~2:35)

[Slide 12 | 12:50 to 14:10]

Moving safely from a retrospective study to a hospital decision takes three strict gates, in the right order.

[Point to Gate 1 on the left]
Gate one happens right now, before asking Riverbend for any staff time. We sign off Cox CIF, Option B, and our pre-set test reading rule, then open the 782 sealed test stays once. We never retune on test. If net benefit drops to or below reviewing everyone or no one, we stop and recommend no alert; if intervals span zero, a silent pilot only proceeds if we accept that uncertainty explicitly.

[Point to Gate 2 in the middle]
If Gate one supports moving ahead, we run Gate two: a silent shadow pilot sized for roughly 150 days to observe around 40 early deaths, or up to a year for tight precision. Every consecutive arrival, including short stays under forty-eight hours, is scored invisibly, comparing Option B against the Daily Top-4 Queue on real overflow, weekends, calibration, and subgroup misses.

[Point to Gate 3 on the right]
Gate three is leadership's call: go live only inside a funded sixty-minute hour if pilot targets pass. If admission-only data stay too thin, upgrade to twenty-four or forty-eight hours with timestamped labs and vitals.

[Slide 13 | 14:10 to 15:25]

To close on the exact recommendation we opened with: keep this score out of live care today, and earn trust silently first.

[Point across the three columns]
We ask Riverbend's leadership for three actions. Confirm whether sixty protected senior minutes a day is realistic and name a Clinical Lead. Review our once-opened sealed test report from Gate one. And if it supports moving ahead, approve a silent shadow pilot testing the Daily Top-4 Queue against Option B, auditing younger patients, women, and Medical ICU stays.

Our hard boundaries never bend: no live flags before local proof, never deny care or reviews from a score, and never claim retrospective flags save lives. And pause immediately if overflow spikes, top-bin predictions drift from reality, input fields break, or subgroup misses widen.

[Point to the bottom banner]
This is a tool to focus senior clinicians' time, never a replacement for their judgment. Thank you, and we are happy to take your questions.

## 3. Eight "Never Say" Rules (Instant Grade Protectors)

1. **NEVER say** *"the model saves 33 lives."* → Say: *"flags 33 early deaths for a second chart look : not deaths prevented."*
2. **NEVER say** *"HR 1.30 means 30% higher chance of dying."* → Say: *"30% higher daily death rate among patients still hospitalized : an association, not probability or cause."*
3. **NEVER say** *"1 − KM is the mortality risk."* → Say: *"naive 1 − KM ignores live discharge and overstates day-30 risk 2.1× (27.4% vs 12.9%)."*
4. **NEVER say** *"the model is fair"* or *"CSRU is safe."* → Say: *"groups under 10 deaths are too few to judge; wide intervals screen for harm, never prove equity."*
5. **NEVER say** *"Random Forest is better."* → Say: *"+0.014 AUROC (CI −0.028 to +0.053) crosses zero : no proven winner."*
6. **NEVER say** *"the test set was never exposed."* → Disclose cleanly: *"an early Step 3 draft printed a pooled rate including test stays (fixed Nov 18); zero models or thresholds ever touched test."*
7. **NEVER say** *"open the sealed test after the silent pilot."* → Retrospective Gate 1 (sealed test) ALWAYS precedes prospective Gate 2 (silent hospital pilot).
8. **NEVER quote** unverified 48-hour physiology AUROCs or class-notebook example metrics.

---

## 4. Twelve Likely Questions from Professor Ivan (2-Sentence Answers)

1. **Why is your AUROC only 0.66?** Because we strictly blocked future information (labs, vitals, LOS) that does not exist at ICU admission; peeking at LOS fakes 0.79–0.85. The modest ceiling is itself the clinical finding: age and ICU unit alone carry limited power.
2. **Your data exclude stays `<48h`, yet you project onto all 9.9 daily arrivals : isn't that inconsistent?** Yes, that's our #1 selection caveat: at admission you don't know who will stay 48 hours, so our staffing projection explicitly assumes unseen short stays are flagged at the same rate. That is exactly why Gate 2 is a silent pilot on *all consecutive* Riverbend admissions before spending senior hours.
3. **Why did you switch capacity from 10/100 to 40/100?** The starter's 10/100 had no hospital source; modelling Riverbend on BIDMC (9.9 admissions/day, 15 min/review, 1 protected senior hour = 4 reviews/day) derives 40/100 transparently. At the 5% trade-off, the tested Cox lists at ~16 and ~22 minutes fell below review-all; the ~30-minute list was the first tested to exceed it (budgets in between were not tested).
4. **If the Daily Top-4 Queue beats Option B on overflow and `<65` capture, why freeze Option B for the sealed test?** Because PhysioNet Set A has no admission calendar dates, so you cannot construct real hospital days to test a daily queue on the holdout. We freeze Option B's static cutoff (`6.74%`) for the sealed test and shadow-test both rules side by side in the silent pilot.
5. **What hidden assumptions sit inside your daily simulator (`review_simulation.py`)?** Two key ones: once-daily batching (ranking a full day's arrivals during one daily review hour, rather than first-come-first-served) and equal 60-minute weekend staffing. If weekends have lighter coverage, real overflow will exceed 34%.
6. **Why did `33 + 20` not equal `54` in an earlier draft?** Rounding: on validation (n=781, 42 deaths = 53.8/1,000), Option B flags 26 deaths (`33.3/1,000`) and misses 16 (`20.5/1,000`); `33.3 + 20.5 = 53.8 ≈ 54`. Showing 1 decimal keeps the arithmetic transparent.
7. **The discharge Cox model failed proportional hazards : why didn't you replace it?** We tested both remedies in Step 7 (early-only ≤7d fit and service-stratified discharge Cox): neither moved individual Day-7 death risks by more than 0.12 percentage points on average (max 0.26 pp), with Brier 0.0505 vs 0.0506. We kept the simpler model for Day-7 and would revisit for a Day-30 horizon.
8. **Why didn't you recalibrate when the top fifth predicted 11.8% vs 7.1% observed?** With only 11 deaths in the top fifth, the 95% CI (4.0–12.3%) still contains 11.8%, and the 4th quintile did the opposite (7.8% vs 10.3%). Across 5-fold cross-fitted intercept, Platt, and isotonic checks, none improved Brier beyond noise (≤0.0002), and isotonic degraded AUROC (0.657 → 0.626).
9. **Inside Medical ICU your AUROC is 0.48 : doesn't that break the model?** It exposes the real weakness of having only two predictors: once ICU unit is fixed to MICU, the score reduces to age alone, which barely separates MICU deaths (CI 0.35–0.62). That's a primary reason we recommend a silent pilot and highlight a 24–48h physiology model as the smarter upgrade path.
10. **Why not add SAPS-I or SOFA?** They are calculated over the first 24–48 hours, so they do not exist at admission and would leak future information into an admission score. They belong in the 24–48 hour upgrade path, not in this score.
11. **Could you add separate cutoffs for under-65s or women to fix the sensitivity gaps?** No : tuning separate cutoffs on 17–18 deaths would overfit noise and create unstable care rules. Instead we keep universal usual escalation, test the Daily Top-4 Queue (which doubles under-65 capture from 15% to 31%), and audit missed charts directly.
12. **Have you opened the sealed test set yet?** Not yet (`FINAL_RELEASE = False`) : we intentionally kept it sealed until all five members sign off the Riverbend policy in `open_decisions.md`, so the single holdout run is 100% locked and honest.

---

## 5. Live Q&A Tool (`review_desk/index.html`) & Remaining Pre-Submission Gate

### Live Interactive Companion for Q&A: Riverbend Review Desk
Open `review_desk/index.html` in a browser tab before presenting (works 100% offline, mirrors `review_simulation.py` identically). If Professor Ivan asks *"what if weekends only have 30 minutes?"*, *"how long must the silent pilot run?"*, or *"what does 15 extra minutes buy?"*, you can show the exact answer live across five tabs:
- **Review desk:** live daily overflow & flags-per-day histogram (drag slots with mouse or arrow keys).
- **Next 15 minutes:** marginal deaths reviewed per 1,000 for each extra 15-minute block.
- **Who loses:** compares early-death review share across age, ICU type, and gender between two budgets.
- **Silent pilot:** compares the same senior hour with and without the score. Over a 150-day pilot, ~16 patients who went on to die by day 7 get a senior review with the score, against ~11 with charts picked without it (about 18 more a year); showing that gain needs ~293 days of silent logging (80% power). Hover a day to show that day's ranked list and who died.
- **Resources:** what-if cost sheet and chart. One protected hour costs ~$84,000 a year (~$73 a review) and reaches ~118 reviewed patients a year who die in hospital (~49 by day 7). The default is deliberately optimistic: if reviews prevented 13% of those deaths (the fall seen with rapid response teams), that is ~15 deaths averted a year, worth ~$4.6–6.9M at $100,000–150,000 per healthy life-year; at 3.1%, the share of hospital deaths judged preventable, ~4 a year. Break-even is one death every 4–5 years. In cash alone it is a cost unless reviews shorten ICU stays. Say "could, if", never "saves".

### Status After PRs #1-#12 Merged on `main` (3 Dec 2026)

| Priority | Item | Current Status |
|---|---|---|
| **DONE** | PRs #1-#11 merged into `main` (Riverbend 40/100, `review_simulation.py`, `review_desk/`, PR #11 stratified PH fix & paired decision intervals) | Merged on `main` (`0408362`) |
| **DONE** | PR #12: synced `open_decisions.md`, `MODEL_CARD.md`, `icu_review.ipynb` & added `presentation/` | Merged on `main` (`ab16dd8`) |
| **DONE** | Number audit of the deck against a fresh notebook run (under-65 overflow capture 15%, SAPS/SOFA claim removed, slide 9 sweep redrawn with every tested budget, appendix placeholders filled) | This change |
| **REQUIRED BEFORE SUBMISSION** | **Final 5-member sign-off & single Step 14 test release (`FINAL_RELEASE = True` once).** Leen, William, and Lea confirm the Riverbend rule & PR #11 test-interval reading rule in `open_decisions.md`, then one member runs `FINAL_RELEASE = True` once, resets to `False`, commits `artifacts/final_release/`, populates Step 14 + `MODEL_CARD.md` §§4-6 + `README.md` results, and saves `icu_review.ipynb` **with outputs**. | Pending full 5-member sign-off |
| **NOTE** | If Step 14 runs on Linux/Windows instead of Apple Silicon, export `conda list --explicit --sha256` as a separate platform lockfile. | Check at release time |
