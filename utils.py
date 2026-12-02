import csv
import gzip
import hashlib
import json
import io
import platform
import subprocess
from datetime import date
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.request import urlopen

import joblib
import numpy as np
import pandas as pd
from lifelines.utils import concordance_index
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
REPORT_HORIZONS = (HORIZON_DAYS, 30)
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


def clock_sensitivity(train: pd.DataFrame, validation: pd.DataFrame) -> pd.DataFrame:
    """Compare the two day-7 clocks on the supplied development stays."""
    rows = []
    for name, group in (("train", train), ("validation", validation)):
        death = group["event_type"].eq(1)
        recorded = group["death_by_day7"].eq(1)
        los = death & group["Length_of_stay"].le(HORIZON_DAYS)
        rows.append({
            "split": name, "n": len(group),
            "recorded death by day 7": int(recorded.sum()),
            "LOS-clock death by day 7": int(los.sum()),
            "discordant labels": int(recorded.ne(los).sum()),
            "deaths by day 7 with hospital exit after day 7":
                int((recorded & ~los).sum()),
            "deaths whose recorded exit day is later than the death day":
                int((death & group["Length_of_stay"].gt(group["time_days"])).sum()),
        })
    counts = pd.DataFrame(rows).set_index("split")
    counts.loc["train + validation"] = counts.sum()
    counts.insert(2, "recorded prevalence", counts["recorded death by day 7"] / counts["n"])
    counts.insert(4, "LOS-clock prevalence", counts["LOS-clock death by day 7"] / counts["n"])
    return counts.reset_index()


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
    baselines = {cause: models[cause].baseline_cumulative_hazard_.iloc[:, 0].loc[:horizon]
                 for cause in ("died", "discharged")}
    if not baselines["died"].index.equals(baselines["discharged"].index):
        raise ValueError(f"Death and discharge baseline time indexes must match through day {horizon}.")
    increments = {}
    for cause, baseline in baselines.items():
        jumps = np.diff(baseline.to_numpy(), prepend=0)
        increments[cause] = jumps[:, None] * models[cause].predict_partial_hazard(features).to_numpy()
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


def policy_metrics(y, risk, alert_cutoff, tradeoff):
    """Workload and net benefit when WHO is flagged (alert_cutoff) and HOW errors are weighed (tradeoff) differ.

    A capacity rule flags everyone at or above a cut-off chosen for workload, but its net benefit must still be
    judged at the trade-off the team agreed (odds = tradeoff / (1 - tradeoff)). With one number for both,
    this is the classic decision-curve calculation.
    """
    y = np.asarray(y, dtype=bool)
    alert = np.asarray(risk) >= alert_cutoff
    tp, fp = np.mean(alert & y), np.mean(alert & ~y)
    odds = tradeoff / (1-tradeoff)
    return {
        "alert cutoff": float(alert_cutoff), "trade-off": float(tradeoff),
        "alerts per 100": 100 * alert.mean(), "events found per 100": 100 * tp,
        "unnecessary reviews per 100": 100 * fp, "missed events per 100": 100 * np.mean(~alert & y),
        "PPV": tp / alert.mean() if alert.any() else np.nan,
        "sensitivity": tp / y.mean() if y.any() else np.nan,
        "net benefit": tp - odds * fp, "review all": y.mean() - odds * (1-y.mean()), "review none": 0.,
    }


def review_policy(y, risk, threshold):
    """The single-threshold view used in Step 12: the threshold is both the alert cut-off and the trade-off."""
    return policy_metrics(y, risk, threshold, threshold)


def decision_uncertainty(y, risk, alert_cutoff, tradeoff, seed, draws=500):
    """Paired bootstrap 95% intervals for the go/no-go quantities at a frozen cut-off.

    Each resample of stays recomputes flag demand, deaths among flagged stays and net benefit (as if every flag were
    reviewed) together with the review-all and review-none comparators, so the differences are paired.
    """
    y = np.asarray(y, dtype=bool)
    flagged = np.asarray(risk) >= alert_cutoff
    odds = tradeoff / (1 - tradeoff)

    def measure(idx):
        labels, flags = y[idx], flagged[idx]
        net = np.mean(flags & labels) - odds * np.mean(flags & ~labels)
        everyone = labels.mean() - odds * (1 - labels.mean())
        return np.array([100 * flags.mean(), 100 * np.mean(flags & labels), net, net - everyone, net])

    names = ["flags per 100", "deaths among flagged stays per 100", "net benefit if every flag is reviewed",
             "net benefit minus review-all", "net benefit minus review-none"]
    rng = np.random.default_rng(seed)
    samples = np.array([measure(rng.integers(len(y), size=len(y))) for _ in range(draws)])
    lower, upper = np.quantile(samples, [0.025, 0.975], axis=0)
    return pd.DataFrame({"estimate": measure(np.arange(len(y))), "lower95": lower, "upper95": upper,
                         "n": len(y), "events": int(y.sum())}, index=pd.Index(names, name="quantity"))


