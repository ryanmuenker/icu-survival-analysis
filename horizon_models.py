import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score
from sklearn.model_selection import GridSearchCV, StratifiedKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier


def _specifications(seed):
    return {
        'Logistic': (LogisticRegression(C=1.0, max_iter=1000),
                     {'model__C': [0.1, 1.0, 10.0]}),
        'Tree': (DecisionTreeClassifier(max_depth=2, min_samples_leaf=80, random_state=seed),
                 {'model__max_depth': [2, 3, 4], 'model__min_samples_leaf': [80, 30]}),
        'Forest': (RandomForestClassifier(n_estimators=96, max_features='sqrt', max_depth=3,
                                          min_samples_leaf=40, random_state=seed, n_jobs=1),
                   {'model__max_depth': [3, 6], 'model__min_samples_leaf': [40, 15]}),
    }


def _pipeline(estimator):
    steps = [('impute', SimpleImputer(strategy='median'))]
    if isinstance(estimator, LogisticRegression):
        steps.append(('scale', StandardScaler()))
    return Pipeline([*steps, ('model', estimator)])


def fit_candidates(X_train, y_train, seed):
    """Refit each family's best mean-AP setting; return its pipeline and the full search table."""
    counts = pd.Series(y_train).value_counts(dropna=False)
    if set(counts.index) != {0, 1} or counts.min() < 5:
        raise ValueError('Five-fold stratified AP tuning needs at least five training stays per binary class.')
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=seed)
    folds = list(cv.split(X_train, y_train))
    fitted, rows = {}, []
    for name, (estimator, grid) in _specifications(seed).items():
        search = GridSearchCV(_pipeline(estimator), grid, scoring='average_precision', cv=folds,
                              n_jobs=1, refit=True, error_score='raise')
        search.fit(X_train, y_train)
        fitted[name] = search.best_estimator_
        results = search.cv_results_
        fixed_params = estimator.get_params(deep=False)
        for i, params in enumerate(results['params']):
            settings = {key.removeprefix('model__'): value for key, value in params.items()}
            rows.append({'model': name, 'seed': seed, 'settings': settings,
                         'mean_cv_ap': results['mean_test_score'][i],
                         'fold_sd_ap': results['std_test_score'][i],
                         'fixed': all(fixed_params[k] == v for k, v in settings.items()),
                         'selected': i == search.best_index_})
    return fitted, pd.DataFrame(rows)


def validation_leaves(fitted_tree, X_val, y_val):
    """Trace every learned leaf and attach endpoint counts on the fixed validation stays."""
    imputer, classifier = fitted_tree.named_steps['impute'], fitted_tree.named_steps['model']
    features = imputer.get_feature_names_out()
    tree = classifier.tree_
    leaves = classifier.apply(imputer.transform(X_val))
    observed = pd.DataFrame({'leaf': leaves, 'outcome': np.asarray(y_val)}).groupby('leaf')['outcome']
    counts, events = observed.size(), observed.sum()
    rows = []

    def visit(node, conditions):
        left, right = tree.children_left[node], tree.children_right[node]
        if left == right:
            n, e = int(counts.get(node, 0)), int(events.get(node, 0))
            values = tree.value[node, 0]
            rows.append({'leaf': node, 'rule': ' and '.join(conditions) or 'All stays',
                         'n': n, 'events': e, 'observed_rate': e / n if n else np.nan,
                         'training_prediction': values[1] / values.sum()})
        else:
            feature, cut = features[tree.feature[node]], tree.threshold[node]
            visit(left, (*conditions, f'{feature} <= {cut:g}'))
            visit(right, (*conditions, f'{feature} > {cut:g}'))

    visit(0, ())
    return pd.DataFrame(rows)


def seed_analysis(X_train, y_train, X_val, y_val, main_seed, main_candidates, repeat_seeds):
    """Compare tuned and prespecified same-family AP on unchanged validation rows for every seed."""
    seeds = (main_seed, *repeat_seeds)
    if len(set(seeds)) != len(seeds) or len(seeds) < 2:
        raise ValueError('Use distinct seeds including at least one repeat.')
    rows = []
    for seed in seeds:
        fitted = main_candidates if seed == main_seed else fit_candidates(X_train, y_train, seed)[0]
        for name, (fixed, grid) in _specifications(seed).items():
            tuned = fitted[name]
            tuned_params, fixed_params = tuned.get_params(), fixed.get_params(deep=False)
            settings = {key.removeprefix('model__'): tuned_params[key] for key in grid}
            tuned_ap = average_precision_score(y_val, tuned.predict_proba(X_val)[:, 1])
            if all(fixed_params[k] == v for k, v in settings.items()):
                fixed_ap = tuned_ap
            else:
                baseline = _pipeline(fixed).fit(X_train, y_train)
                fixed_ap = average_precision_score(y_val, baseline.predict_proba(X_val)[:, 1])
            rows.append({'seed': seed, 'model': name, 'settings': settings, 'tuned_ap': tuned_ap,
                         'fixed_ap': fixed_ap, 'gain': tuned_ap - fixed_ap})
    details = pd.DataFrame(rows)
    summary = details.groupby('model', sort=False).agg(mean_gain=('gain', 'mean'),
                                                       min_tuned_ap=('tuned_ap', 'min'),
                                                       max_tuned_ap=('tuned_ap', 'max'))
    summary['tuned_ap_range'] = summary['max_tuned_ap'] - summary['min_tuned_ap']
    return details, summary
