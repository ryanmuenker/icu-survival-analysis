import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from lifelines import CoxPHFitter, KaplanMeierFitter, NelsonAalenFitter
from lifelines.statistics import logrank_test, multivariate_logrank_test, proportional_hazard_test
from lifelines.utils import restricted_mean_survival_time
from sklearn.impute import SimpleImputer
from sklearn.metrics import roc_auc_score

from utils import _wilson, capacity_cutoff, cox_death_risk, model_features, policy_metrics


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


def _service_labels(frame):
    """ICU service of each stay; all three indicators zero means the medical ICU (the reference)."""
    return np.select([frame["CCU"].eq(1), frame["CSRU"].eq(1), frame["SICU"].eq(1)], ["CCU", "CSRU", "SICU"],
                     "MICU (reference)")


def competing_risk_summary(train, days=(7, 14, 30)):
    """Where every training stay is on each day: died in hospital, discharged alive, or still in hospital.

    With complete hospital outcomes the death CIF on day d is simply deaths by d divided by all stays.
    1 - KM is shown next to it because it treats discharge as censoring and so overstates in-hospital risk.
    """
    death, discharge, time = train["event_type"].eq(1), train["event_type"].eq(2), train["time_days"]
    km = KaplanMeierFitter().fit(time, death)
    grid = np.arange(0, 31)
    curves = pd.DataFrame({"died in hospital": [(death & time.le(d)).mean() for d in grid],
                           "discharged alive": [(discharge & time.le(d)).mean() for d in grid]},
                          index=pd.Index(grid, name="day"))
    curves["still in hospital"] = 1 - curves.sum(axis=1)
    one_minus_km = 1 - km.predict(grid).to_numpy()
    fig, (left, right) = plt.subplots(1, 2, figsize=(13, 4.2), layout="constrained")
    left.stackplot(grid, curves.T.to_numpy(), labels=list(curves.columns), colors=["#c2410c", "#2563eb", "#d1d5db"])
    left.set(xlim=(0, 30), ylim=(0, 1), xlabel="Days since ICU admission", ylabel="Share of all training stays",
             title="Every stay ends one of two ways")
    left.legend(loc="center right", fontsize=8)
    right.step(grid, curves["died in hospital"], where="post", color="#c2410c", label="Death CIF (real in-hospital risk)")
    right.step(grid, one_minus_km, where="post", color="#c2410c", linestyle="--",
               label="1 - KM (as if nobody were discharged)")
    right.set(xlim=(0, 30), xlabel="Days since ICU admission", ylabel="Risk of in-hospital death",
              title="1 - KM drifts above the real risk as discharges pile up")
    right.legend(fontsize=8)
    table = pd.DataFrame([{
        "day": d, "died in hospital (death CIF)": curves.loc[d, "died in hospital"],
        "discharged alive (discharge CIF)": curves.loc[d, "discharged alive"],
        "still in hospital": curves.loc[d, "still in hospital"], "1 - KM": one_minus_km[d],
        "1 - KM / death CIF": one_minus_km[d] / curves.loc[d, "died in hospital"],
        "at risk just before day": int(time.ge(d).sum()),
        "net RMST to day (days)": restricted_mean_survival_time(km, t=d),
    } for d in days]).set_index("day")
    return table, fig


