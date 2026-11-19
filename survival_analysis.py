import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from lifelines import CoxPHFitter, KaplanMeierFitter, NelsonAalenFitter
from lifelines.statistics import logrank_test
from lifelines.utils import restricted_mean_survival_time

from utils import _wilson, cox_death_risk


def age_survival(train, horizon):
    death = train.event_type.eq(1)
    older = train.Age.ge(65)
    fig, (km_ax, hazard_ax, log_ax) = plt.subplots(1, 3, figsize=(14, 4), layout="constrained")
    age_rows = []
    for name, mask in (("Under 65", ~older), ("65 and older", older)):
        time, event = train.time_days[mask], death[mask]
        km = KaplanMeierFitter(label=name).fit(time, event)
        km.plot_survival_function(ax=km_ax)
        survival = km.survival_function_.iloc[:, 0]
        finite = survival[(survival > 0) & (survival < 1) & (survival.index <= 30)]
        log_ax.step(np.log(finite.index), np.log(-np.log(finite)), where="post", label=name)
        n, deaths = len(time), int((event & time.le(horizon)).sum())
        lower, upper = _wilson(deaths, n)
        age_rows.append({"age group": name, "n": n, "deaths by horizon": deaths,
                         "net RMST (days)": restricted_mean_survival_time(km, t=horizon),
                         "1 − KM": 1 - km.predict(horizon), "death CIF": deaths / n,
                         "CIF lower 95%": lower, "CIF upper 95%": upper})
    age_table = pd.DataFrame(age_rows).set_index("age group")
    test = logrank_test(train.time_days[~older], train.time_days[older],
                        event_observed_A=death[~older], event_observed_B=death[older])
    contrast = pd.Series({"log-rank χ² (full follow-up)": test.test_statistic,
                          "log-rank p": test.p_value,
                          "net RMST difference (older − younger, days)": age_table["net RMST (days)"].diff().iloc[-1]},
                         name="Age contrast")
    na = NelsonAalenFitter(nelson_aalen_smoothing=False, label="All training stays").fit(train.time_days, death)
    na.plot_cumulative_hazard(ax=hazard_ax)
    endpoints = sorted({0, horizon, 14, 30})
    periods = []
    for left, right in zip(endpoints, endpoints[1:]):
        events = train.time_days.gt(left) & train.time_days.le(right) & death
        periods.append({"window (days)": f"({left}, {right}]", "at risk after start": int(train.time_days.gt(left).sum()),
                        "deaths": int(events.sum()), "mean hazard increment/day": (na.predict(right) - na.predict(left)) / (right - left)})
    km_ax.set(xlim=(0, 30), xlabel="Days since admission", ylabel="Death-specific net survival", title="KM by age")
    hazard_ax.set(xlim=(0, 30), xlabel="Days since admission", ylabel="Cumulative death hazard", title="Nelson–Aalen")
    log_ax.set(xlabel="log(days since admission)", ylabel="log(−log(net survival))", title="Age PH check through day 30")
    log_ax.legend()
    return age_table, contrast, pd.DataFrame(periods).set_index("window (days)")


_CONTRASTS = {"Age": "Age (+10 years)", "CCU": "CCU vs MICU", "CSRU": "CSRU vs MICU", "SICU": "SICU vs MICU"}


def _hr_table(model):
    log_hr = model.summary[["coef", "coef lower 95%", "coef upper 95%"]].copy()
    log_hr.loc["Age"] *= 10
    return np.exp(log_hr).set_axis(["HR", "lower 95%", "upper 95%"], axis=1).rename(index=_CONTRASTS)


def hazard_ratio_forest(cox_age, models):
    tables = {"Death, age only": _hr_table(cox_age), "Death, adjusted": _hr_table(models["died"]),
              "Discharge, adjusted": _hr_table(models["discharged"])}
    fig, ax = plt.subplots(figsize=(8, 4.5), layout="constrained")
    position = 0
    labels = []
    for name, table in tables.items():
        locations = np.arange(position, position + len(table))
        hr = table["HR"].to_numpy()
        errors = np.stack((hr - table["lower 95%"].to_numpy(), table["upper 95%"].to_numpy() - hr))
        ax.errorbar(hr, locations, xerr=errors, fmt="o", capsize=3, label=name)
        labels.extend(table.index)
        position += len(table)
    ax.axvline(1, linestyle="--", color="0.5")
    ax.set(xscale="log", yticks=range(position), yticklabels=labels, xlabel="Cause-specific hazard ratio (95% CI, log scale)")
    ax.invert_yaxis()
    ax.legend(loc="upper left", bbox_to_anchor=(1, 1))
    return pd.concat(tables, names=["model", "contrast"])


