import csv
import gzip
import hashlib
import json
import io
from datetime import date
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score


DATA_DIR = Path(__file__).resolve().parent / "data"
DATA_FILENAME = "PhysionetChallenge2012-set-a.csv.gz"
DATA_URL = (
    "https://raw.githubusercontent.com/IE-ML-for-Healthcare/ICU_Survival_analysis/"
    f"76501dedc5da0681bc3b231301a28743bc0c080a/{DATA_FILENAME}"
)
DATA_SHA256 = "8f92794cb8ecc4e61ba5aea6ab4b5d983e9aa362a15d10ba41c09b86bfb09894"
_HEADER_SHA256 = "b699ae38308a4c6e899d4467772f7a7ca3160170087a0887c120be0be0b35cb3"
SPLIT_SEED = 481207
_MANIFEST_SHA256 = "bddc290755539a7f65f86df2d279311666144c7d54a039a12b6dc92aee4e30f8"
HORIZON_DAYS = 7
FEATURES = ("Age", "CCU", "CSRU", "SICU")


@dataclass(frozen=True)
class Development:
    train: pd.DataFrame
    validation: pd.DataFrame
    flow: pd.DataFrame
    manifest_path: Path
    manifest_sha256: str


def model_features(frame: pd.DataFrame) -> pd.DataFrame:
    if not frame.columns.is_unique:
        raise ValueError("Cannot select model features from ambiguous column names.")
    return frame.loc[:, list(FEATURES)]


def _atomic_write(path: Path, payload: bytes) -> None:
    temp = NamedTemporaryFile(dir=path.parent, delete=False)
    temp_path = Path(temp.name)
    try:
        with temp:
            temp.write(payload)
        temp_path.replace(path)
    finally:
        temp_path.unlink(missing_ok=True)


def _read_source(directory: Path) -> pd.DataFrame:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / DATA_FILENAME
    cached = path.exists()
    if cached:
        raw = path.read_bytes()
    else:
        with urlopen(DATA_URL, timeout=45) as response:
            raw = response.read()
    if hashlib.sha256(raw).hexdigest() != DATA_SHA256:
        raise ValueError(f"Source checksum mismatch. Do not use these data; inspect {path}.")
    if not cached:
        _atomic_write(path, raw)
    with gzip.open(io.BytesIO(raw), "rt", encoding="utf-8", newline="") as source:
        header = next(csv.reader(source))
    if hashlib.sha256(",".join(header).encode()).hexdigest() != _HEADER_SHA256:
        raise ValueError("Expected the 120 ordered columns of the pinned course extract.")
    fields = {
        "recordid": "int64", "Age": "float64", "Gender": "float64",
        "CCU": "int64", "CSRU": "int64", "SICU": "int64",
        "Length_of_stay": "int64", "Survival": "int64", "In-hospital_death": "int64",
    }
    df = pd.read_csv(io.BytesIO(raw), compression="gzip", usecols=list(fields), dtype=fields)
    if len(df) != 4000 or not df["recordid"].is_unique or not df["recordid"].gt(0).all():
        raise ValueError("Expected 4,000 unique positive ICU stay identifiers.")
    service = df[["CCU", "CSRU", "SICU"]]
    if not service.isin([0, 1]).all().all() or service.sum(axis=1).gt(1).any():
        raise ValueError("Expected mutually exclusive admission ICU service indicators.")
    if not df["In-hospital_death"].isin([0, 1]).all():
        raise ValueError("Invalid in-hospital death flags.")
    if not df["Gender"].dropna().isin([0, 1]).all():
        raise ValueError("Expected source Gender codes 0, 1 or missing.")
    return df


def _cohort_with_mask(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame, pd.Series, pd.Series]:
    death = df["In-hospital_death"].eq(1)
    los = df["Length_of_stay"]
    survival = df["Survival"]
    rules = (
        ("Documented age at least 18", df["Age"].ge(18)),
        ("Known end-of-hospitalization day at least 2", los.ge(2)),
        ("For flagged deaths: 2 ≤ Survival ≤ length of stay", ~death | survival.between(2, los)),
        ("For live discharges: Survival unknown (−1) or after discharge", death | survival.eq(-1) | survival.gt(los)),
    )
    keep = pd.Series(True, index=df.index)
    attribution = pd.Series("Retained", index=df.index, dtype="object")
    counts = [("Source Set A stays", 0, len(df))]
    for name, valid in rules:
        newly_excluded = keep & ~valid
        attribution = attribution.mask(newly_excluded, name)
        excluded = int(newly_excluded.sum())
        keep &= valid
        counts.append((name, excluded, int(keep.sum())))
    cohort = df.loc[keep, ["recordid", *FEATURES, "Gender", "Length_of_stay"]].copy()
    cohort["time_days"] = survival.where(death, los).loc[keep]
    cohort["event_type"] = (2 - df.loc[keep, "In-hospital_death"]).astype("int8")
    cohort["death_by_day7"] = (cohort["event_type"].eq(1) & cohort["time_days"].le(HORIZON_DAYS)).astype("int8")
    flow = pd.DataFrame(counts, columns=["step", "excluded", "remaining"])
    return cohort.sort_values("recordid", ignore_index=True), flow, keep, attribution