def service_survival(train, horizon):
    """Day-`horizon` death CIF by ICU service (Wilson 95% CI), KM curves and log-rank tests on training stays."""
    death = train["event_type"].eq(1)
    service = pd.Series(_service_labels(train), index=train.index)
    fig, ax = plt.subplots(figsize=(7.5, 4.2), layout="constrained")
    rows = []
    for name in ["MICU (reference)", "CCU", "CSRU", "SICU"]:
        mask = service.eq(name)
        time, event = train["time_days"][mask], death[mask]
        km = KaplanMeierFitter(label=name).fit(time, event)
        km.plot_survival_function(ax=ax, ci_show=False)
        n, deaths = int(mask.sum()), int((event & time.le(horizon)).sum())
        low, high = _wilson(deaths, n)
        rows.append({"ICU service": name, "stays": n, f"deaths by day {horizon}": deaths,
                     f"day-{horizon} death CIF": deaths / n, "CIF lower 95%": low, "CIF upper 95%": high,
                     f"net RMST to day {horizon} (days)": restricted_mean_survival_time(km, t=horizon)})
    full = multivariate_logrank_test(train["time_days"], service, death)
    window = multivariate_logrank_test(train["time_days"].clip(upper=horizon), service, death & train["time_days"].le(horizon))
    tests = pd.DataFrame([{"follow-up": "all days", "chi-square": full.test_statistic, "df": full.degrees_of_freedom, "p": full.p_value},
                          {"follow-up": f"days 0-{horizon} only", "chi-square": window.test_statistic,
                           "df": window.degrees_of_freedom, "p": window.p_value}]).set_index("follow-up")
    ax.set(xlim=(0, 30), xlabel="Days since ICU admission", ylabel="Death-specific net survival",
           title="KM by ICU service (live discharge censored)")
    return pd.DataFrame(rows).set_index("ICU service"), tests, fig


def _cif_from_cumulative_hazards(death_hazard, discharge_hazard):
    """Two-cause CIF from cumulative hazards on a shared daily grid (rows are days, columns are stays)."""
    death_step = np.diff(death_hazard, axis=0, prepend=0)
    discharge_step = np.diff(discharge_hazard, axis=0, prepend=0)
    total = death_step + discharge_step
    prior = np.cumsum(total, axis=0) - total
    share = np.divide(death_step, total, out=np.zeros_like(death_step), where=total > 0)
    return (np.exp(-prior) * -np.expm1(-total) * share).sum(axis=0)


def discharge_ph_remedy(cox_data, models, xv, val, horizon, reference_cif):
    """How much do the proportional-hazards (PH) problems matter for the day-`horizon` death risk?

    1. PH p-values on four time scales (rank, Kaplan-Meier, log, identity) for the death model, the original discharge
       model and a discharge model stratified by ICU service. A small p on most scales means the effect changes over
       the stay; a pass on one scale only is not reassuring.
    2. The age effect on discharge in the first `horizon` days versus later (stratified fits): a period-specific
       (piecewise) age effect is the remedy for an effect that changes over time.
    3. The day-`horizon` death CIF recomputed with the stratified discharge model from daily cumulative hazards. As a
       code check, the same recomputation with the original discharge model must reproduce `reference_cif`.
    """
    transforms = ("rank", "km", "log", "identity")
    strat = pd.DataFrame({"Age": cox_data["Age"], "service": _service_labels(cox_data), "time": cox_data["time"],
                          "discharged": cox_data["discharged"]})
    stratified = CoxPHFitter().fit(strat, "time", "discharged", strata=["service"])
    fits = {
        "death model": (models["died"], cox_data[[*models["died"].params_.index, "time", "died"]]),
        "discharge model": (models["discharged"], cox_data[[*models["discharged"].params_.index, "time", "discharged"]]),
        "discharge model stratified by ICU service": (stratified, strat),
    }
    rows = []
    for name, (fit, frame) in fits.items():
        tests = {scale: proportional_hazard_test(fit, frame, time_transform=scale).summary["p"] for scale in transforms}
        for covariate in fit.params_.index:
            rows.append({"model": name, "covariate": covariate,
                         **{f"p ({scale})": tests[scale].loc[covariate] for scale in transforms}})
    ph = pd.DataFrame(rows).set_index(["model", "covariate"])
    ph["scales with p < 0.05"] = (ph < 0.05).sum(axis=1).astype(str) + " of 4"

    beyond = strat["time"].gt(horizon)
    early = strat.copy()
    early.loc[beyond, "time"], early.loc[beyond, "discharged"] = horizon, False
    late = strat.loc[beyond].copy()
    late["time"] -= horizon
    periods = []
    for label, frame in ((f"days 0-{horizon}", early), (f"after day {horizon} (still in hospital)", late)):
        row = CoxPHFitter().fit(frame, "time", "discharged", strata=["service"]).summary.loc["Age"]
        periods.append({"period": label, "stays": len(frame), "discharges": int(frame["discharged"].sum()),
                        "discharge HR per +10 years": np.exp(10 * row["coef"]),
                        "lower 95%": np.exp(10 * row["coef lower 95%"]), "upper 95%": np.exp(10 * row["coef upper 95%"])})
    age_by_period = pd.DataFrame(periods).set_index("period")

    grid = np.arange(0, horizon + 1)
    death_hazard = models["died"].predict_cumulative_hazard(xv, times=grid)[xv.index].to_numpy()
    frame = pd.DataFrame({"Age": xv["Age"].to_numpy(), "service": _service_labels(xv)}, index=xv.index)
    stratified_hazard = stratified.predict_cumulative_hazard(frame, times=grid)[xv.index]
    per_service = pd.concat([stratified.predict_cumulative_hazard(group, times=grid)
                             for _, group in frame.groupby("service")], axis=1)[xv.index]
    remedied = _cif_from_cumulative_hazards(death_hazard, stratified_hazard.to_numpy())
    check = _cif_from_cumulative_hazards(death_hazard,
                                         models["discharged"].predict_cumulative_hazard(xv, times=grid)[xv.index].to_numpy())
    reference = np.asarray(reference_cif)
    outcome = (val["time_days"].le(horizon) & val["event_type"].eq(1)).to_numpy(dtype=float)
    change = remedied - reference
    summary = pd.Series({
        "code check: recomputed original CIF equals Step 7 CIF": bool(np.allclose(check, reference, atol=1e-10)),
        "code check: stratified hazards match each stay's own service": bool(np.allclose(stratified_hazard, per_service)),
        "mean absolute change (percentage points)": 100 * np.abs(change).mean(),
        "largest absolute change (percentage points)": 100 * np.abs(change).max(),
        "original Brier": np.mean((reference - outcome) ** 2), "stratified-discharge Brier": np.mean((remedied - outcome) ** 2),
        "original AUROC": roc_auc_score(outcome, reference), "stratified-discharge AUROC": roc_auc_score(outcome, remedied),
    }, name=f"Day {horizon}, validation stays")
    return ph, age_by_period, summary, remedied