def ph_residual_plot(cox_data, models):
    fig, axes = plt.subplots(2, 2, figsize=(11, 6), layout="constrained")
    edges = [0, 3, 7, 14, 30, np.inf]
    labels = ["1–3", "4–7", "8–14", "15–30", ">30"]
    for cause, model in models.items():
        frame = cox_data[[*model.params_.index, "time", cause]]
        residuals = model.compute_residuals(frame, kind="scaled_schoenfeld")
        period = pd.cut(frame.loc[residuals.index, "time"], bins=edges, labels=labels)
        means = residuals.groupby(period, observed=False).mean()
        means["Age"] *= 10
        for ax, feature in zip(axes.flat, _CONTRASTS):
            ax.plot(np.arange(len(labels)), means[feature], marker="o", label=cause)
    for ax, feature in zip(axes.flat, _CONTRASTS):
        ax.axhline(0, color="0.5", linestyle="--")
        ax.set(xticks=np.arange(len(labels)), xticklabels=labels, title=_CONTRASTS[feature], xlabel="Event day")
    axes[0, 0].legend()
    fig.supylabel("Mean scaled Schoenfeld residual")
    return fig


def validation_risk_groups(train_cif, val_cif, val_y):
    cutoffs = pd.Series(np.quantile(train_cif, [1/3, 2/3]), index=["Lower third", "Upper third"], name="Training CIF cutoff")
    groups = np.searchsorted(cutoffs.to_numpy(), val_cif, side="left")
    observed = np.asarray(val_y, dtype=bool)
    rows = []
    for i, label in enumerate(("Low", "Middle", "High")):
        subset = groups == i
        n, events = int(subset.sum()), int(observed[subset].sum())
        lower, upper = _wilson(events, n)
        rows.append({"group": label, "n": n, "deaths": events, "mean forecast": np.mean(np.asarray(val_cif)[subset]) if n else np.nan,
                     "observed CIF": events / n if n else np.nan, "lower 95%": lower, "upper 95%": upper})
    return cutoffs, pd.DataFrame(rows).set_index("group")


def discharge_sensitivity(cox_data, models, xv, val, horizon, reference_cif):
    cols = [*models["discharged"].params_.index, "time", "discharged"]
    early = cox_data[cols].copy()
    beyond = early.time.gt(horizon)
    late = early.loc[beyond].copy()
    late["time"] -= horizon
    early.loc[beyond, "time"] = horizon
    early.loc[beyond, "discharged"] = False
    period_tables = {}
    fitted = {}
    for name, frame in (("Early", early), ("Late", late)):
        fit = CoxPHFitter().fit(frame, "time", "discharged")
        fitted[name] = fit
        period_tables[name] = _hr_table(fit).assign(stays=len(frame), discharges=int(frame.discharged.sum()))
    last_day = cox_data.loc[~beyond, "time"].max()
    alternative = cox_death_risk({"died": models["died"], "discharged": fitted["Early"]}, xv, last_day)
    death_model = models["died"]
    baseline = death_model.baseline_cumulative_hazard_.iloc[:, 0].loc[:last_day].iloc[-1]
    net = -np.expm1(-baseline * death_model.predict_partial_hazard(xv).to_numpy())
    outcome = (val.time_days.le(horizon) & val.event_type.eq(1)).to_numpy(dtype=float)
    reference = np.asarray(reference_cif)
    delta = alternative - reference
    brier = np.mean((reference - outcome)**2)
    alt_brier = np.mean((alternative - outcome)**2)
    summary = pd.Series({"observed validation CIF": outcome.mean(), "mean death-only net risk": net.mean(),
                         "mean original CIF": reference.mean(), "mean early-fit CIF": alternative.mean(),
                         "mean absolute change": np.abs(delta).mean(), "90th percentile absolute change": np.quantile(np.abs(delta), 0.90),
                         "largest absolute change": np.abs(delta).max(), "original Brier": brier,
                         "early-fit Brier": alt_brier, "Brier change (early − original)": alt_brier - brier}, name=f"Day {horizon}")
    i = np.argmax(np.abs(delta))
    case = val.iloc[[i]][["recordid", *xv.columns]].assign(death_only_net=net[i], original_CIF=reference[i], early_fit_CIF=alternative[i],
                                                           difference=delta[i], observed_death=int(outcome[i]))
    return pd.concat(period_tables, names=["discharge period", "contrast"]), summary, case