def capacity_cutoff(train_risk, capacity_per_100):
    if capacity_per_100 >= 100:
        return -np.inf
    if capacity_per_100 <= 0:
        return np.inf
    return float(np.quantile(np.asarray(train_risk, dtype=float), 1 - capacity_per_100 / 100))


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


def survival_metrics(models, features, frame, horizons, seed, draws=500):
    time = frame.time_days.to_numpy(dtype=float)
    died = frame.event_type.eq(1).to_numpy()
    partial = models["died"].predict_partial_hazard(features).to_numpy()
    risk = {h: cox_death_risk(models, features, h) for h in horizons}

    def measure(i):
        out = {("Whole stay", "C-index (death model)"): concordance_index(time[i], -partial[i], died[i])}
        for h in horizons:
            case = died[i] & (time[i] <= h)
            mixed = 0 < case.sum() < len(i)
            out[(f"Day {h}", "AUROC")] = roc_auc_score(case, risk[h][i]) if mixed else np.nan
            out[(f"Day {h}", "AUPRC")] = average_precision_score(case, risk[h][i]) if mixed else np.nan
            out[(f"Day {h}", "Brier")] = float(np.mean((risk[h][i] - case) ** 2))
        return out

    estimate = pd.Series(measure(np.arange(len(time))))
    rng = np.random.default_rng(seed)
    boot = pd.DataFrame([measure(rng.integers(len(time), size=len(time))) for _ in range(draws)])
    table = pd.DataFrame({"estimate": estimate, "lower95": boot.quantile(0.025), "upper95": boot.quantile(0.975)})
    table.index.names = ["horizon", "metric"]
    events = {f"Day {h}": int((died & (time <= h)).sum()) for h in horizons}
    table["n"] = len(time)
    table["events"] = [events.get(horizon, int(died.sum())) for horizon in table.index.get_level_values("horizon")]
    return table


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


def subgroup_audit(frame, risk, alert_cutoff, seed, draws=500, min_events=10):
    """Gender, age band and ICU service: size, deaths, calibration-in-the-large, workload and sensitivity at the
    cut-off, and within-group AUROC with a bootstrap 95% CI where there are at least `min_events` deaths and
    survivors. Groups below that are flagged as too small to judge; a gap is a prompt to investigate, not proof."""
    y = frame.death_by_day7.to_numpy(dtype=int)
    risk = np.asarray(risk, dtype=float)
    unknown = frame[["CCU", "CSRU", "SICU"]].isna().all(axis=1)
    service = np.select([unknown, frame.CCU.eq(1), frame.CSRU.eq(1), frame.SICU.eq(1)],
                        ["Unknown", "CCU", "CSRU", "SICU"], default="MICU (reference)")
    groupings = {"Recorded gender": frame.Gender.map({0: "Female", 1: "Male"}).fillna("Unknown").to_numpy(),
                 "Age band": np.where(frame.Age < 65, "Age <65", "Age 65+"),
                 "ICU service": service}
    rng = np.random.default_rng(seed)
    rows = []
    for grouping, labels in groupings.items():
        for name in sorted(pd.unique(labels)):
            mask = labels == name
            yy, rr = y[mask], risk[mask]
            n, events = int(mask.sum()), int(yy.sum())
            alerts = rr >= alert_cutoff
            found = int((alerts & (yy == 1)).sum())
            auc = low = high = np.nan
            if events >= min_events and n - events >= min_events:
                auc = roc_auc_score(yy, rr)
                boot = [roc_auc_score(yy[i], rr[i]) for i in (rng.integers(n, size=n) for _ in range(draws))
                        if 0 < yy[i].sum() < n]
                low, high = np.quantile(boot, [0.025, 0.975])
            observed_low, observed_high = _wilson(events, n)
            sens_low, sens_high = _wilson(found, events) if events else (np.nan, np.nan)
            rows.append({"grouping": grouping, "group": name, "n": n, "events": events, "mean predicted": rr.mean(),
                         "observed": yy.mean(), "observed low95": observed_low, "observed high95": observed_high,
                         "alerts per 100": 100 * alerts.mean(), "sensitivity": found / events if events else np.nan,
                         "sensitivity low95": sens_low, "sensitivity high95": sens_high,
                         "AUROC within group": auc, "AUROC low95": low, "AUROC high95": high,
                         "flag": "too few events to judge" if events < min_events else "enough events to compare"})
    return pd.DataFrame(rows).set_index(["grouping", "group"])


