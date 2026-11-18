import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.metrics import average_precision_score, roc_auc_score

from utils import FEATURES


def _probability(model, frame):
    event_column, = np.flatnonzero(model.classes_ == 1)
    return model.predict_proba(frame)[:, event_column]


def _metrics(y, probability):
    return np.array([roc_auc_score(y, probability), average_precision_score(y, probability)])


def _permutation(model_name, matrix, age, service, y, reference, permutations):
    rows = []
    for group in ('Age', 'ICU service'):
        drops = []
        for order in permutations:
            scores = matrix[age[order], service] if group == 'Age' else matrix[age, service[order]]
            drops.append(reference - _metrics(y, scores))
        mean = np.mean(drops, axis=0)
        sd = np.std(drops, axis=0, ddof=1)
        rows.append((model_name, group, mean[0], sd[0], mean[1], sd[1]))
    return rows


def explain_forest(forest, X_train, y_train, X_val, y_val, *, seed, repeats=20, remove_service=True):
    """Explain the fitted four-input forest on validation against all training stays."""
    if tuple(X_train.columns) != FEATURES or tuple(X_val.columns) != FEATURES:
        raise ValueError(f'Expected features {FEATURES} in fitted order.')
    if repeats < 2:
        raise ValueError('Use at least two shuffles to estimate permutation variability.')
    age_name, *service_names = FEATURES
    combined = pd.concat([X_train, X_val], ignore_index=True)
    service_rows = pd.MultiIndex.from_frame(combined[service_names])
    services = service_rows.unique()
    service = services.get_indexer(service_rows)
    age, ages = pd.factorize(combined[age_name], use_na_sentinel=False)
    n = len(X_train)
    at, av = age[:n], age[n:]
    st, sv = service[:n], service[n:]
    grid = pd.DataFrame(np.tile(services.to_frame(index=False).to_numpy(), (len(ages), 1)), columns=service_names)
    grid.insert(0, age_name, np.repeat(ages.to_numpy(), len(services)))
    matrix = _probability(forest, grid).reshape(len(ages), len(services))
    risk = _probability(forest, X_val)
    np.testing.assert_allclose(matrix[av, sv], risk, rtol=0, atol=1e-12)

    base = matrix[at, st].mean()
    train_age_weight = np.bincount(at, minlength=len(ages)) / n
    train_service_weight = np.bincount(st, minlength=len(services)) / n
    age_only = (matrix @ train_service_weight)[av]
    service_only = (train_age_weight @ matrix)[sv]
    phi_age = 0.5 * ((age_only - base) + (risk - service_only))
    phi_service = 0.5 * ((service_only - base) + (risk - age_only))
    local = pd.DataFrame({'base': base, 'Age SHAP': phi_age, 'ICU service SHAP': phi_service,
                          'prediction': risk}, index=X_val.index)
    reconstructed = base + phi_age + phi_service
    np.testing.assert_allclose(reconstructed, risk, rtol=0, atol=1e-12)
    global_shap = local[['Age SHAP', 'ICU service SHAP']].abs().mean().sort_values(ascending=False).to_frame('mean |SHAP|')
    extremes = np.argsort(risk, kind='stable')[[0, -1]]
    examples = pd.concat([X_val, local], axis=1).iloc[extremes].copy()
    examples.insert(0, 'example', ['lowest risk', 'highest risk'])

    observed_services, counts = np.unique(sv, return_counts=True)
    lo, hi = X_train[age_name].quantile([0.05, 0.95])
    age_grid = np.sort(X_train.loc[X_train[age_name].between(lo, hi), age_name].unique())
    ice = pd.DataFrame(matrix[np.ix_(ages.get_indexer(age_grid), observed_services)], index=pd.Index(age_grid, name='Age'))
    def service_label(code):
        values = np.asarray(services[code], dtype=float)
        if np.isnan(values).any():
            return str(tuple(values))
        return '+'.join(name for name, value in zip(service_names, values) if value) or 'Reference (MICU)'

    ice.columns = [f'{service_label(code)} (n={count})' for code, count in zip(observed_services, counts)]
    pdp = (ice @ (counts / len(sv))).rename('Validation PDP')

    rng = np.random.default_rng(seed)
    permuted_train_y = rng.permutation(np.asarray(y_train))
    negative = clone(forest).fit(X_train, permuted_train_y)
    negative_matrix = _probability(negative, grid).reshape(matrix.shape)
    permutations = [rng.permutation(len(X_val)) for _ in range(repeats)]
    performance = []
    importance = []
    real_ranks = pd.Series(risk).rank()
    for label, surface in [('Real forest', matrix), ('Shuffled training labels', negative_matrix)]:
        scores = surface[av, sv]
        metrics = _metrics(y_val, scores)
        performance.append((label, *metrics, pd.Series(scores).rank().corr(real_ranks)))
        importance.extend(_permutation(label, surface, av, sv, y_val, metrics, permutations))
    if remove_service:
        reduced = clone(forest).fit(X_train[[age_name]], y_train)
        scores = _probability(reduced, X_val[[age_name]])
        performance.append(('Age-only refit', *_metrics(y_val, scores), pd.Series(scores).rank().corr(real_ranks)))
    performance = pd.DataFrame(performance, columns=['model', 'AUROC', 'AP', 'risk rank corr vs real']).set_index('model')
    importance = pd.DataFrame(importance, columns=['model', 'group', 'AUROC drop', 'AUROC drop SD', 'AP drop', 'AP drop SD'])
    for metric in ['AUROC', 'AP']:
        importance[f'{metric} rank'] = importance.groupby('model')[f'{metric} drop'].rank(ascending=False, method='min').astype(int)
    return {'local_shap': local, 'global_shap': global_shap, 'examples': examples,
            'max_error': float(np.abs(reconstructed - risk).max()), 'ice': ice, 'pdp': pdp,
            'performance': performance, 'permutation': importance.set_index(['model', 'group'])}
