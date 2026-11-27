"""Well-level phenotypic profiles, reference similarity, replicate concordance, multivariate distance, and FDR stats."""

from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from scipy import stats

from hci_profiler.core.models import GateRule
from hci_profiler.core.phenotyping import compute_organoid_well_summaries, detect_biology_gates
from hci_profiler.core.workspace import ProjectWorkspace, atomic_publish_file, utc_now_iso


def benjamini_hochberg(p_values: list[float]) -> list[float]:
    """Compute Benjamini-Hochberg FDR-adjusted q-values preserving input order."""
    n = len(p_values)
    if n == 0:
        return []
    arr = np.asarray(p_values, dtype=np.float64)
    order = np.argsort(arr)
    ranked = arr[order]
    q = np.empty(n, dtype=np.float64)
    prev = 1.0
    for i in range(n - 1, -1, -1):
        val = ranked[i] * n / (i + 1)
        prev = min(prev, val)
        q[i] = min(1.0, max(0.0, prev))
    out = np.empty(n, dtype=np.float64)
    out[order] = q
    return [float(v) for v in out]


def _cosine_similarity(a: np.ndarray, b: np.ndarray) -> Optional[float]:
    mask = np.isfinite(a) & np.isfinite(b)
    if np.sum(mask) < 2:
        return None
    va, vb = a[mask], b[mask]
    na, nb = float(np.linalg.norm(va)), float(np.linalg.norm(vb))
    if na <= 1e-12 or nb <= 1e-12:
        return None
    return float(np.dot(va, vb) / (na * nb))


def _pearson_similarity(a: np.ndarray, b: np.ndarray) -> Optional[float]:
    mask = np.isfinite(a) & np.isfinite(b)
    if np.sum(mask) < 3:
        return None
    va, vb = a[mask], b[mask]
    if np.std(va) <= 1e-12 or np.std(vb) <= 1e-12:
        return None
    return float(np.corrcoef(va, vb)[0, 1])