def predict_scores(bundle, frame):
    x = model_features(frame)
    return pd.DataFrame({
        "Cox CIF": cox_death_risk(bundle["cox"], bundle["preprocessor"].transform(x), bundle["horizon"]),
        **{name: pipeline.predict_proba(x)[:, 1] for name, pipeline in bundle["classifiers"].items()},
        "Training prevalence": bundle["training_rate"],
    }, index=frame.index)


RELEASE_DIR = Path(__file__).resolve().parent / "artifacts" / "final_release"
_CODE_FILES = ("utils.py", "calibration_decisions.py", "review_simulation.py", "survival_analysis.py",
               "horizon_models.py", "forest_explanation.py", "icu_review.ipynb", "environment.yml")
_SUPPORTED_CALIBRATION = ("none", "no recalibration")


def _rule(bundle):
    """Alert cut-off and trade-off of a bundle; older bundles carry only one `threshold` for both."""
    return bundle.get("alert_cutoff", bundle["threshold"]), bundle.get("tradeoff", bundle["threshold"])


def _check_bundle(bundle):
    missing = [key for key in ("cox", "preprocessor", "classifiers", "training_rate", "horizon", "selected",
                               "threshold", "capacity_per_100") if key not in bundle]
    if missing:
        raise KeyError(f"The bundle is missing {missing}. Nothing was written.")
    calibration = bundle.get("calibration", "none")
    if calibration not in _SUPPORTED_CALIBRATION:
        raise ValueError(f"Calibration '{calibration}' is recorded, but predict_scores does not apply it. Implement the "
                         "correction inside predict_scores (so the reload check covers it) or set CALIBRATION = 'none'. "
                         "Nothing was written.")


def _evaluate(locked, frame):
    """The aggregate reports written by the release, for any evaluated frame (test, or validation in a dry run)."""
    scores = predict_scores(locked, frame)
    risk, y = scores[locked["selected"]], frame.death_by_day7
    cutoff, tradeoff = _rule(locked)
    return {
        "metrics": compare_scores(y, scores, locked["training_rate"], SPLIT_SEED),
        "calibration": observed_risk_table(y, risk),
        "workload": pd.Series(policy_metrics(y, risk, cutoff, tradeoff), name="value").to_frame(),
        "decision": decision_uncertainty(y, risk, cutoff, tradeoff, SPLIT_SEED),
        "subgroups": subgroup_audit(frame, risk, cutoff, SPLIT_SEED),
        "survival": survival_metrics(locked["cox"], locked["preprocessor"].transform(model_features(frame)), frame,
                                     REPORT_HORIZONS, SPLIT_SEED),
    }


def _software_record():
    """Package versions, checksums of the code files and the git state at the moment of the release."""
    import lifelines
    import sklearn
    here = Path(__file__).resolve().parent
    versions = {"python": platform.python_version(), "numpy": np.__version__, "pandas": pd.__version__,
                "scikit-learn": sklearn.__version__, "lifelines": lifelines.__version__, "joblib": joblib.__version__}
    code = {name: hashlib.sha256((here / name).read_bytes()).hexdigest() for name in _CODE_FILES if (here / name).exists()}

    def git(*args):
        try:
            done = subprocess.run(["git", *args], cwd=here, capture_output=True, text=True, timeout=10)
        except (OSError, subprocess.SubprocessError):
            return None
        return done.stdout.strip() if done.returncode == 0 else None

    commit, status = git("rev-parse", "HEAD"), git("status", "--porcelain")
    return {"versions": versions, "platform": platform.platform(), "code_sha256": code,
            "git_commit": commit or "unknown", "uncommitted_changes": None if status is None else bool(status)}


