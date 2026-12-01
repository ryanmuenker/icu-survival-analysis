"""Development analyses for Steps 11-12: calibration summaries, a cross-fitted recalibration check, threshold and
capacity tables, a capacity sweep in senior minutes per day, and decision curves for every candidate.

Training and validation stays only. Nothing here reads the held-out stays.
"""
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedKFold

from utils import capacity_cutoff, observed_risk_table, policy_metrics

EPS = 1e-6  # scores of exactly 0 or 1 (possible for a tree leaf) are clipped before taking log-odds


def _candidates(scores, models=None):
    return [m for m in (models or list(scores.columns)) if m != "Training prevalence"]


def _logit(p):
    p = np.clip(np.asarray(p, dtype=float), EPS, 1 - EPS)
    return np.log(p / (1 - p))


def _expit(z):
    return 1 / (1 + np.exp(-z))


def _intercept_offset(y, p, iterations=100):
    """Calibration-in-the-large: intercept a in logit P(death) = a + logit(p), with the slope fixed at 1.

    a = 0 means the average predicted risk matches the observed rate; a < 0 means the model predicts too high.
    """
    y, z, a = np.asarray(y, dtype=float), _logit(p), 0.0
    for _ in range(iterations):
        q = _expit(a + z)
        step = (y - q).sum() / max((q * (1 - q)).sum(), 1e-12)
        a += step
        if abs(step) < 1e-10:
            break
    return a


def _slope(y, p):
    """Calibration slope b in logit P(death) = c + b * logit(p). b = 1 is ideal; b < 1 means risks are too extreme."""
    fit = LogisticRegression(penalty=None, max_iter=1000).fit(_logit(p).reshape(-1, 1), np.asarray(y))
    return float(fit.coef_[0, 0])


def _ece(y, p, bins=5):
    """Expected calibration error over the same equal-size bins as the reliability table."""
    frame = pd.DataFrame({"y": np.asarray(y, dtype=float), "p": np.asarray(p, dtype=float)})
    groups = pd.qcut(frame.p, bins, duplicates="drop") if frame.p.nunique() > 1 else np.zeros(len(frame))
    by_bin = frame.groupby(groups, observed=True)
    return float((by_bin.size() / len(frame) * (by_bin.y.mean() - by_bin.p.mean()).abs()).sum())


def calibration_summary(y, scores, seed, draws=500, models=None):
    """Per candidate: observed vs mean predicted, calibration intercept and slope with paired bootstrap 95% CIs, ECE.

    Intercept and slope are reported only when every score is strictly between 0 and 1: scores of exactly 0 or 1
    (possible for a tree leaf) have no log-odds, and clipping them would make the fit an artefact of the clip.
    """
    y = np.asarray(y, dtype=int)
    rng = np.random.default_rng(seed)
    draws_idx = [rng.integers(len(y), size=len(y)) for _ in range(draws)]
    rows = []
    for name in _candidates(scores, models):
        p = scores[name].to_numpy(dtype=float)
        exact = int(((p <= 0) | (p >= 1)).sum())
        row = {"model": name, "n": len(y), "events": int(y.sum()), "mean predicted": p.mean(), "observed": y.mean(),
               "observed / expected": y.mean() / p.mean() if p.mean() > 0 else np.nan,
               "intercept (slope fixed at 1)": np.nan, "intercept low95": np.nan, "intercept high95": np.nan,
               "calibration slope": np.nan, "slope low95": np.nan, "slope high95": np.nan,
               "ECE (5 bins)": _ece(y, p), "scores of exactly 0 or 1": exact,
               "note": "slope and intercept not interpretable: scores of exactly 0 or 1" if exact else ""}
        if not exact and 0 < y.sum() < len(y):
            boot = np.array([(_intercept_offset(y[i], p[i]), _slope(y[i], p[i]))
                             for i in draws_idx if 0 < y[i].sum() < len(i)])
            row.update({"intercept (slope fixed at 1)": _intercept_offset(y, p), "calibration slope": _slope(y, p)})
            if len(boot):
                (i_lo, s_lo), (i_hi, s_hi) = np.quantile(boot, [0.025, 0.975], axis=0)
                row.update({"intercept low95": i_lo, "intercept high95": i_hi, "slope low95": s_lo, "slope high95": s_hi})
        rows.append(row)
    return pd.DataFrame(rows).set_index("model")