def build_well_profiles(
    workspace: ProjectWorkspace,
    gates: Optional[list[GateRule]] = None,
    organoid_weighting: Optional[str] = None,
) -> dict[str, Any]:
    """Compute disk-backed well-level phenotypic profiles, biology endpoints, similarity, concordance, and multivariate distance.

    Multivariate dose-response distance is computed strictly in the fixed, documented normalized feature space
    (plate-matched robust z-score medians) — NEVER from UMAP coordinates.
    """
    if not workspace.normalized_objects_parquet.exists():
        raise FileNotFoundError("Normalized single-cell Parquet cache missing. Run QC & Normalization first.")

    norm_sql = str(workspace.normalized_objects_parquet).replace("'", "''")
    schema_names = set(pq.read_schema(str(workspace.normalized_objects_parquet)).names)
    features_meta = workspace.load_feature_metadata()
    active_raw_feats = [f.sanitized_name for f in features_meta if f.sanitized_name in schema_names]
    active_norm_feats = [f"norm__{f}" for f in active_raw_feats if f"norm__{f}" in schema_names]

    active_gates = list(gates) if gates is not None else list(workspace.config.gates)
    if not active_gates:
        active_gates = detect_biology_gates(workspace, features_meta)

    weighting = organoid_weighting or workspace.config.organoid_weighting or "equal_organoid"

    # Build DuckDB aggregation SQL per (plate_id, well)
    agg_exprs = [
        'COUNT(*) AS "cell_count"',
        'COUNT(DISTINCT "__field_id") AS "field_count"',
        'ANY_VALUE("__compound") AS "compound"',
        'ANY_VALUE("__concentration") AS "concentration"',
        'ANY_VALUE("__unit") AS "unit"',
        'ANY_VALUE("__concentration_molar") AS "concentration_molar"',
        'ANY_VALUE("__control_type") AS "control_type"',
        'ANY_VALUE("__cell_model") AS "cell_model"',
        'ANY_VALUE("__resolved_time_point") AS "time_point"',
        'ANY_VALUE("__replicate") AS "replicate"',
        'ANY_VALUE("__batch") AS "batch"',
    ]

    # Robust medians and IQR/quantiles for raw features + medians for normalized features
    for f in active_raw_feats:
        agg_exprs.append(f'MEDIAN("{f}") AS "med__{f}"')
        agg_exprs.append(f'QUANTILE_CONT("{f}", 0.25) AS "q25__{f}"')
        agg_exprs.append(f'QUANTILE_CONT("{f}", 0.75) AS "q75__{f}"')
    for nf in active_norm_feats:
        agg_exprs.append(f'MEDIAN("{nf}") AS "med__{nf}"')

    # Biology & user-defined gates (fractions above/below threshold)
    valid_ops = {">=", ">", "<=", "<"}
    applied_gates: list[dict[str, Any]] = []
    for g in active_gates:
        col = f"norm__{g.feature}" if g.use_normalized else g.feature
        if col not in schema_names or g.operator not in valid_ops:
            continue
        safe_name = "".join(ch if ch.isalnum() or ch == "_" else "_" for ch in g.name).strip("_")
        if not safe_name:
            continue
        thr = float(g.threshold)
        agg_exprs.append(
            f'AVG(CASE WHEN isfinite("{col}") THEN CASE WHEN "{col}" {g.operator} {thr} THEN 1.0 ELSE 0.0 END ELSE NULL END) AS "gate__{safe_name}"'
        )
        applied_gates.append({**g.to_dict(), "column_alias": f"gate__{safe_name}"})

    # Direct biology-driven summary endpoints (e.g. nuclear γH2AX median intensity, 53BP1 median puncta)
    bio_endpoint_aliases: list[dict[str, str]] = []
    for fm in features_meta:
        if fm.biological_role == "yh2ax" and fm.sanitized_name in schema_names:
            bio_endpoint_aliases.append(
                {
                    "endpoint": f"med__{fm.sanitized_name}",
                    "label": f"Median {fm.original_header} (γH2AX)",
                    "role": "yh2ax",
                }
            )
        elif fm.biological_role == "53bp1" and fm.sanitized_name in schema_names:
            bio_endpoint_aliases.append(
                {
                    "endpoint": f"med__{fm.sanitized_name}",
                    "label": f"Median {fm.original_header} (53BP1 puncta)",
                    "role": "53bp1",
                }
            )

    con = workspace.connect_duckdb()
    try:
        rel = con.execute(
            f"""
            SELECT "__plate_id" AS "plate_id",
                   "__well" AS "well",
                   {", ".join(agg_exprs)}
            FROM read_parquet('{norm_sql}')
            GROUP BY "__plate_id", "__well"
            ORDER BY "__plate_id", "__well"
            """
        )
        col_names = [d[0] for d in rel.description]
        raw_rows = rel.fetchall()
    finally:
        con.close()

    records: list[dict[str, Any]] = [dict(zip(col_names, r)) for r in raw_rows]

    # Merge 3D organoid rollup if parent_organoid_id is present
    organoid_summaries = compute_organoid_well_summaries(workspace, active_raw_feats, weighting=weighting)
    org_by_key = {(o["plate_id"], o["well"]): o for o in organoid_summaries}
    for rec in records:
        org = org_by_key.get((rec["plate_id"], rec["well"]))
        if org:
            for k, v in org.items():
                if k not in ("plate_id", "well"):
                    rec[k] = v

    # Compute multivariate phenotypic distance from vehicle centroid & reference similarities
    # in the fixed, documented normalized feature space (med__norm__<feat>), NEVER UMAP coordinates!
    norm_med_cols = [f"med__{nf}" for nf in active_norm_feats]
    distance_space_doc = {
        "space": "normalized_feature_medians",
        "features": [c.removeprefix("med__norm__") for c in norm_med_cols],
        "metric": "rms_euclidean_from_plate_vehicle_centroid",
        "formula": "sqrt(mean((x_well - mu_vehicle_plate)^2)) across finite normalized feature medians",
        "uses_umap_coordinates": False,
    }

    if records and norm_med_cols:
        mat = np.array(
            [[float(r[c]) if r.get(c) is not None else np.nan for c in norm_med_cols] for r in records],
            dtype=np.float64,
        )
        plates = [str(r["plate_id"]) for r in records]
        ctrls = [str(r["control_type"]) for r in records]

        # Plate-matched reference centroids (fallback to global if plate lacks control)
        global_veh_mask = np.array([c == "vehicle" for c in ctrls])
        global_pos_mask = np.array([c == "positive" for c in ctrls])
        def _safe_col_median(sub_mat: np.ndarray) -> np.ndarray:
            out = np.full(sub_mat.shape[1], np.nan, dtype=np.float64)
            for j in range(sub_mat.shape[1]):
                col = sub_mat[:, j]
                fin = col[np.isfinite(col)]
                if len(fin) > 0:
                    out[j] = float(np.median(fin))
            return out

        global_veh_centroid = (
            _safe_col_median(mat[global_veh_mask]) if np.any(global_veh_mask) else np.zeros(len(norm_med_cols))
        )
        global_pos_centroid = (
            _safe_col_median(mat[global_pos_mask]) if np.any(global_pos_mask) else None
        )

        plate_veh_centroids: dict[str, np.ndarray] = {}
        plate_pos_centroids: dict[str, Optional[np.ndarray]] = {}
        for pid in sorted(set(plates)):
            pmask = np.array([p == pid for p in plates])
            vmask = pmask & global_veh_mask
            posmask = pmask & global_pos_mask
            plate_veh_centroids[pid] = _safe_col_median(mat[vmask]) if np.any(vmask) else global_veh_centroid
            plate_pos_centroids[pid] = _safe_col_median(mat[posmask]) if np.any(posmask) else global_pos_centroid

        for i, rec in enumerate(records):
            pid = plates[i]
            vec = mat[i]
            v_cent = plate_veh_centroids[pid]
            valid = np.isfinite(vec) & np.isfinite(v_cent)
            if np.any(valid):
                diff = vec[valid] - v_cent[valid]
                rec["multivariate_distance_from_vehicle"] = float(np.sqrt(np.mean(diff ** 2)))
            else:
                rec["multivariate_distance_from_vehicle"] = None

            rec["similarity_to_vehicle_cosine"] = _cosine_similarity(vec, v_cent)
            rec["similarity_to_vehicle_pearson"] = _pearson_similarity(vec, v_cent)

            p_cent = plate_pos_centroids[pid]
            if p_cent is not None:
                rec["similarity_to_positive_cosine"] = _cosine_similarity(vec, p_cent)
                rec["similarity_to_positive_pearson"] = _pearson_similarity(vec, p_cent)
            else:
                rec["similarity_to_positive_cosine"] = None
                rec["similarity_to_positive_pearson"] = None

        # Replicate concordance across well profiles (within-condition vs random cross-condition pairs)
        cond_indices: dict[tuple[Any, ...], list[int]] = {}
        for i, rec in enumerate(records):
            if rec.get("control_type") == "blank":
                continue
            key = (rec.get("compound"), rec.get("concentration_molar"), rec.get("cell_model"), rec.get("time_point"))
            cond_indices.setdefault(key, []).append(i)

        within_corrs: list[float] = []
        for idxs in cond_indices.values():
            if len(idxs) < 2:
                continue
            for a_i in range(len(idxs)):
                for b_i in range(a_i + 1, len(idxs)):
                    r_val = _pearson_similarity(mat[idxs[a_i]], mat[idxs[b_i]])
                    if r_val is not None:
                        within_corrs.append(r_val)

        rng = np.random.default_rng(int(workspace.config.random_seed))
        null_corrs: list[float] = []
        non_blank = [i for i, r in enumerate(records) if r.get("control_type") != "blank"]
        if len(non_blank) >= 4:
            for _ in range(min(300, len(non_blank) * 2)):
                a, b = rng.choice(non_blank, size=2, replace=False)
                if records[a].get("compound") == records[b].get("compound"):
                    continue
                r_val = _pearson_similarity(mat[a], mat[b])
                if r_val is not None:
                    null_corrs.append(r_val)

        replicate_concordance = {
            "n_within_condition_pairs": len(within_corrs),
            "median_within_condition_pearson": float(np.median(within_corrs)) if within_corrs else None,
            "median_null_between_condition_pearson": float(np.median(null_corrs)) if null_corrs else None,
        }
    else:
        replicate_concordance = {
            "n_within_condition_pairs": 0,
            "median_within_condition_pearson": None,
            "median_null_between_condition_pearson": None,
        }

    # Persist well_profiles.parquet atomically
    if records:
        all_keys = list(records[0].keys())
        for r in records[1:]:
            for k in r.keys():
                if k not in all_keys:
                    all_keys.append(k)
        arrays: dict[str, pa.Array] = {}
        for k in all_keys:
            vals = [r.get(k) for r in records]
            if k in {
                "plate_id",
                "well",
                "compound",
                "unit",
                "control_type",
                "cell_model",
                "time_point",
                "replicate",
                "batch",
                "organoid_weighting",
            }:
                arrays[k] = pa.array(["" if v is None else str(v) for v in vals], type=pa.string())
            elif k in {"cell_count", "field_count", "n_organoids", "total_organoid_cells"}:
                arrays[k] = pa.array([int(v) if v is not None else None for v in vals], type=pa.int64())
            else:
                arrays[k] = pa.array([float(v) if v is not None else None for v in vals], type=pa.float64())
        tbl = pa.table(arrays)
        staging = workspace.new_staging_path(".parquet")
        pq.write_table(tbl, str(staging), compression="snappy")
        atomic_publish_file(staging, workspace.well_profiles_parquet)

    available_endpoints = (
        ["cell_count", "multivariate_distance_from_vehicle"]
        + [g["column_alias"] for g in applied_gates]
        + [b["endpoint"] for b in bio_endpoint_aliases]
        + [f"med__{f}" for f in active_raw_feats]
        + [f"med__{nf}" for nf in active_norm_feats]
    )
    # Deduplicate while preserving order
    available_endpoints = list(dict.fromkeys(available_endpoints))

    summary = {
        "n_wells": len(records),
        "available_endpoints": available_endpoints,
        "applied_gates": applied_gates,
        "biology_endpoints": bio_endpoint_aliases,
        "has_3d_organoids": len(organoid_summaries) > 0,
        "organoid_weighting": weighting if organoid_summaries else None,
        "distance_space": distance_space_doc,
        "replicate_concordance": replicate_concordance,
        "heatmap_features": norm_med_cols[:30],
        "published_at": utc_now_iso(),
    }
    workspace.update_analysis_state("well_profiles", summary)
    return summary


