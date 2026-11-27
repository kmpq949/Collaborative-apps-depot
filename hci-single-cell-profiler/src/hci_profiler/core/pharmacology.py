"""Bounded 4PL dose-response fitting, potency/efficacy/AUC/GI50/GR50 metrics, unit-aware bootstrapping, and curve flags."""

from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
from scipy.optimize import least_squares

from hci_profiler.core.models import CurveRequest
from hci_profiler.core.units import from_molar, molar_to_p_metric

FORMULAS_DOCUMENTATION = {
    "four_parameter_logistic": (
        "y(log10_M) = bottom + (top - bottom) / (1 + 10^((log10_M - log10_ec50) * hill_slope)) "
        "for decreasing curves (hill_slope > 0 => response decreases from top to bottom as dose increases); "
        "for increasing curves: y(log10_M) = bottom + (top - bottom) / (1 + 10^((log10_ec50 - log10_M) * hill_slope))."
    ),
    "relative_vs_absolute_50": (
        "Relative IC50/EC50 is the concentration producing 50% of the FITTED response span: y = (top + bottom) / 2. "
        "Absolute 50% inhibition (abs_IC50) is the concentration where normalized response crosses 50% of the vehicle control "
        "(y = 50% on percent-of-control scale, or y = 0.5 * vehicle_median on raw scale), which only exists when the fitted curve spans that level."
    ),
    "p_metric": "pEC50 or pIC50 = -log10(EC50_molar), always computed in Molar (M) units.",
    "auc": (
        "Trapezoidal Area Under the Response Curve (and Area Over the Curve / Activity Area) integrated over "
        "log10(Molar) concentration across the declared [min_log10_M, max_log10_M] range, also normalized by range width."
    ),
    "gi50": (
        "GI50 (50% Growth Inhibition) requires T0 (time-zero) and vehicle control measurements: "
        "percent_growth(c) = 100 * (N(c) - N_T0) / (N_veh - N_T0) for N(c) >= N_T0, "
        "and 100 * (N(c) - N_T0) / N_T0 for N(c) < N_T0; GI50 is the dose where percent_growth = 50%."
    ),
    "gr50": (
        "GR50 (Hafner Growth Rate 50%) requires T0 and vehicle control measurements with N_veh > N_T0 > 0: "
        "GR(c) = 2^(log2(N(c) / N_T0) / log2(N_veh / N_T0)) - 1; GR50 is the dose where GR(c) = 0.5."
    ),
}


def four_pl_eval(
    log10_x: np.ndarray,
    bottom: float,
    top: float,
    log10_ec50: float,
    hill: float,
    direction: str = "decreasing",
) -> np.ndarray:
    """Evaluate 4-parameter logistic curve with overflow-safe exponent clipping."""
    if direction == "decreasing":
        expo = np.clip((log10_x - log10_ec50) * hill, -40.0, 40.0)
    else:
        expo = np.clip((log10_ec50 - log10_x) * hill, -40.0, 40.0)
    return bottom + (top - bottom) / (1.0 + np.power(10.0, expo))