def clock_policy_sensitivity(train, validation, capacity_per_100, tradeoff, horizon):
    """Refit the Cox CIF and its training capacity cut-off under each day-`horizon` clock, then judge each on validation.

    The recorded clock times a death by its recorded death day; the length-of-stay clock times every stay by its
    hospital exit day. Each clock gets its own models, its own cut-off from training scores and its own labels.
    """
    pre = SimpleImputer(strategy="median").set_output(transform="pandas")
    xt, xv = pre.fit_transform(model_features(train)), pre.transform(model_features(validation))
    clocks = {"recorded death day": "time_days", "length-of-stay clock": "Length_of_stay"}
    rows = {}
    for name, column in clocks.items():
        data = xt.assign(time=train[column], died=train["event_type"].eq(1), discharged=train["event_type"].eq(2))
        models = {event: CoxPHFitter().fit(data[[*xt.columns, "time", event]], "time", event)
                  for event in ("died", "discharged")}
        cutoff = capacity_cutoff(cox_death_risk(models, xt, horizon), capacity_per_100)
        y = validation["event_type"].eq(1) & validation[column].le(horizon)
        result = policy_metrics(y, cox_death_risk(models, xv, horizon), cutoff, tradeoff)
        rows[name] = {
            f"validation deaths by day {horizon}": int(y.sum()),
            "alert cut-off (training scores)": cutoff,
            "flags per 1,000": 10 * result["alerts per 100"],
            "deaths flagged per 1,000": 10 * result["events found per 100"],
            "deaths missed per 1,000": 10 * result["missed events per 100"],
            f"flags without a day-{horizon} death per 1,000": 10 * result["unnecessary reviews per 100"],
            "net benefit": result["net benefit"],
            "review all": result["review all"],
            "within capacity on average": bool(result["alerts per 100"] <= capacity_per_100),
            "beats review-all and review-none": bool(result["net benefit"] > max(result["review all"], 0)),
        }
    return pd.DataFrame.from_dict(rows, orient="index").rename_axis("clock")
