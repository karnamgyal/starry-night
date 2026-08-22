"""EOG VNL cell radiance forecast with an XGBoost residual regressor.

  python 25_forecast_ml.py toronto
  python 25_forecast_ml.py toronto --force

Fits a per-cell log-linear baseline on 2013–2024 EOG VNL, trains XGBoost on
residuals, and writes proj{2025..2030} plus growth_pct_yr. Drops partial EOG
2012. Year scrubber and Duriscoe use the same years/proj stack.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
from sklearn.metrics import mean_absolute_error, r2_score
from xgboost import XGBRegressor

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_DIR = PIPELINE_DIR.parent
DATA_DIR = REPO_DIR / "web" / "public" / "data"

OBS_YEARS = np.arange(2013, 2025)
PROJ_YEARS = np.arange(2025, 2031)
BACKTEST_LAST_TRAIN = 2021
EPS = 0.01
YEAR_NORM = 2020.0
# Residual shrinks toward the long-term trend each forecast step.
RESID_DECAY = 0.55
N_FEATURES = 10
PROJ_SOURCE = "xgb_resid_eog_vnl"


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
        f.write("\n")
    print(f"wrote {path.relative_to(REPO_DIR)}")


def ols_slope_intercept(log_v: np.ndarray, years: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    x = years - years.mean()
    denom = float(x @ x)
    if denom <= 0:
        slope = np.zeros(log_v.shape[0], dtype=np.float64)
    else:
        slope = (log_v - log_v.mean(axis=1, keepdims=True)) @ x / denom
    intercept = log_v.mean(axis=1) - slope * years.mean()
    return slope, intercept


def fit_trend_through(
    series: dict[int, float], max_year: int
) -> tuple[float, float] | None:
    """Causal log-OLS using observed years <= max_year (at least 3 points)."""
    ys = np.array([y for y in OBS_YEARS if y <= max_year and int(y) in series], dtype=float)
    if len(ys) < 3:
        return None
    vals = np.log(np.array([series[int(y)] for y in ys], dtype=float) + EPS)
    x = ys - ys.mean()
    denom = float(x @ x)
    slope = float(((vals - vals.mean()) @ x) / denom) if denom > 0 else 0.0
    intercept = float(vals.mean() - slope * ys.mean())
    return slope, intercept


def trend_at(slope: float, intercept: float, year: int) -> float:
    return max(float(np.exp(intercept + slope * float(year)) - EPS), 0.0)


def short_slope(series: dict[int, float], year: int) -> float:
    ys = np.array([y for y in range(year - 3, year) if y in series], dtype=float)
    if len(ys) < 2:
        return 0.0
    vs = np.log(np.array([series[int(y)] for y in ys], dtype=float) + EPS)
    x = ys - ys.mean()
    denom = float(x @ x)
    return float(((vs - vs.mean()) @ x) / denom) if denom > 0 else 0.0


def row_features(
    series: dict[int, float],
    year: int,
    lat: float,
    lon: float,
) -> tuple[np.ndarray, float] | None:
    """Features + causal long-term trend level at ``year``. Target residual = y - trend."""
    r1 = series.get(year - 1)
    r2 = series.get(year - 2)
    if r1 is None or r2 is None:
        return None
    fit = fit_trend_through(series, year - 1)
    if fit is None:
        return None
    slope_long, intercept = fit
    trend = trend_at(slope_long, intercept, year)
    trend_prev = trend_at(slope_long, intercept, year - 1)
    resid1 = r1 - trend_prev
    window = [series[y] for y in range(year - 3, year) if y in series]
    if len(window) < 2:
        return None
    feat = np.array(
        [
            r1,
            r2,
            float(np.mean(window)),
            short_slope(series, year),
            slope_long,
            resid1,
            trend,
            lat,
            lon,
            (year - YEAR_NORM) / 10.0,
        ],
        dtype=np.float64,
    )
    return feat, trend


def build_residual_dataset(
    series_list: list[dict[int, float]],
    lats: np.ndarray,
    lons: np.ndarray,
    target_years: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    xs: list[np.ndarray] = []
    ys: list[float] = []
    for i, series in enumerate(series_list):
        for year in target_years:
            if year not in series:
                continue
            packed = row_features(series, int(year), float(lats[i]), float(lons[i]))
            if packed is None:
                continue
            feat, trend = packed
            xs.append(feat)
            ys.append(float(series[int(year)]) - trend)
    if not xs:
        raise RuntimeError("no training rows built — check years coverage")
    return np.vstack(xs), np.asarray(ys, dtype=np.float64)


def fit_model(x: np.ndarray, y: np.ndarray) -> XGBRegressor:
    model = XGBRegressor(
        max_depth=5,
        learning_rate=0.07,
        n_estimators=120,
        reg_lambda=1.0,
        subsample=0.9,
        colsample_bytree=0.9,
        random_state=0,
        n_jobs=4,
        objective="reg:squarederror",
    )
    print(f"  fitting XGBoost residual model on {len(y)} rows…")
    model.fit(x, y)
    return model


def predict_year_residual(
    model: XGBRegressor,
    series_list: list[dict[int, float]],
    lats: np.ndarray,
    lons: np.ndarray,
    year: int,
    *,
    anchor_year: int,
    decay: float = RESID_DECAY,
) -> np.ndarray:
    """Trend + decayed residual; writes into series_list."""
    n = len(series_list)
    feats = np.full((n, N_FEATURES), np.nan, dtype=np.float64)
    trends = np.zeros(n, dtype=np.float64)
    fallback = np.zeros(n, dtype=np.float64)
    ok = np.zeros(n, dtype=bool)
    horizon = max(int(year) - int(anchor_year), 0)
    shrink = decay ** horizon if horizon > 0 else 1.0

    for i, series in enumerate(series_list):
        known = [series[y] for y in sorted(series) if y < year]
        fallback[i] = known[-1] if known else 0.0
        packed = row_features(series, year, float(lats[i]), float(lons[i]))
        if packed is None:
            continue
        feat, trend = packed
        feats[i] = feat
        trends[i] = trend
        ok[i] = True

    preds = fallback.copy()
    if np.any(ok):
        resid = model.predict(feats[ok]) * shrink
        preds[ok] = np.clip(trends[ok] + resid, 0.0, None)
    for i, series in enumerate(series_list):
        series[year] = float(preds[i])
    return preds


def recursive_forecast(
    model: XGBRegressor,
    series_list: list[dict[int, float]],
    lats: np.ndarray,
    lons: np.ndarray,
    years: np.ndarray,
    *,
    anchor_year: int,
) -> np.ndarray:
    out = np.zeros((len(series_list), len(years)), dtype=np.float64)
    for j, year in enumerate(years):
        print(f"  predict {int(year)} (anchor={anchor_year})…")
        out[:, j] = predict_year_residual(
            model, series_list, lats, lons, int(year), anchor_year=anchor_year
        )
    return out


def load_series_from_features(features: list[dict]) -> tuple[
    list[dict[int, float]], np.ndarray, np.ndarray
]:
    series_list: list[dict[int, float]] = []
    lats: list[float] = []
    lons: list[float] = []
    obs_set = set(int(y) for y in OBS_YEARS)
    for props in features:
        years = props.get("years") or {}
        series = {
            int(k): float(v)
            for k, v in years.items()
            if str(k).isdigit() and int(k) in obs_set
        }
        if 2024 not in series and props.get("radiance") is not None:
            series[2024] = float(props["radiance"])
        if len(series) < 3:
            raise RuntimeError(f"cell {props.get('id')} missing EOG years")
        series_list.append(series)
        lon, lat = props["center"]
        lons.append(float(lon))
        lats.append(float(lat))
    return series_list, np.asarray(lats), np.asarray(lons)


def copy_series(series_list: list[dict[int, float]]) -> list[dict[int, float]]:
    return [{k: v for k, v in s.items()} for s in series_list]


def ols_backtest_preds(
    series_list: list[dict[int, float]],
    holdout_years: np.ndarray,
) -> np.ndarray:
    fit_years = OBS_YEARS[OBS_YEARS <= BACKTEST_LAST_TRAIN]
    n = len(series_list)
    mat = np.zeros((n, len(fit_years)), dtype=np.float64)
    for i, series in enumerate(series_list):
        mat[i] = [series[int(y)] for y in fit_years]
    log_v = np.log(mat + EPS)
    slope, intercept = ols_slope_intercept(log_v, fit_years.astype(float))
    preds = np.zeros((n, len(holdout_years)), dtype=np.float64)
    for j, year in enumerate(holdout_years):
        preds[:, j] = np.clip(np.exp(intercept + slope * float(year)) - EPS, 0.0, None)
    return preds


def citywide_means(series_list: list[dict[int, float]], years: np.ndarray) -> list[tuple[int, float]]:
    out = []
    for y in years:
        vals = [s[int(y)] for s in series_list if int(y) in s]
        out.append((int(y), float(np.mean(vals)) if vals else float("nan")))
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city", nargs="?", default="toronto")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    cells_path = DATA_DIR / args.city / "cells.geojson"
    if not cells_path.exists():
        parser.error(f"{cells_path} missing")

    data = json.loads(cells_path.read_text(encoding="utf-8"))
    features = [f["properties"] for f in data["features"]]
    sample_src = (features[0] or {}).get("proj_source")
    if sample_src == PROJ_SOURCE and not args.force:
        print(f"skip {cells_path.name} (proj_source={PROJ_SOURCE}; --force to recompute)")
        return

    series_list, lats, lons = load_series_from_features(features)
    n_cells = len(series_list)
    print(f"{args.city}: {n_cells} cells, train years {OBS_YEARS[0]}-{OBS_YEARS[-1]}")

    holdout = OBS_YEARS[OBS_YEARS > BACKTEST_LAST_TRAIN]
    train_targets = OBS_YEARS[(OBS_YEARS >= 2016) & (OBS_YEARS <= BACKTEST_LAST_TRAIN)]

    # --- Backtest ---
    x_train, y_train = build_residual_dataset(series_list, lats, lons, train_targets)
    bt_model = fit_model(x_train, y_train)
    bt_series = copy_series(series_list)
    for s in bt_series:
        for y in list(s):
            if y > BACKTEST_LAST_TRAIN:
                del s[y]
    ml_holdout = recursive_forecast(
        bt_model, bt_series, lats, lons, holdout, anchor_year=BACKTEST_LAST_TRAIN
    )
    actual = np.zeros_like(ml_holdout)
    for i, series in enumerate(series_list):
        for j, year in enumerate(holdout):
            actual[i, j] = series[int(year)]
    ols_holdout = ols_backtest_preds(series_list, holdout)

    ml_mae = float(mean_absolute_error(actual.ravel(), ml_holdout.ravel()))
    ols_mae = float(mean_absolute_error(actual.ravel(), ols_holdout.ravel()))
    ml_r2 = float(r2_score(actual.ravel(), ml_holdout.ravel()))
    ols_r2 = float(r2_score(actual.ravel(), ols_holdout.ravel()))
    print(
        f"backtest {holdout[0]}-{holdout[-1]}: "
        f"XGB MAE={ml_mae:.3f} R2={ml_r2:.3f} | "
        f"OLS MAE={ols_mae:.3f} R2={ols_r2:.3f}"
    )

    # --- Production ---
    prod_targets = OBS_YEARS[OBS_YEARS >= 2016]
    x_all, y_all = build_residual_dataset(series_list, lats, lons, prod_targets)
    model = fit_model(x_all, y_all)
    prod_series = copy_series(series_list)
    proj_mat = recursive_forecast(
        model, prod_series, lats, lons, PROJ_YEARS, anchor_year=int(OBS_YEARS[-1])
    )

    print("citywide mean radiance:")
    for y, m in citywide_means(series_list, OBS_YEARS[-4:]):
        print(f"  {y} OBS {m:.2f}")
    for j, y in enumerate(PROJ_YEARS):
        print(f"  {int(y)} PRJ {float(proj_mat[:, j].mean()):.2f}")

    metrics = {
        args.city: {
            "method": "XGBoost residual regressor on EOG VNL cell radiance",
            "obs_years": f"{int(OBS_YEARS[0])}-{int(OBS_YEARS[-1])}",
            "dropped_year": 2012,
            "proj_years": f"{int(PROJ_YEARS[0])}-{int(PROJ_YEARS[-1])}",
            "resid_decay": RESID_DECAY,
            "backtest": {
                "train_targets_through": BACKTEST_LAST_TRAIN,
                "holdout_years": [int(y) for y in holdout],
                "xgboost": {"mae": round(ml_mae, 4), "r2": round(ml_r2, 4)},
                "ols_baseline": {"mae": round(ols_mae, 4), "r2": round(ols_r2, 4)},
                "mae_improvement_pct": round(100.0 * (ols_mae - ml_mae) / ols_mae, 2)
                if ols_mae
                else None,
            },
            "n_cells": n_cells,
            "n_train_rows": int(len(y_train)),
            "proj_source": PROJ_SOURCE,
        }
    }
    metrics_path = PIPELINE_DIR / "forecast_metrics.json"
    metrics_path.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {metrics_path.relative_to(PIPELINE_DIR.parent)}")

    for i, feat in enumerate(data["features"]):
        props = feat["properties"]
        series = series_list[i]
        props["years"] = {
            str(y): round(float(series[int(y)]), 3) for y in OBS_YEARS if int(y) in series
        }
        props["proj"] = {
            str(int(y)): round(float(proj_mat[i, j]), 3) for j, y in enumerate(PROJ_YEARS)
        }
        r0 = float(series[int(OBS_YEARS[-1])])
        r1 = float(proj_mat[i, -1])
        years_ahead = float(PROJ_YEARS[-1] - OBS_YEARS[-1])
        if r0 > EPS and r1 >= 0 and years_ahead > 0:
            growth = (math.exp(math.log((r1 + EPS) / (r0 + EPS)) / years_ahead) - 1.0) * 100.0
        else:
            growth = 0.0
        props["growth_pct_yr"] = round(growth, 2)
        props["proj_source"] = PROJ_SOURCE

    write_json(cells_path, data)

    top_path = DATA_DIR / args.city / "top.json"
    if top_path.exists():
        by_id = {f["properties"]["id"]: f["properties"]["growth_pct_yr"] for f in data["features"]}
        top = json.loads(top_path.read_text(encoding="utf-8"))
        for z in top:
            if z.get("id") in by_id:
                z["growth_pct_yr"] = by_id[z["id"]]
        write_json(top_path, top)


if __name__ == "__main__":
    main()