def load_well_profiles(workspace: ProjectWorkspace) -> list[dict[str, Any]]:
    """Read persisted well-level profiles from cache/well_profiles.parquet."""
    if not workspace.well_profiles_parquet.exists():
        return []
    return pq.read_table(str(workspace.well_profiles_parquet)).to_pylist()


def compare_features_across_conditions(
    well_profiles: list[dict[str, Any]],
    compound: str,
    concentration_molar: Optional[float] = None,
    control_type: str = "vehicle",
    unit_column: str = "replicate",
) -> dict[str, Any]:
    """Design-aware multi-feature comparison (treatment vs vehicle) with Benjamini-Hochberg FDR.

    Aggregates to independent experimental units (e.g., replicate/plate) when >=3 units exist,
    otherwise falls back explicitly to well-level Welch t-test with a clear experimental-unit label.
    """
    norm_cols = sorted(
        {k for r in well_profiles for k in r.keys() if k.startswith("med__norm__")}
    )
    if not norm_cols:
        return {"method": "none", "results": [], "note": "No normalized features found."}

    trt_wells = [
        r
        for r in well_profiles
        if r.get("compound") == compound
        and (concentration_molar is None or (r.get("concentration_molar") is not None and math.isclose(float(r["concentration_molar"]), float(concentration_molar), rel_tol=1e-6)))
    ]
    ctrl_wells = [r for r in well_profiles if r.get("control_type") == control_type]

    # Check if we have >=3 distinct independent experimental units in both groups
    trt_units = {str(r.get(unit_column) or r.get("plate_id") or "") for r in trt_wells if str(r.get(unit_column) or r.get("plate_id") or "")}
    ctrl_units = {str(r.get(unit_column) or r.get("plate_id") or "") for r in ctrl_wells if str(r.get(unit_column) or r.get("plate_id") or "")}
    use_unit_agg = len(trt_units) >= 3 and len(ctrl_units) >= 3
    analysis_unit = unit_column if use_unit_agg else "well"

    rows: list[dict[str, Any]] = []
    pvals: list[float] = []

    for col in norm_cols:
        if use_unit_agg:
            t_by_u: dict[str, list[float]] = {}
            c_by_u: dict[str, list[float]] = {}
            for r in trt_wells:
                v = r.get(col)
                if v is not None and math.isfinite(float(v)):
                    u = str(r.get(unit_column) or r.get("plate_id"))
                    t_by_u.setdefault(u, []).append(float(v))
            for r in ctrl_wells:
                v = r.get(col)
                if v is not None and math.isfinite(float(v)):
                    u = str(r.get(unit_column) or r.get("plate_id"))
                    c_by_u.setdefault(u, []).append(float(v))
            t_vals = [float(np.mean(vs)) for vs in t_by_u.values() if vs]
            c_vals = [float(np.mean(vs)) for vs in c_by_u.values() if vs]
        else:
            t_vals = [float(r[col]) for r in trt_wells if r.get(col) is not None and math.isfinite(float(r[col]))]
            c_vals = [float(r[col]) for r in ctrl_wells if r.get(col) is not None and math.isfinite(float(r[col]))]

        if len(t_vals) < 2 or len(c_vals) < 2:
            continue
        t_stat, p_val = stats.ttest_ind(t_vals, c_vals, equal_var=False)
        if not math.isfinite(p_val):
            p_val = 1.0
        effect = float(np.mean(t_vals) - np.mean(c_vals))
        rows.append(
            {
                "feature": col.removeprefix("med__norm__"),
                "effect_size_mean_diff": round(effect, 5),
                "t_statistic": round(float(t_stat), 4) if math.isfinite(t_stat) else None,
                "p_value": float(p_val),
                "n_treatment_units": len(t_vals),
                "n_control_units": len(c_vals),
            }
        )
        pvals.append(float(p_val))

    qvals = benjamini_hochberg(pvals)
    for row, q in zip(rows, qvals):
        row["fdr_q_value"] = round(q, 6)
        row["significant_fdr_0_05"] = q < 0.05

    rows.sort(key=lambda x: x["fdr_q_value"])
    return {
        "compound": compound,
        "concentration_molar": concentration_molar,
        "control_type": control_type,
        "experimental_unit": analysis_unit,
        "multiple_testing_method": "Benjamini-Hochberg FDR",
        "results": rows,
    }