def _policy(bundle, manifest_sha256, payload):
    """The release record, built in memory and checked to be storable before anything is written."""
    cutoff, tradeoff = _rule(bundle)
    policy = {key: bundle[key] for key in ("selected", "capacity_per_100", "horizon", "training_rate")}
    policy.update(example_threshold=bundle["threshold"], alert_cutoff=cutoff, tradeoff=tradeoff,
                  rule=("single threshold (cut-off = trade-off)" if cutoff == tradeoff
                        else "capacity rule (cut-off differs from trade-off)"),
                  calibration=bundle.get("calibration", "none"), date=date.today().isoformat(),
                  split_sha256=manifest_sha256, data_sha256=DATA_SHA256,
                  fitted_sha256=hashlib.sha256(payload).hexdigest(), features=list(FEATURES), split_seed=SPLIT_SEED,
                  **_software_record())
    json.dumps(policy)  # raises here, before anything is written, if a value cannot be stored
    return policy


def _freeze(bundle, validation, validation_scores, workdir):
    """Save the bundle, reload it and check it reproduces the validation scores; returns the saved bytes."""
    path = Path(workdir) / "fitted.joblib"
    joblib.dump(bundle, path)
    locked = joblib.load(path)
    np.testing.assert_allclose(predict_scores(locked, validation), validation_scores)
    return locked, path.read_bytes()


def _write(directory, policy, payload, tables, prefix):
    (directory / "fitted.joblib").write_bytes(payload)
    (directory / "policy.json").write_text(json.dumps(policy, indent=2) + "\n")
    for name, table in tables.items():
        table.to_csv(directory / f"{prefix}{name}.csv")


def verify_release(directory, validation, validation_scores):
    """Check a finished release: the saved model matches its checksum and still reproduces today's validation scores."""
    directory = Path(directory)
    policy = json.loads((directory / "policy.json").read_text())
    problems = []
    if hashlib.sha256((directory / "fitted.joblib").read_bytes()).hexdigest() != policy.get("fitted_sha256"):
        problems.append("fitted.joblib does not match the checksum recorded in policy.json")
    frozen = predict_scores(joblib.load(directory / "fitted.joblib"), validation).to_numpy(dtype=float)
    gap = float(np.max(np.abs(frozen - np.asarray(validation_scores, dtype=float))))
    if gap > 1e-9:
        problems.append(f"today's refitted models differ from the frozen ones (largest score difference {gap:.1e}); "
                        "report the frozen release, not today's refit")
    if problems:
        return False, "WARNING: " + "; ".join(problems) + "."
    return True, "Frozen release verified: checksum matches and the frozen models reproduce today's validation scores."


def dry_run_release(bundle, validation, validation_scores, manifest_sha256=_MANIFEST_SHA256):
    """Rehearse the whole release, and the readers used after it, on VALIDATION stays in a temporary folder.

    The real release runs once, so a crash part-way through is costly. This runs the same checks, freeze, reload,
    policy record and reports, writes them, reads them back with load_release, builds the side-by-side table and
    the model-card text, verifies the saved model, and deletes everything. It never reads the held-out stays.
    """
    _check_bundle(bundle)
    with TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        locked, payload = _freeze(bundle, validation, validation_scores, tmp)
        policy = _policy(bundle, manifest_sha256, payload)
        tables = _evaluate(locked, validation)
        rehearsal = tmp / "final_release"
        rehearsal.mkdir()
        _write(rehearsal, policy, payload, tables, "validation_")
        for name, table in tables.items():  # stand-ins for the test reports, so the readers can be exercised
            table.to_csv(rehearsal / f"{name}.csv")
        reread_policy, reread = load_release(rehearsal)
        side_by_side(reread["validation_metrics"], reread["metrics"], quiet=True)
        side_by_side(reread["validation_survival"], reread["survival"], metrics=None, quiet=True)
        model_card_markdown(reread_policy, reread, split="Validation (rehearsal)")
        verified, note = verify_release(rehearsal, validation, validation_scores)
        if not verified:
            raise AssertionError(note)
    cutoff, tradeoff = _rule(bundle)
    message = (f"Dry run passed on {len(validation)} validation stays: bundle saved ({len(payload) / 1e6:.1f} MB) and "
               f"reloaded with identical scores; policy, reports, side-by-side table and model-card text all built and "
               f"re-read (alert cut-off {cutoff:.4f}, trade-off {tradeoff:.4f}). No held-out stays were read.")
    return {"message": message, "tables": tables, "policy": policy}