def _fit_4pl_core(
    log_doses: np.ndarray,
    y: np.ndarray,
    direction: str = "decreasing",
    constrain_bottom: Optional[tuple[float, float]] = None,
    constrain_top: Optional[tuple[float, float]] = None,
) -> tuple[Optional[np.ndarray], bool, str]:
    """Fit bounded 4PL via Trust Region Reflective nonlinear least squares with documented initialization."""
    if len(log_doses) < 4:
        return None, False, "Fewer than 4 positive-dose wells."

    d_min, d_max = float(np.min(log_doses)), float(np.max(log_doses))
    y_min, y_max = float(np.min(y)), float(np.max(y))
    y_span = max(abs(y_max - y_min), 1e-6)

    # Documented initialization from low-dose & high-dose medians
    unique_d = np.sort(np.unique(log_doses))
    low_y = float(np.median(y[log_doses <= unique_d[min(1, len(unique_d) - 1)]]))
    high_y = float(np.median(y[log_doses >= unique_d[max(0, len(unique_d) - 2)]]))

    if direction == "decreasing":
        init_top = max(low_y, y_max)
        init_bottom = min(high_y, y_min)
    else:
        init_bottom = min(low_y, y_min)
        init_top = max(high_y, y_max)

    if init_top <= init_bottom + 1e-9:
        init_top = y_max + 0.05 * y_span
        init_bottom = y_min - 0.05 * y_span

    mid_y = 0.5 * (init_top + init_bottom)
    # Initial log10_ec50: dose closest to mid_y
    dose_meds = np.array([float(np.median(y[log_doses == ud])) for ud in unique_d])
    mid_idx = int(np.argmin(np.abs(dose_meds - mid_y)))
    init_log_ec50 = float(unique_d[mid_idx])
    init_hill = 1.0

    # Parameter bounds: [bottom, top, log10_ec50, hill]
    b_lo = constrain_bottom[0] if constrain_bottom else (y_min - 0.5 * y_span)
    b_hi = constrain_bottom[1] if constrain_bottom else (y_max + 0.5 * y_span)
    t_lo = constrain_top[0] if constrain_top else (y_min - 0.5 * y_span)
    t_hi = constrain_top[1] if constrain_top else (y_max + 0.5 * y_span)

    # Ensure lower < upper
    if b_lo >= b_hi:
        b_hi = b_lo + 1e-4
    if t_lo >= t_hi:
        t_hi = t_lo + 1e-4

    # Allow log10_ec50 up to 2.0 log units beyond tested range so out-of-range potency can be detected & flagged
    ec_lo = d_min - 2.0
    ec_hi = d_max + 2.0
    h_lo, h_hi = 0.2, 6.0

    p0 = np.array(
        [
            np.clip(init_bottom, b_lo + 1e-6, b_hi - 1e-6),
            np.clip(init_top, t_lo + 1e-6, t_hi - 1e-6),
            np.clip(init_log_ec50, ec_lo + 1e-6, ec_hi - 1e-6),
            np.clip(init_hill, h_lo + 1e-6, h_hi - 1e-6),
        ],
        dtype=np.float64,
    )

    def residuals(params: np.ndarray) -> np.ndarray:
        b, t, lec, h = params
        pred = four_pl_eval(log_doses, b, t, lec, h, direction=direction)
        return pred - y

    try:
        res = least_squares(
            residuals,
            p0,
            bounds=([b_lo, t_lo, ec_lo, h_lo], [b_hi, t_hi, ec_hi, h_hi]),
            method="trf",
            max_nfev=4000,
        )
        if not res.success or not np.all(np.isfinite(res.x)):
            return None, False, f"Optimizer did not converge: {res.message}"
        return np.asarray(res.x, dtype=np.float64), True, "converged"
    except Exception as exc:
        return None, False, f"Optimization error: {exc}"


def _solve_absolute_crossing(
    bottom: float,
    top: float,
    log10_ec50: float,
    hill: float,
    target_y: float,
    direction: str,
) -> Optional[float]:
    """Solve 4PL equation for exact log10(M) where y = target_y (e.g., absolute 50% inhibition)."""
    lo, hi = min(bottom, top), max(bottom, top)
    if not (lo < target_y < hi):
        return None
    if abs(top - bottom) <= 1e-12:
        return None
    ratio = (top - bottom) / (target_y - bottom) - 1.0
    if ratio <= 0:
        return None
    delta = math.log10(ratio) / max(hill, 1e-9)
    return (log10_ec50 + delta) if direction == "decreasing" else (log10_ec50 - delta)