def reliability_grid(y, scores, models=None):
    """One reliability panel per candidate: observed rate with Wilson 95% CI in five equal-size bins."""
    names = _candidates(scores, models)
    fig, axes = plt.subplots(1, len(names), figsize=(3.6 * len(names), 3.6), sharex=True, sharey=True,
                             layout="constrained")
    axes = np.atleast_1d(axes)
    tables, limit = {}, 0.0
    for ax, name in zip(axes, names):
        table = observed_risk_table(y, scores[name])
        tables[name] = table
        error = np.maximum(0, [table.observed - table.lower95, table.upper95 - table.observed])
        ax.errorbar(table.predicted, table.observed, yerr=error, fmt="o", capsize=3)
        limit = max(limit, table.predicted.max(), table.upper95.max())
        ax.set(title=name, xlabel="Predicted day-7 risk")
    for ax in axes:
        ax.plot([0, limit], [0, limit], linestyle="--", color="0.5")
    axes[0].set_ylabel("Observed day-7 risk (95% Wilson CI)")
    return fig, pd.concat(tables, names=["model", "bin"])


def recalibration_check(y, risk, seed, folds=5, draws=1000):
    """Cross-fitted recalibration on validation: learn on 4/5 of the stays, judge on the other 1/5, rotate.

    Every assessed prediction comes from a correction that never saw that stay's outcome. Keep a method only if
    the paired bootstrap 95% interval for its Brier change lies entirely below zero.
    """
    y, risk = np.asarray(y, dtype=int), np.asarray(risk, dtype=float)
    if not 0 < y.sum() < len(y):
        raise ValueError("The recalibration check needs both deaths and survivors in the evaluated stays.")
    oof = {"none": risk.copy(), "intercept only": np.zeros_like(risk),
           "logistic (Platt: slope and intercept)": np.zeros_like(risk), "isotonic": np.zeros_like(risk)}
    for fit, held in StratifiedKFold(n_splits=folds, shuffle=True, random_state=seed).split(risk.reshape(-1, 1), y):
        a = _intercept_offset(y[fit], risk[fit])
        oof["intercept only"][held] = _expit(a + _logit(risk[held]))
        platt = LogisticRegression(penalty=None, max_iter=1000).fit(_logit(risk[fit]).reshape(-1, 1), y[fit])
        oof["logistic (Platt: slope and intercept)"][held] = platt.predict_proba(_logit(risk[held]).reshape(-1, 1))[:, 1]
        iso = IsotonicRegression(y_min=0, y_max=1, out_of_bounds="clip").fit(risk[fit], y[fit])
        oof["isotonic"][held] = iso.predict(risk[held])
    rng = np.random.default_rng(seed)
    draws_idx = [rng.integers(len(y), size=len(y)) for _ in range(draws)]
    reference = (risk - y) ** 2
    rows = []
    for name, p in oof.items():
        squared = (p - y) ** 2
        change = np.array([squared[i].mean() - reference[i].mean() for i in draws_idx])
        low, high = np.quantile(change, [0.025, 0.975])
        rows.append({"method": name, "out-of-fold Brier": squared.mean(), "Brier change vs none": squared.mean() - reference.mean(),
                     "change low95": low, "change high95": high, "mean predicted": p.mean(), "observed": y.mean(),
                     "pooled out-of-fold AUROC": roc_auc_score(y, p),
                     "keep?": "reference" if name == "none" else ("yes: Brier clearly lower" if high < 0 else "no: no clear gain")})
    return pd.DataFrame(rows).set_index("method")


def threshold_table(y, risk, thresholds, capacity_per_100):
    """The same score at several thresholds, each used as both cut-off and trade-off (one decision-curve point each)."""
    rows = []
    for t in thresholds:
        m = policy_metrics(y, risk, t, t)
        m["average demand within capacity"] = m["alerts per 100"] <= capacity_per_100
        m["beats review-all and review-none"] = m["net benefit"] > max(m["review all"], 0.0)
        rows.append(m)
    return pd.DataFrame(rows).drop(columns="trade-off").set_index("alert cutoff").rename_axis("threshold")


