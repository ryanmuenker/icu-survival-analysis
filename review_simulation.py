import math

import numpy as np
import pandas as pd

_MASK = 0xFFFFFFFF


def _random_stream(seed):
    state = seed & _MASK

    def draw():
        nonlocal state
        state = (state + 0x6D2B79F5) & _MASK
        t = ((state ^ (state >> 15)) * (state | 1)) & _MASK
        t = ((t + (((t ^ (t >> 7)) * (t | 61)) & _MASK)) & _MASK) ^ t
        return (t ^ (t >> 14)) / 4294967296

    return draw


def _poisson(draw, mean):
    if mean <= 0:
        return 0
    limit, count, product = math.exp(-mean), 0, draw()
    while product > limit:
        count += 1
        product *= draw()
    return count


def simulate_review_days(risk, outcome, *, rule, cutoff, admissions_per_day, minutes_per_review,
                         senior_minutes_weekday, senior_minutes_weekend, weekend_admission_factor, tradeoff,
                         days, seed, groups=None):
    if rule not in ("threshold", "top-k"):
        raise ValueError("rule must be 'threshold' or 'top-k'.")
    risk = np.asarray(risk, dtype=float)
    outcome = np.asarray(outcome, dtype=bool)
    groups = {name: np.asarray(labels) for name, labels in (groups or {}).items()}
    slots_by_day = [math.floor(senior_minutes_weekday / minutes_per_review)] * 5 + \
                   [math.floor(senior_minutes_weekend / minutes_per_review)] * 2
    draw = _random_stream(seed)
    totals = dict.fromkeys(("admissions", "deaths", "flagged", "flagged_deaths", "reviewed", "reviewed_deaths",
                            "days_over", "slots"), 0)
    group_totals = {(name, label): [0, 0, 0] for name, labels in groups.items() for label in np.unique(labels)}
    for day in range(days):
        weekend = day % 7 >= 5
        slots = slots_by_day[day % 7]
        mean = admissions_per_day * (weekend_admission_factor if weekend else 1.0)
        picks = [math.floor(draw() * len(risk)) for _ in range(_poisson(draw, mean))]
        ranked = sorted(range(len(picks)), key=lambda position: (-risk[picks[position]], position))
        if rule == "threshold":
            flagged = [position for position in ranked if risk[picks[position]] >= cutoff]
        else:
            flagged = ranked[:slots]
        reviewed = set(flagged[:slots])
        flagged_set = set(flagged)
        totals["admissions"] += len(picks)
        totals["slots"] += slots
        totals["flagged"] += len(flagged)
        totals["reviewed"] += len(reviewed)
        totals["days_over"] += len(flagged) > slots
        for position, index in enumerate(picks):
            died = bool(outcome[index])
            totals["deaths"] += died
            totals["flagged_deaths"] += died and position in flagged_set
            totals["reviewed_deaths"] += died and position in reviewed
            for name, labels in groups.items():
                counts = group_totals[(name, labels[index])]
                counts[0] += 1
                counts[1] += died
                counts[2] += died and position in reviewed
    admissions, deaths = totals["admissions"], totals["deaths"]
    reviewed, reviewed_deaths = totals["reviewed"], totals["reviewed_deaths"]
    odds = tradeoff / (1 - tradeoff)
    per_1000 = 1000 / admissions if admissions else np.nan
    summary = pd.Series({
        "simulated days": days,
        "admissions per day": admissions / days,
        "review slots per day": totals["slots"] / days,
        "flags per day": totals["flagged"] / days,
        "reviews per day": reviewed / days,
        "senior minutes used per day": reviewed * minutes_per_review / days,
        "days with more flags than slots": totals["days_over"] / days,
        "flags not reviewed within 24 h": (totals["flagged"] - reviewed) / totals["flagged"] if totals["flagged"]
                                          else 0.0,
        "deaths per 1,000 stays": deaths * per_1000,
        "deaths flagged per 1,000 stays": totals["flagged_deaths"] * per_1000,
        "deaths reviewed within 24 h per 1,000 stays": reviewed_deaths * per_1000,
        "deaths without an extra review per 1,000 stays": (deaths - reviewed_deaths) * per_1000,
        "unnecessary reviews per 1,000 stays": (reviewed - reviewed_deaths) * per_1000,
        "share of deaths reviewed within 24 h": reviewed_deaths / deaths if deaths else np.nan,
        "net benefit of reviews": (reviewed_deaths - odds * (reviewed - reviewed_deaths)) / admissions
                                  if admissions else np.nan,
        "net benefit of reviewing everyone": (deaths - odds * (admissions - deaths)) / admissions
                                             if admissions else np.nan,
    })
    by_group = pd.DataFrame(
        [(name, label, stays, died, seen, seen / died if died else np.nan)
         for (name, label), (stays, died, seen) in group_totals.items()],
        columns=["grouping", "group", "simulated stays", "simulated deaths", "deaths reviewed within 24 h",
                 "share of deaths reviewed within 24 h"]).set_index(["grouping", "group"])
    return summary, by_group