def release_final(bundle, validation, validation_scores, manifest_sha256, directory=RELEASE_DIR):
    """The single evaluation on the held-out stays.

    Everything that can fail without the held-out stays happens first. The release is written to a staging folder
    whose STATUS.txt says whether the held-out stays were opened, and is renamed to `directory` only when complete.
    """
    directory = Path(directory)
    staging = directory.with_name(f".{directory.name}.staging")
    if directory.exists():
        raise FileExistsError(f"{directory} exists: the single release has already happened. Read it with load_release.")
    if staging.exists():
        status = (staging / "STATUS.txt").read_text().strip() if (staging / "STATUS.txt").exists() else "unknown"
        raise FileExistsError(f"An interrupted release was found at {staging} ({status}). If it says the held-out stays "
                              "were NOT opened, delete that folder and run again. If they WERE opened, do not retry: "
                              "keep the folder and document the incident.")
    _check_bundle(bundle)
    with TemporaryDirectory() as tmp:
        locked, payload = _freeze(bundle, validation, validation_scores, tmp)
    policy = _policy(bundle, manifest_sha256, payload)
    validation_tables = _evaluate(locked, validation)
    staging.mkdir(parents=True)
    (staging / "STATUS.txt").write_text(f"{date.today().isoformat()}: frozen, held-out stays NOT opened\n")
    _write(staging, policy, payload, validation_tables, "validation_")
    (staging / "STATUS.txt").write_text(f"{date.today().isoformat()}: held-out stays OPENED, reports not finished\n")
    test = load_final_test(manifest_sha256)  # the only place that reads the held-out stays
    tables = _evaluate(locked, test)
    for name, table in tables.items():
        table.to_csv(staging / f"{name}.csv")
    (staging / "STATUS.txt").write_text(f"{date.today().isoformat()}: complete\n")
    staging.rename(directory)
    return tables


def load_release(directory=RELEASE_DIR):
    """Read a finished release (policy and aggregate tables) without touching the held-out stays."""
    directory = Path(directory)
    policy = json.loads((directory / "policy.json").read_text())
    tables = {}
    for prefix in ("", "validation_"):
        for name in ("metrics", "calibration", "workload", "decision", "subgroups", "survival"):
            path = directory / f"{prefix}{name}.csv"
            if path.exists():
                tables[prefix + name] = pd.read_csv(path, index_col=[0, 1] if name in ("metrics", "subgroups", "survival")
                                                    else 0)
    return policy, tables


def side_by_side(validation_table, test_table, metrics=("AUROC", "Average precision", "Brier", "Brier skill"),
                 quiet=False):
    """Validation and locked-test estimates with 95% intervals, one row per model and metric."""
    def formatted(table):
        if metrics is not None:
            table = table.loc[table.index.get_level_values("metric").isin(metrics)]
        return table.apply(lambda r: f"{r['estimate']:.3f} ({r['lower95']:.3f} to {r['upper95']:.3f})", axis=1)

    out = pd.concat({"validation": formatted(validation_table), "test": formatted(test_table)}, axis=1)
    if not quiet:
        sizes = {split: f"n={int(t['n'].iloc[0])}, events={int(t['events'].iloc[0])}"
                 for split, t in (("validation", validation_table), ("test", test_table))}
        print(f"Validation: {sizes['validation']} | Test: {sizes['test']}")
    return out