def capacity_rule(train_scores, val_scores, y_val, capacity_per_100, tradeoff, models=None):
    """Outcome-blind capacity rule: the cut-off is the training-score quantile that would flag `capacity_per_100`
    per 100. It is judged on validation at the agreed trade-off, against a random list of the same size."""
    y = np.asarray(y_val, dtype=bool)
    prevalence = y.mean()
    rows = []
    for name in _candidates(val_scores, models):
        cutoff = capacity_cutoff(train_scores[name], capacity_per_100)
        m = policy_metrics(y, val_scores[name], cutoff, tradeoff)
        m.update(model=name, **{"lift (PPV / prevalence)": m["PPV"] / prevalence,
                                "average demand within capacity": m["alerts per 100"] <= capacity_per_100,
                                "beats review-all and review-none": m["net benefit"] > max(m["review all"], 0.0)})
        rows.append(m)
    odds, share = tradeoff / (1 - tradeoff), capacity_per_100 / 100
    rows.append({"model": f"random {capacity_per_100} per 100 (expected)", "alert cutoff": np.nan, "trade-off": tradeoff,
                 "alerts per 100": capacity_per_100, "events found per 100": 100 * share * prevalence,
                 "unnecessary reviews per 100": 100 * share * (1 - prevalence),
                 "missed events per 100": 100 * (1 - share) * prevalence, "PPV": prevalence, "sensitivity": share,
                 "net benefit": share * prevalence - odds * share * (1 - prevalence),
                 "review all": prevalence - odds * (1 - prevalence), "review none": 0.0,
                 "lift (PPV / prevalence)": 1.0, "average demand within capacity": True,
                 "beats review-all and review-none": np.nan})
    return pd.DataFrame(rows).set_index("model")


def capacity_sweep(train_risk, val_risk, y_val, capacities, tradeoff, admissions_per_day, minutes_per_review):
    y = np.asarray(y_val, dtype=bool)
    rows = []
    for capacity in capacities:
        cutoff = capacity_cutoff(train_risk, capacity)
        m = policy_metrics(y, val_risk, cutoff, tradeoff)
        reviews_per_day = m["alerts per 100"] / 100 * admissions_per_day
        rows.append({"capacity per 100": capacity, "cut-off": cutoff, "reviews per 100": m["alerts per 100"],
                     "projected reviews per day": reviews_per_day,
                     "projected senior minutes per day": reviews_per_day * minutes_per_review,
                     "deaths flagged per 1,000 eligible stays": 10 * m["events found per 100"],
                     "deaths missed per 1,000 eligible stays": 10 * m["missed events per 100"],
                     "unnecessary reviews per 1,000 eligible stays": 10 * m["unnecessary reviews per 100"],
                     "net benefit": m["net benefit"], "review all": m["review all"],
                     "beats review-all and review-none": m["net benefit"] > max(m["review all"], 0.0)})
    return pd.DataFrame(rows).set_index("capacity per 100")


def decision_curves(y, scores, grid, capacity_per_100, tradeoff, models=None):
    """Net benefit of every candidate versus review-all/none (left) and the workload each threshold implies (right)."""
    names = _candidates(scores, models)
    net = pd.DataFrame({name: [policy_metrics(y, scores[name], t, t)["net benefit"] for t in grid] for name in names},
                       index=pd.Index(grid, name="threshold"))
    net["review all"] = [policy_metrics(y, scores[names[0]], t, t)["review all"] for t in grid]
    net["review none"] = 0.0
    load = pd.DataFrame({name: [100 * np.mean(scores[name].to_numpy() >= t) for t in grid] for name in names},
                        index=pd.Index(grid, name="threshold"))
    fig, (left, right) = plt.subplots(1, 2, figsize=(13, 4.4), layout="constrained")
    net[names].plot(ax=left)
    net["review all"].plot(ax=left, color="0.35", linestyle="--")
    net["review none"].plot(ax=left, color="0.6", linestyle=":")
    left.axvline(tradeoff, color="0.4", linewidth=0.8)
    left.set(ylim=(-0.012, max(0.01, float(net[names].max().max())) * 1.1), xlabel="Threshold (trade-off)",
             ylabel="Net benefit per stay", title="Decision curves (review-all leaves the view as it turns negative)")
    left.legend(fontsize=8)
    load.plot(ax=right)
    right.axhline(capacity_per_100, color="0.3", linestyle="--", label=f"capacity: {capacity_per_100} per 100")
    right.axvline(tradeoff, color="0.4", linewidth=0.8)
    right.set(xlabel="Threshold", ylabel="Reviews requested per 100 stays", title="Workload at each threshold")
    right.legend(fontsize=8)
    return fig, net, load
