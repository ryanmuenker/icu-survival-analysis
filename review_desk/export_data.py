import json
import sys
from pathlib import Path

import numpy as np
from lifelines import CoxPHFitter
from sklearn.impute import SimpleImputer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from utils import HORIZON_DAYS, SPLIT_SEED, cox_death_risk, model_features, prepare_development

OUTPUT = Path(__file__).with_name("data.js")
ICU_STAYS_2001_2007 = 25_328


def coded(labels):
    names = sorted(set(labels))
    return {"labels": names, "codes": [names.index(label) for label in labels]}


def main():
    dev = prepare_development()
    train, val = dev.train, dev.validation
    pre = SimpleImputer(strategy="median").set_output(transform="pandas")
    xt, xv = pre.fit_transform(model_features(train)), pre.transform(model_features(val))
    cox_data = xt.assign(time=train.time_days, died=train.event_type.eq(1), discharged=train.event_type.eq(2))
    models = {event: CoxPHFitter().fit(cox_data[[*xt.columns, "time", event]], "time", event)
              for event in ("died", "discharged")}
    service = np.select([val.CCU.eq(1), val.CSRU.eq(1), val.SICU.eq(1)],
                        ["Coronary care", "Cardiac surgery recovery", "Surgical ICU"], "Medical ICU")
    data = {
        "provenance": {
            "split": "validation",
            "splitSha256": dev.manifest_sha256,
            "model": "Cox CIF: two cause-specific Cox models (death, live discharge) on age and ICU type",
            "horizonDays": HORIZON_DAYS,
        },
        "validation": {
            "risk": [round(float(value), 6) for value in cox_death_risk(models, xv, HORIZON_DAYS)],
            "died": val.death_by_day7.astype(int).tolist(),
            "diedInHospital": val.event_type.eq(1).astype(int).tolist(),
            "groups": {
                "Age band": coded(np.where(val.Age < 65, "Under 65", "65 and over").tolist()),
                "ICU type": coded(service.tolist()),
                "Recorded gender": coded(val.Gender.map({0: "Female", 1: "Male"}).fillna("Unknown").tolist()),
            },
        },
        "trainingRisk": sorted(round(float(value), 6) for value in cox_death_risk(models, xt, HORIZON_DAYS)),
        "defaults": {
            "admissionsPerDay": round(ICU_STAYS_2001_2007 / (7 * 365.25), 4),
            "weekendAdmissionPercent": 100,
            "seniorMinutesWeekday": 60,
            "seniorMinutesWeekend": 60,
            "minutesPerReview": 15,
            "rule": "capacity",
            "thresholdPercent": 5,
            "unnecessaryReviewsPerDeath": 19,
            "comparisonMinutes": 30,
            "shareStaying48Hours": 50,
            "pilotDays": 150,
            "seniorCostPerHour": 230,
            "reviewEffectPercent": 13,
            "healthyYearsPerDeath": 3,
            "days": 3650,
            "seed": SPLIT_SEED,
        },
    }
    OUTPUT.write_text("globalThis.REVIEW_DESK_DATA = " + json.dumps(data, separators=(",", ":")) + ";\n")
    print(f"Wrote {OUTPUT.relative_to(ROOT)}: {len(val)} validation stays, {int(val.death_by_day7.sum())} deaths")


if __name__ == "__main__":
    main()