def model_card_markdown(policy, tables, split="Test"):
    """Markdown snippets for MODEL_CARD.md sections 4-6, built only from the saved release reports."""
    metrics, calibration = tables["metrics"], tables["calibration"]
    workload, subgroups = tables["workload"]["value"], tables["subgroups"]
    n, events = int(metrics["n"].iloc[0]), int(metrics["events"].iloc[0])
    cutoff = policy.get("alert_cutoff", policy.get("example_threshold", policy.get("threshold")))
    tradeoff = policy.get("tradeoff", cutoff)
    rule = (f"alert cut-off and trade-off {cutoff:.3f}" if cutoff == tradeoff
            else f"alert cut-off {cutoff:.3f}, judged at trade-off {tradeoff:.3f}")
    lines = [f"{split} set: n = {n}, deaths by day {policy['horizon']} = {events} (prevalence {events / n:.1%}). "
             f"Selected model: {policy['selected']}.", "",
             f"| Model | Metric | {split} estimate (95% CI) |", "|---|---|---|"]
    for (model, metric), row in metrics.iterrows():
        if metric in ("AUROC", "Average precision", "Brier", "Brier skill") and model in {policy["selected"], "Cox CIF",
                                                                                            "Training prevalence"}:
            lines.append(f"| {model} | {metric} | {row['estimate']:.3f} ({row['lower95']:.3f} to {row['upper95']:.3f}) |")
    if "survival" in tables:
        lines += ["", f"| Horizon | Metric (Cox CIF) | {split} estimate (95% CI) | Deaths |", "|---|---|---|---|"]
        for (horizon, metric), row in tables["survival"].iterrows():
            lines.append(f"| {horizon} | {metric} | {row['estimate']:.3f} ({row['lower95']:.3f} to "
                         f"{row['upper95']:.3f}) | {int(row['events'])} |")
    else:
        lines += ["", "Survival master table: not part of this release. It cannot be added without reopening the "
                      "held-out stays."]
    top = calibration.iloc[-1]
    lines += ["", f"Highest-risk bin ({top['n'] / n:.0%} of stays): {int(top['n'])} stays, {int(top['events'])} deaths; "
              f"mean predicted {top['predicted']:.1%} vs observed {top['observed']:.1%} "
              f"(95% CI {top['lower95']:.1%} to {top['upper95']:.1%}).", "",
              f"Per 1,000 stays ({rule}): {10 * workload['alerts per 100']:.0f} flagged for review, "
              f"{10 * workload['events found per 100']:.1f} deaths among flagged stays, "
              f"{10 * workload['unnecessary reviews per 100']:.0f} flags on stays without a day-{policy['horizon']} death, "
              f"{10 * workload['missed events per 100']:.1f} deaths not flagged; net benefit if every flag were reviewed "
              f"{workload['net benefit']:.4f} vs review-all {workload['review all']:.4f} and review-none 0."]
    if "decision" in tables:
        decision = tables["decision"]

        def paired(name, digits):
            row = decision.loc[name]
            return f"{row['estimate']:.{digits}f} ({row['lower95']:.{digits}f} to {row['upper95']:.{digits}f})"

        lines.append(f"Paired 95% intervals: net benefit minus review-all {paired('net benefit minus review-all', 4)}; "
                     f"minus review-none {paired('net benefit minus review-none', 4)}; flags per 100 "
                     f"{paired('flags per 100', 1)}.")
    else:
        lines.append("Net-benefit intervals: not part of this release.")
    lines += [f"Capacity: {policy['capacity_per_100']} reviews per 100 admissions on average. This set has no admission "
              "dates, so it counts flags, not completed reviews, and cannot show whether the list fits each day; Step 12 "
              "projects that from a simulation and a silent pilot would measure it.", "",
              "| Grouping | Subgroup | n | Deaths | Predicted | Observed (95% CI) | Flags per 100 | "
              "Sensitivity (95% CI) | AUROC within group (95% CI) | Flag |",
              "|---|---|---|---|---|---|---|---|---|---|"]

    def interval(value, low, high, missing):
        return missing if pd.isna(value) else f"{value:.2f} ({low:.2f} to {high:.2f})"

    for (grouping, group), r in subgroups.iterrows():
        sensitivity = interval(r["sensitivity"], r["sensitivity low95"], r["sensitivity high95"], "no deaths")
        auroc = interval(r["AUROC within group"], r["AUROC low95"], r["AUROC high95"], "not estimated")
        lines.append(f"| {grouping} | {group} | {int(r['n'])} | {int(r['events'])} | {r['mean predicted']:.1%} | "
                     f"{r['observed']:.1%} ({r['observed low95']:.1%} to {r['observed high95']:.1%}) | "
                     f"{r['alerts per 100']:.1f} | {sensitivity} | {auroc} | {r['flag']} |")
    return "\n".join(lines)