def _compute_trapezoidal_auc(
    log_doses_sorted: np.ndarray,
    y_means_sorted: np.ndarray,
    log_range: Optional[tuple[float, float]] = None,
    baseline_ref: Optional[float] = None,
) -> dict[str, Any]:
    """Compute AUC and Activity Area over a declared log10(M) range."""
    if len(log_doses_sorted) < 2:
        return {
            "auc_raw": None,
            "auc_normalized_by_range": None,
            "activity_area": None,
            "log10_m_range": None,
            "range_width_log10": None,
            "common_range_clipped": False,
        }
    xs = log_doses_sorted
    ys = y_means_sorted
    clipped = False
    if log_range is not None:
        r_lo, r_hi = float(log_range[0]), float(log_range[1])
        # Interpolate endpoints if range lies inside tested bounds
        if r_lo >= xs[0] and r_hi <= xs[-1] and r_hi > r_lo:
            inner_mask = (xs > r_lo) & (xs < r_hi)
            grid_x = np.concatenate([[r_lo], xs[inner_mask], [r_hi]])
            grid_y = np.interp(grid_x, xs, ys)
            xs, ys = grid_x, grid_y
            clipped = True

    width = float(xs[-1] - xs[0])
    if width <= 1e-12:
        return {
            "auc_raw": None,
            "auc_normalized_by_range": None,
            "activity_area": None,
            "log10_m_range": [float(xs[0]), float(xs[-1])],
            "range_width_log10": 0.0,
            "common_range_clipped": clipped,
        }
    auc_raw = float(np.trapezoid(ys, xs))
    auc_norm = float(auc_raw / width)
    activity_area = float(baseline_ref - auc_norm) if baseline_ref is not None else None
    return {
        "auc_raw": round(auc_raw, 6),
        "auc_normalized_by_range": round(auc_norm, 6),
        "activity_area": round(activity_area, 6) if activity_area is not None else None,
        "log10_m_range": [round(float(xs[0]), 6), round(float(xs[-1]), 6)],
        "range_width_log10": round(width, 6),
        "common_range_clipped": clipped,
    }