def _build_cohort(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    cohort, flow, _, _ = _cohort_with_mask(df)
    return cohort, flow


def _prepare(data_dir: Path, *, require_saved_manifest: bool) -> tuple[pd.DataFrame, pd.DataFrame, pd.Series, Path, str]:
    directory = Path(data_dir)
    path = directory / "split_manifest.csv"
    sidecar = path.with_suffix(".sha256")
    if require_saved_manifest and not (path.is_file() and sidecar.is_file()):
        raise FileNotFoundError("Freeze the development manifest and its checksum before final evaluation.")
    cohort, flow = _build_cohort(_read_source(directory))
    ids = cohort["recordid"].tolist()
    ordered = sorted(ids, key=lambda i: (hashlib.sha256(f"{SPLIT_SEED}:{i}".encode("ascii")).digest(), i))
    train_end, validation_end = 3 * len(ids) // 5, 4 * len(ids) // 5
    split_by_id = {
        recordid: "train" if rank < train_end else "validation" if rank < validation_end else "test"
        for rank, recordid in enumerate(ordered)
    }
    split = cohort["recordid"].map(split_by_id).rename("split")
    manifest = pd.concat([cohort["recordid"], split], axis=1)
    content = manifest.to_csv(index=False, lineterminator="\n").encode("ascii")
    digest = hashlib.sha256(content).hexdigest()
    if digest != _MANIFEST_SHA256:
        raise ValueError("Unexpected cohort membership or split assignments; do not evaluate this split.")
    checksum_line = f"{digest}  {path.name}\n".encode("ascii")
    for destination, payload in ((path, content), (sidecar, checksum_line)):
        if destination.exists():
            if destination.read_bytes() != payload:
                raise ValueError(f"Saved split artifact differs from the frozen split: {destination}.")
        else:
            _atomic_write(destination, payload)
    return cohort, flow, split, path, digest


def prepare_development(data_dir: Path = DATA_DIR) -> Development:
    cohort, flow, split, path, digest = _prepare(data_dir, require_saved_manifest=False)
    return Development(
        train=cohort.loc[split.eq("train")].reset_index(drop=True),
        validation=cohort.loc[split.eq("validation")].reset_index(drop=True),
        flow=flow,
        manifest_path=path,
        manifest_sha256=digest,
    )


def load_final_test(expected_manifest_sha256: str, data_dir: Path = DATA_DIR) -> pd.DataFrame:
    if expected_manifest_sha256 != _MANIFEST_SHA256:
        raise ValueError("Supply the frozen development manifest SHA-256 before opening the holdout.")
    cohort, _, split, _, _ = _prepare(data_dir, require_saved_manifest=True)
    return cohort.loc[split.eq("test")].reset_index(drop=True)


def _profile_row(label: str, group: pd.DataFrame, source_size: int) -> tuple:
    return (
        label, len(group), 100 * len(group) / source_size, group["Age"].median(),
        group["CCU"].mean(), group["CSRU"].mean(), group["SICU"].mean(),
        group["In-hospital_death"].mean(),
    )


def exclusion_profile(train: pd.DataFrame, data_dir: Path = DATA_DIR) -> pd.DataFrame:
    """Compare out-of-cohort stays with the retained training split only."""
    df = _read_source(Path(data_dir))
    _, _, keep, attribution = _cohort_with_mask(df)
    excluded = df.loc[~keep].copy()
    excluded["rule"] = attribution.loc[excluded.index]
    rows = [_profile_row(f"Excluded — {rule}", group, len(df)) for rule, group in excluded.groupby("rule")]
    rows.append(_profile_row("All excluded stays", excluded, len(df)))
    rows.append(_profile_row("Retained training stays",
                             train.assign(**{"In-hospital_death": train["event_type"].eq(1)}), len(df)))
    columns = ["group", "n", "share of source %", "median age", "CCU share", "CSRU share", "SICU share",
               "in-hospital death rate"]
    return pd.DataFrame(rows, columns=columns)


def clock_sensitivity(data_dir: Path = DATA_DIR) -> pd.DataFrame:
    """Compare the recorded death-day clock with the class length-of-stay clock.

    Development splits only; the holdout is never requested here.
    """
    cohort, _, split, _, _ = _prepare(Path(data_dir), require_saved_manifest=False)
    frame = cohort.assign(split=split.to_numpy())
    frame = frame.loc[frame["split"].isin(["train", "validation"])].copy()
    frame["recorded_day7"] = (frame["event_type"].eq(1) & frame["time_days"].le(HORIZON_DAYS)).astype(int)
    frame["los_day7"] = (frame["event_type"].eq(1) & frame["Length_of_stay"].le(HORIZON_DAYS)).astype(int)
    rows = []
    for name, group in list(frame.groupby("split", sort=False)) + [("train + validation", frame)]:
        rows.append({
            "split": name, "n": len(group),
            "recorded death by day 7": int(group["recorded_day7"].sum()),
            "recorded prevalence": group["recorded_day7"].mean(),
            "LOS-clock death by day 7": int(group["los_day7"].sum()),
            "LOS-clock prevalence": group["los_day7"].mean(),
            "discordant labels": int(group["recorded_day7"].ne(group["los_day7"]).sum()),
            "deaths by day 7 with hospital exit after day 7":
                int((group["recorded_day7"].eq(1) & group["los_day7"].eq(0)).sum()),
            "deaths whose recorded exit day is later than the death day":
                int((group["event_type"].eq(1) & group["Length_of_stay"].gt(group["time_days"])).sum()),
        })
    return pd.DataFrame(rows)


def leakage_demonstration(train: pd.DataFrame, validation: pd.DataFrame) -> pd.DataFrame:
    """Show how a post-admission field can flatter performance. Development splits only."""
    def prepare(frame: pd.DataFrame) -> pd.DataFrame:
        out = frame.copy()
        out["death_by_day7_los_clock"] = (out["event_type"].eq(1)
                                          & out["Length_of_stay"].le(HORIZON_DAYS)).astype(int)
        return out

    tr, va = prepare(train), prepare(validation)
    feature_sets = {"Length_of_stay only (not available at admission)": ["Length_of_stay"],
                    "Allowlisted admission features": list(FEATURES)}
    rows = []
    for clock, label in [("recorded death day", "death_by_day7"), ("class LOS clock", "death_by_day7_los_clock")]:
        for name, columns in feature_sets.items():
            model = LogisticRegression(max_iter=1000).fit(tr[columns], tr[label])
            rows.append({
                "label clock": clock, "features": name,
                "AUROC train": roc_auc_score(tr[label], model.predict_proba(tr[columns])[:, 1]),
                "AUROC validation": roc_auc_score(va[label], model.predict_proba(va[columns])[:, 1]),
                "train n": len(tr), "train events": int(tr[label].sum()),
                "validation n": len(va), "validation events": int(va[label].sum()),
            })
    return pd.DataFrame(rows)


def cox_death_risk(models, features, horizon):
    increments = {}
    for cause, model in models.items():
        baseline = model.baseline_cumulative_hazard_.iloc[:, 0].loc[:horizon]
        jumps = np.diff(baseline.to_numpy(), prepend=0)
        increments[cause] = jumps[:, None] * model.predict_partial_hazard(features).to_numpy()
    death = increments["died"]
    total = death + increments["discharged"]
    prior = np.cumsum(total, axis=0) - total
    share = np.divide(death, total, out=np.zeros_like(death), where=total > 0)
    return (np.exp(-prior) * -np.expm1(-total) * share).sum(axis=0)


def _wilson(events, n):
    if n == 0:
        return np.nan, np.nan
    p, z = events / n, 1.959963984540054
    center = p + z**2 / (2*n)
    radius = z * np.sqrt((p*(1-p) + z**2/(4*n)) / n)
    scale = 1 + z**2 / n
    return max(0, (center-radius)/scale), min(1, (center+radius)/scale)


def observed_risk_table(y, risk):
    rows = []
    frame = pd.DataFrame({"y": y, "risk": risk})
    bins = pd.qcut(frame.risk, 5, duplicates="drop") if frame.risk.nunique() > 1 else np.zeros(len(frame))
    for _, group in frame.groupby(bins, observed=True):
        n, events = len(group), int(group.y.sum())
        low, high = _wilson(events, n)
        rows.append((n, events, group.risk.mean(), events/n, low, high))
    return pd.DataFrame(rows, columns=["n", "events", "predicted", "observed", "lower95", "upper95"])


def review_policy(y, risk, threshold):
    y = np.asarray(y, dtype=bool)
    alert = np.asarray(risk) >= threshold
    tp, fp = np.mean(alert & y), np.mean(alert & ~y)
    odds = threshold / (1-threshold)
    return {
        "alerts per 100": 100 * alert.mean(), "events found per 100": 100 * tp,
        "unnecessary reviews per 100": 100 * fp, "missed events per 100": 100 * np.mean(~alert & y),
        "net benefit": tp - odds * fp, "review all": y.mean() - odds * (1-y.mean()), "review none": 0.,
    }


def compare_scores(y, scores, training_rate, seed, draws=500):
    y, predictions = np.asarray(y), scores.to_numpy()
    reference = scores.columns.get_loc("Cox CIF")
    metrics = ["AUROC", "Average precision", "Brier", "Brier skill", "AUROC difference vs Cox",
               "AP difference vs Cox", "Brier difference vs Cox"]

    def measure(labels, pred):
        auc = np.array([roc_auc_score(labels, col) for col in pred.T])
        ap = np.array([average_precision_score(labels, col) for col in pred.T])
        brier = np.mean((pred-labels[:, None])**2, axis=0)
        return np.column_stack((auc, ap, brier, 1-brier/np.mean((labels-training_rate)**2),
                                auc-auc[reference], ap-ap[reference], brier-brier[reference]))

    estimate = measure(y, predictions)
    rng = np.random.default_rng(seed)
    samples = []
    for _ in range(draws):
        idx = rng.integers(len(y), size=len(y))
        if np.unique(y[idx]).size == 2:
            samples.append(measure(y[idx], predictions[idx]))
    lower, upper = np.quantile(samples, [0.025, 0.975], axis=0)
    index = pd.MultiIndex.from_product([scores.columns, metrics], names=["model", "metric"])
    return pd.DataFrame({"estimate": estimate.ravel(), "lower95": lower.ravel(), "upper95": upper.ravel(),
                         "n": len(y), "events": y.sum(), "prevalence": y.mean()}, index=index)


def subgroup_review(frame, risk, threshold):
    rows = []
    by_gender = frame.Gender.map({0: "Female", 1: "Male"}).fillna("Unknown")
    by_age = np.where(frame.Age < 65, "Age <65", "Age 65+")
    audit = pd.DataFrame({"y": frame.death_by_day7, "risk": risk}, index=frame.index)
    for grouping in [by_gender, by_age]:
        for name, group in audit.groupby(grouping):
            events = int(group.y.sum())
            found = int(((group.risk >= threshold) & group.y.eq(1)).sum())
            rows.append((name, len(group), events, group.risk.mean(), group.y.mean(), *_wilson(events, len(group)),
                         100 * group.risk.ge(threshold).mean(), found/events if events else np.nan,
                         *_wilson(found, events), "Too few events" if events < 10 else "Review"))
    return pd.DataFrame(rows, columns=["group", "n", "events", "predicted", "observed", "observed low95",
                                       "observed high95", "alerts per 100", "sensitivity", "sensitivity low95",
                                       "sensitivity high95", "flag"])


def predict_scores(bundle, frame):
    x = model_features(frame)
    return pd.DataFrame({
        "Cox CIF": cox_death_risk(bundle["cox"], bundle["preprocessor"].transform(x), bundle["horizon"]),
        **{name: pipeline.predict_proba(x)[:, 1] for name, pipeline in bundle["classifiers"].items()},
        "Training prevalence": bundle["training_rate"],
    }, index=frame.index)


def release_final(bundle, validation, validation_scores, manifest_sha256, directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=False)
    policy = {key: bundle[key] for key in ["selected", "threshold", "capacity_per_100", "horizon", "training_rate"]}
    policy.update(date=date.today().isoformat(), split_sha256=manifest_sha256, data_sha256=DATA_SHA256,
                  features=FEATURES, calibration="no recalibration", split_seed=SPLIT_SEED)
    (directory / "policy.json").write_text(json.dumps(policy, indent=2) + "\n")
    path = directory / "fitted.joblib"
    joblib.dump(bundle, path)
    locked = joblib.load(path)
    np.testing.assert_allclose(predict_scores(locked, validation), validation_scores)
    test = load_final_test(manifest_sha256)
    scores = predict_scores(locked, test)
    risk, y = scores[locked["selected"]], test.death_by_day7
    tables = {
        "metrics": compare_scores(y, scores, locked["training_rate"], SPLIT_SEED),
        "calibration": observed_risk_table(y, risk),
        "workload": pd.Series(review_policy(y, risk, locked["threshold"]), name="value").to_frame(),
        "subgroups": subgroup_review(test, risk, locked["threshold"]),
    }
    for name, table in tables.items():
        table.to_csv(directory / f"{name}.csv")
    return tables