def _detect_experimental_units(wells: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """Determine the highest-level independent experimental unit present across wells."""
    for col in ("replicate", "batch", "plate_id"):
        vals = sorted({str(w.get(col) or "").strip() for w in wells if str(w.get(col) or "").strip()})
        if len(vals) >= 2:
            return col, vals
    return "well", [f"{w.get('plate_id')}:{w.get('well')}" for w in wells]


def fit_dose_response_curve(
    well_profiles: list[dict[str, Any]],
    request: CurveRequest,
) -> dict[str, Any]:
    """Fit a bounded 4PL dose-response curve using wells as default fitting units and unit-aware bootstrapping.

    Positive doses are modeled on a log10(Molar) scale; zero-dose vehicle controls are kept separate
    and preserved in both plots and exported curve inputs.
    """
    # Filter wells for this model & time point
    scoped = [
        w
        for w in well_profiles
        if (not request.cell_model or str(w.get("cell_model") or "") == request.cell_model)
        and (not request.time_point or str(w.get("time_point") or "") == request.time_point)
    ]

    # Vehicle baseline wells (per-plate median map + global median)
    veh_wells = [
        w
        for w in scoped
        if w.get("control_type") == request.control_baseline
        and w.get(request.endpoint) is not None
        and math.isfinite(float(w[request.endpoint]))
    ]
    t0_wells = [
        w
        for w in scoped
        if w.get("control_type") == "time_zero"
        and w.get(request.endpoint) is not None
        and math.isfinite(float(w[request.endpoint]))
    ]

    plate_veh_med: dict[str, float] = {}
    for w in veh_wells:
        plate_veh_med.setdefault(str(w["plate_id"]), []).append(float(w[request.endpoint]))  # type: ignore[arg-type]
    plate_veh_med = {k: float(np.median(v)) for k, v in plate_veh_med.items()}  # type: ignore[arg-type]
    global_veh_med = float(np.median([float(w[request.endpoint]) for w in veh_wells])) if veh_wells else None
    global_t0_med = float(np.median([float(w[request.endpoint]) for w in t0_wells])) if t0_wells else None

    # Treatment wells for the requested compound
    comp_wells = [
        w
        for w in scoped
        if str(w.get("compound") or "") == request.compound
        and w.get("control_type") not in {"blank", "time_zero"}
        and w.get(request.endpoint) is not None
        and math.isfinite(float(w[request.endpoint]))
    ]

    def _transform_response(raw_val: float, plate_id: str) -> float:
        base = plate_veh_med.get(plate_id, global_veh_med)
        if request.normalization == "percent_of_control" and base is not None and abs(base) > 1e-12:
            return 100.0 * (raw_val / base)
        if request.normalization == "percent_inhibition" and base is not None and abs(base) > 1e-12:
            return 100.0 * (1.0 - raw_val / base)
        return raw_val

    # Separate positive-dose wells from zero-dose wells
    pos_well_records: list[dict[str, Any]] = []
    zero_well_records: list[dict[str, Any]] = []

    for w in comp_wells:
        cm = w.get("concentration_molar")
        raw_y = float(w[request.endpoint])
        y_val = _transform_response(raw_y, str(w["plate_id"]))
        item = {
            "plate_id": w["plate_id"],
            "well": w["well"],
            "compound": request.compound,
            "control_type": w.get("control_type", "treatment"),
            "cell_model": w.get("cell_model", ""),
            "time_point": w.get("time_point", ""),
            "replicate": w.get("replicate", ""),
            "batch": w.get("batch", ""),
            "concentration_molar": float(cm) if cm is not None else None,
            "concentration_display": from_molar(float(cm), request.concentration_unit) if cm is not None else None,
            "concentration_unit": request.concentration_unit,
            "log10_molar": math.log10(float(cm)) if (cm is not None and float(cm) > 0) else None,
            "raw_response": raw_y,
            "response": y_val,
            "cell_count": w.get("cell_count"),
        }
        if cm is not None and float(cm) > 0:
            pos_well_records.append(item)
        else:
            zero_well_records.append(item)

    # Also build zero-dose vehicle reference records for plotting separately
    vehicle_plot_records: list[dict[str, Any]] = []
    for w in veh_wells:
        raw_y = float(w[request.endpoint])
        vehicle_plot_records.append(
            {
                "plate_id": w["plate_id"],
                "well": w["well"],
                "compound": w.get("compound", "DMSO"),
                "control_type": "vehicle",
                "replicate": w.get("replicate", ""),
                "batch": w.get("batch", ""),
                "concentration_molar": 0.0,
                "concentration_display": 0.0,
                "concentration_unit": request.concentration_unit,
                "raw_response": raw_y,
                "response": _transform_response(raw_y, str(w["plate_id"])),
                "cell_count": w.get("cell_count"),
            }
        )

    # Observed replicate summaries by dose
    dose_groups: dict[float, list[float]] = {}
    for rec in pos_well_records:
        dose_groups.setdefault(float(rec["log10_molar"]), []).append(float(rec["response"]))

    sorted_log_doses = np.array(sorted(dose_groups.keys()), dtype=np.float64)
    replicate_summaries = []
    for ld in sorted_log_doses:
        vals = np.array(dose_groups[float(ld)], dtype=np.float64)
        molar_c = 10.0 ** float(ld)
        replicate_summaries.append(
            {
                "log10_molar": float(ld),
                "concentration_molar": molar_c,
                "concentration_display": from_molar(molar_c, request.concentration_unit),
                "n_wells": int(len(vals)),
                "mean": float(np.mean(vals)),
                "sd": float(np.std(vals, ddof=1)) if len(vals) >= 2 else None,
                "median": float(np.median(vals)),
                "min": float(np.min(vals)),
                "max": float(np.max(vals)),
            }
        )

    vehicle_summary = None
    if vehicle_plot_records:
        v_vals = np.array([r["response"] for r in vehicle_plot_records], dtype=np.float64)
        vehicle_summary = {
            "n_wells": len(v_vals),
            "mean": float(np.mean(v_vals)),
            "sd": float(np.std(v_vals, ddof=1)) if len(v_vals) >= 2 else None,
            "median": float(np.median(v_vals)),
        }

    # Observed efficacy metrics (always available even for flagged curves!)
    y_all = np.array([r["response"] for r in pos_well_records], dtype=np.float64) if pos_well_records else np.array([])
    log_x_all = np.array([r["log10_molar"] for r in pos_well_records], dtype=np.float64) if pos_well_records else np.array([])
    dose_means = np.array([s["mean"] for s in replicate_summaries], dtype=np.float64) if replicate_summaries else np.array([])

    if len(dose_means) > 0:
        max_obs_response = float(np.min(dose_means)) if request.direction == "decreasing" else float(np.max(dose_means))
        min_obs_response = float(np.max(dose_means)) if request.direction == "decreasing" else float(np.min(dose_means))
    else:
        max_obs_response = None
        min_obs_response = None

    baseline_ref = vehicle_summary["median"] if vehicle_summary else (float(dose_means[0]) if len(dose_means) > 0 else None)
    auc_info = _compute_trapezoidal_auc(
        sorted_log_doses,
        dose_means,
        log_range=request.common_auc_log10_m_range,
        baseline_ref=baseline_ref,
    )

    flags: list[str] = []
    n_distinct_doses = len(sorted_log_doses)
    if n_distinct_doses < 4:
        flags.append("insufficient_dose_coverage(<4_doses)")

    # Fit bounded 4PL
    params, converged, conv_msg = _fit_4pl_core(
        log_x_all,
        y_all,
        direction=request.direction,
        constrain_bottom=request.constrain_bottom,
        constrain_top=request.constrain_top,
    )

    potency_status = "estimable"
    potency_label = "IC50" if request.direction == "decreasing" else "EC50"
    p_metric_label = "pIC50" if request.direction == "decreasing" else "pEC50"

    fit_params: dict[str, Any] = {
        "bottom": None,
        "top": None,
        "log10_ec50_molar": None,
        "hill_slope": None,
        "relative_potency_molar": None,
        "relative_potency_display": None,
        "p_metric": None,
        "absolute_50_molar": None,
        "absolute_50_display": None,
        "r_squared": None,
        "rmse": None,
    }
    prediction_grid: list[dict[str, Any]] = []
    bootstrap_info: dict[str, Any] = {
        "ci_estimable": False,
        "reason": "Fit not converged",
        "experimental_unit": None,
        "n_independent_units": 0,
        "bootstrap_n": int(request.bootstrap_n),
        "random_seed": int(request.random_seed),
        "potency_molar_ci95": None,
        "potency_display_ci95": None,
        "p_metric_ci95": None,
    }

    if not converged or params is None:
        flags.append("convergence_failed")
        potency_status = "not_estimable"
    else:
        bottom, top, log10_ec50, hill = [float(v) for v in params]
        y_pred = four_pl_eval(log_x_all, bottom, top, log10_ec50, hill, direction=request.direction)
        ss_res = float(np.sum((y_all - y_pred) ** 2))
        ss_tot = float(np.sum((y_all - np.mean(y_all)) ** 2))
        r2 = float(1.0 - ss_res / ss_tot) if ss_tot > 1e-12 else 0.0
        rmse = float(np.sqrt(ss_res / max(1, len(y_all))))

        ec50_molar = 10.0 ** log10_ec50
        ec50_disp = from_molar(ec50_molar, request.concentration_unit)
        p_val = molar_to_p_metric(ec50_molar)

        # Absolute 50% inhibition crossing
        abs_target = None
        if request.normalization == "percent_of_control" and request.direction == "decreasing":
            abs_target = 50.0
        elif request.normalization == "percent_inhibition" and request.direction == "increasing":
            abs_target = 50.0
        elif request.normalization == "none" and request.direction == "decreasing" and baseline_ref is not None and baseline_ref > 0:
            abs_target = 0.5 * baseline_ref

        abs_log10_m = (
            _solve_absolute_crossing(bottom, top, log10_ec50, hill, abs_target, request.direction)
            if abs_target is not None
            else None
        )
        abs_molar = (10.0 ** abs_log10_m) if abs_log10_m is not None else None
        abs_disp = from_molar(abs_molar, request.concentration_unit) if abs_molar is not None else None

        fit_params.update(
            {
                "bottom": bottom,
                "top": top,
                "log10_ec50_molar": log10_ec50,
                "hill_slope": hill,
                "relative_potency_molar": ec50_molar,
                "relative_potency_display": ec50_disp,
                "p_metric": p_val,
                "absolute_50_target": abs_target,
                "absolute_50_molar": abs_molar,
                "absolute_50_display": abs_disp,
                "r_squared": r2,
                "rmse": rmse,
            }
        )

        # Diagnostic flags
        d_min, d_max = float(sorted_log_doses[0]), float(sorted_log_doses[-1])
        obs_span = float(np.max(dose_means) - np.min(dose_means)) if len(dose_means) > 0 else 0.0
        noise_sd = float(np.std(y_all - y_pred, ddof=1)) if len(y_all) > 4 else rmse

        # Flat response check
        flat_threshold = max(3.0 * noise_sd, 0.15 * abs(baseline_ref) if (baseline_ref is not None and abs(baseline_ref) > 1e-6) else 0.15)
        if obs_span < flat_threshold or r2 < 0.25:
            flags.append("flat_or_weak_response")

        # Non-monotonicity check (reversals > 25% of span)
        if len(dose_means) >= 4 and obs_span > 1e-9:
            diffs = np.diff(dose_means)
            expected_sign = -1.0 if request.direction == "decreasing" else 1.0
            wrong_way = np.sum((diffs * expected_sign) < (-0.25 * obs_span))
            if wrong_way >= 1:
                flags.append("non_monotonic_response")

        # Incomplete plateaus: check if fitted curve at min/max tested dose is still >15% away from asymptote
        fitted_span = abs(top - bottom)
        if fitted_span > 1e-9:
            y_at_min = float(four_pl_eval(np.array([d_min]), bottom, top, log10_ec50, hill, request.direction)[0])
            y_at_max = float(four_pl_eval(np.array([d_max]), bottom, top, log10_ec50, hill, request.direction)[0])
            if request.direction == "decreasing":
                if abs(top - y_at_min) / fitted_span > 0.15:
                    flags.append("incomplete_upper_plateau")
                if abs(y_at_max - bottom) / fitted_span > 0.15:
                    flags.append("incomplete_lower_plateau")
            else:
                if abs(y_at_min - bottom) / fitted_span > 0.15:
                    flags.append("incomplete_lower_plateau")
                if abs(top - y_at_max) / fitted_span > 0.15:
                    flags.append("incomplete_upper_plateau")

        # Potency beyond tested range
        if log10_ec50 > d_max:
            flags.append("potency_above_max_tested_dose")
            potency_status = f"> {from_molar(10.0 ** d_max, request.concentration_unit):.4g} {request.concentration_unit}"
        elif log10_ec50 < d_min:
            flags.append("potency_below_min_tested_dose")
            potency_status = f"< {from_molar(10.0 ** d_min, request.concentration_unit):.4g} {request.concentration_unit}"

        if "flat_or_weak_response" in flags and potency_status == "estimable":
            potency_status = "not_estimable"

        # Experimental-unit-aware bootstrap for uncertainty & confidence bands
        unit_col, unit_ids = _detect_experimental_units(pos_well_records)
        n_units = len(unit_ids)
        grid_x = np.linspace(d_min, d_max, 80)
        grid_pred = four_pl_eval(grid_x, bottom, top, log10_ec50, hill, direction=request.direction)

        # Require >=3 independent experimental units for reporting precise confidence intervals
        if n_units >= 3 and unit_col != "well" and n_distinct_doses >= 4 and request.bootstrap_n >= 20:
            rng = np.random.default_rng(int(request.random_seed))
            by_unit: dict[str, list[dict[str, Any]]] = {}
            for rec in pos_well_records:
                by_unit.setdefault(str(rec.get(unit_col)), []).append(rec)

            boot_log_ec50s: list[float] = []
            boot_curves: list[np.ndarray] = []
            for _ in range(int(request.bootstrap_n)):
                sampled_units = rng.choice(unit_ids, size=n_units, replace=True)
                b_x, b_y = [], []
                for u in sampled_units:
                    for rec in by_unit.get(str(u), []):
                        b_x.append(float(rec["log10_molar"]))
                        b_y.append(float(rec["response"]))
                if len(b_x) < 4:
                    continue
                bp, ok, _ = _fit_4pl_core(
                    np.asarray(b_x, dtype=np.float64),
                    np.asarray(b_y, dtype=np.float64),
                    direction=request.direction,
                    constrain_bottom=request.constrain_bottom,
                    constrain_top=request.constrain_top,
                )
                if ok and bp is not None:
                    boot_log_ec50s.append(float(bp[2]))
                    boot_curves.append(four_pl_eval(grid_x, bp[0], bp[1], bp[2], bp[3], direction=request.direction))

            if len(boot_log_ec50s) >= max(15, int(0.3 * request.bootstrap_n)):
                ci_lo, ci_hi = [float(v) for v in np.percentile(boot_log_ec50s, [2.5, 97.5])]
                if (ci_hi - ci_lo) > 1.5:
                    flags.append("unstable_potency_estimate(wide_CI)")
                band_lo = np.percentile(np.vstack(boot_curves), 2.5, axis=0)
                band_hi = np.percentile(np.vstack(boot_curves), 97.5, axis=0)
                bootstrap_info = {
                    "ci_estimable": True,
                    "reason": "Bootstrapped across independent experimental units",
                    "experimental_unit": unit_col,
                    "n_independent_units": n_units,
                    "bootstrap_n": int(request.bootstrap_n),
                    "bootstrap_converged": len(boot_log_ec50s),
                    "random_seed": int(request.random_seed),
                    "log10_molar_ci95": [ci_lo, ci_hi],
                    "potency_molar_ci95": [10.0 ** ci_lo, 10.0 ** ci_hi],
                    "potency_display_ci95": [
                        from_molar(10.0 ** ci_lo, request.concentration_unit),
                        from_molar(10.0 ** ci_hi, request.concentration_unit),
                    ],
                    "p_metric_ci95": [-ci_hi, -ci_lo],
                }
                for gx, gy, glo, ghi in zip(grid_x, grid_pred, band_lo, band_hi):
                    molar_x = 10.0 ** float(gx)
                    prediction_grid.append(
                        {
                            "log10_molar": float(gx),
                            "concentration_display": from_molar(molar_x, request.concentration_unit),
                            "predicted": float(gy),
                            "ci95_low": float(glo),
                            "ci95_high": float(ghi),
                        }
                    )
            else:
                bootstrap_info.update(
                    {
                        "ci_estimable": False,
                        "reason": f"Too few bootstrap replicates converged ({len(boot_log_ec50s)}/{request.bootstrap_n}).",
                        "experimental_unit": unit_col,
                        "n_independent_units": n_units,
                    }
                )
        else:
            bootstrap_info.update(
                {
                    "ci_estimable": False,
                    "reason": (
                        f"Insufficient independent experimental units for precise CI "
                        f"(detected unit={unit_col!r}, n={n_units}; requires >=3 independent runs/plates/donors)."
                    ),
                    "experimental_unit": unit_col,
                    "n_independent_units": n_units,
                }
            )

        if not prediction_grid:
            for gx, gy in zip(grid_x, grid_pred):
                molar_x = 10.0 ** float(gx)
                prediction_grid.append(
                    {
                        "log10_molar": float(gx),
                        "concentration_display": from_molar(molar_x, request.concentration_unit),
                        "predicted": float(gy),
                        "ci95_low": None,
                        "ci95_high": None,
                    }
                )

    # Conditional GI50 / GR50 ONLY when required time_zero AND vehicle controls exist with positive growth
    growth_metrics: dict[str, Any] = {
        "enabled": False,
        "reason": "Requires time_zero (T0) and vehicle control measurements with positive growth (N_veh > N_T0 > 0).",
        "gi50_molar": None,
        "gi50_display": None,
        "gr50_molar": None,
        "gr50_display": None,
    }
    if (
        request.endpoint == "cell_count"
        and global_t0_med is not None
        and global_veh_med is not None
        and global_t0_med > 0
        and global_veh_med > global_t0_med * 1.05
        and len(pos_well_records) >= 4
    ):
        raw_x = np.array([r["log10_molar"] for r in pos_well_records], dtype=np.float64)
        raw_n = np.array([r["raw_response"] for r in pos_well_records], dtype=np.float64)
        denom_gi = global_veh_med - global_t0_med
        pct_growth = np.where(
            raw_n >= global_t0_med,
            100.0 * (raw_n - global_t0_med) / denom_gi,
            100.0 * (raw_n - global_t0_med) / global_t0_med,
        )
        log2_veh_ratio = math.log2(global_veh_med / global_t0_med)
        gr_vals = np.power(2.0, np.log2(np.maximum(raw_n, 1e-6) / global_t0_med) / log2_veh_ratio) - 1.0

        gi_params, gi_ok, _ = _fit_4pl_core(raw_x, pct_growth, direction="decreasing")
        gr_params, gr_ok, _ = _fit_4pl_core(raw_x, gr_vals, direction="decreasing")

        gi50_log = (
            _solve_absolute_crossing(gi_params[0], gi_params[1], gi_params[2], gi_params[3], 50.0, "decreasing")
            if (gi_ok and gi_params is not None)
            else None
        )
        gr50_log = (
            _solve_absolute_crossing(gr_params[0], gr_params[1], gr_params[2], gr_params[3], 0.5, "decreasing")
            if (gr_ok and gr_params is not None)
            else None
        )
        growth_metrics = {
            "enabled": True,
            "t0_median": global_t0_med,
            "vehicle_median": global_veh_med,
            "fold_growth": round(global_veh_med / global_t0_med, 4),
            "gi50_molar": (10.0 ** gi50_log) if gi50_log is not None else None,
            "gi50_display": from_molar(10.0 ** gi50_log, request.concentration_unit) if gi50_log is not None else None,
            "gr50_molar": (10.0 ** gr50_log) if gr50_log is not None else None,
            "gr50_display": from_molar(10.0 ** gr50_log, request.concentration_unit) if gr50_log is not None else None,
            "formula_gi50": FORMULAS_DOCUMENTATION["gi50"],
            "formula_gr50": FORMULAS_DOCUMENTATION["gr50"],
        }

    return {
        "request": request.to_dict(),
        "potency_label": potency_label,
        "p_metric_label": p_metric_label,
        "potency_status": potency_status,
        "converged": converged,
        "convergence_message": conv_msg,
        "flags": flags,
        "fit_parameters": fit_params,
        "observed_summary": {
            "n_positive_wells": len(pos_well_records),
            "n_distinct_positive_doses": n_distinct_doses,
            "tested_min_molar": (10.0 ** float(sorted_log_doses[0])) if n_distinct_doses else None,
            "tested_max_molar": (10.0 ** float(sorted_log_doses[-1])) if n_distinct_doses else None,
            "tested_min_display": from_molar(10.0 ** float(sorted_log_doses[0]), request.concentration_unit)
            if n_distinct_doses
            else None,
            "tested_max_display": from_molar(10.0 ** float(sorted_log_doses[-1]), request.concentration_unit)
            if n_distinct_doses
            else None,
            "max_observed_response": max_obs_response,
            "min_observed_response": min_obs_response,
            "vehicle_summary": vehicle_summary,
        },
        "auc": auc_info,
        "bootstrap": bootstrap_info,
        "growth_metrics": growth_metrics,
        "replicate_summaries": replicate_summaries,
        "prediction_grid": prediction_grid,
        "well_inputs": pos_well_records + zero_well_records,
        "vehicle_inputs": vehicle_plot_records,
        "formulas": FORMULAS_DOCUMENTATION,
    }


def compare_compounds_auc(curves: list[dict[str, Any]], well_profiles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Compare AUC across multiple fitted curves using their common tested log10(M) overlap when available."""
    ranges = []
    for c in curves:
        obs = c.get("observed_summary", {})
        if obs.get("tested_min_molar") and obs.get("tested_max_molar"):
            ranges.append((math.log10(obs["tested_min_molar"]), math.log10(obs["tested_max_molar"])))

    common_range = None
    if len(ranges) >= 2:
        lo = max(r[0] for r in ranges)
        hi = min(r[1] for r in ranges)
        if hi > lo + 1e-6:
            common_range = (lo, hi)

    comparisons = []
    for c in curves:
        req_dict = dict(c["request"])
        req_dict["common_auc_log10_m_range"] = common_range
        if common_range is not None:
            refit = fit_dose_response_curve(well_profiles, CurveRequest(**req_dict))
            auc = refit["auc"]
            label = f"Common log10(M) range [{common_range[0]:.2f}, {common_range[1]:.2f}]"
        else:
            auc = c["auc"]
            r = auc.get("log10_m_range")
            label = f"Individual tested range {r} (no common overlap)"
        comparisons.append(
            {
                "compound": c["request"]["compound"],
                "endpoint": c["request"]["endpoint"],
                "potency_status": c["potency_status"],
                "relative_potency_display": c["fit_parameters"]["relative_potency_display"],
                "p_metric": c["fit_parameters"]["p_metric"],
                "auc_normalized": auc.get("auc_normalized_by_range"),
                "activity_area": auc.get("activity_area"),
                "auc_range_label": label,
                "common_range_used": bool(common_range is not None and auc.get("common_range_clipped")),
            }
        )
    return comparisons
