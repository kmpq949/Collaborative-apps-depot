"""Disk-backed DuckDB QC engine: object counts, flags, spatial patterns, feature QC, and per-plate Z-prime."""

from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np

from hci_profiler.core.models import FeatureMetadata, QCRules
from hci_profiler.core.units import infer_plate_format, parse_well_coords
from hci_profiler.core.workspace import ProjectWorkspace


def _escape(path_str: str) -> str:
    return path_str.replace("'", "''")


def build_exclusion_sql(qc_rules: QCRules) -> str:
    """Build SQL WHERE clause representing user-explicit well/object exclusions (returns TRUE for kept objects)."""
    clauses: list[str] = []
    if qc_rules.excluded_wells:
        pairs = []
        for ex in qc_rules.excluded_wells:
            pid = str(ex.get("plate_id", "")).replace("'", "''")
            well = str(ex.get("well", "")).replace("'", "''")
            pairs.append(f"('{pid}', '{well}')")
        if pairs:
            clauses.append(f'("__plate_id", "__well") NOT IN ({", ".join(pairs)})')
    for filt in qc_rules.excluded_object_filters:
        col = str(filt.get("column", "")).replace('"', "")
        op = filt.get("operator", "")
        val = filt.get("value")
        if col and op in {"<", "<=", ">", ">=", "=", "!="} and val is not None:
            try:
                fval = float(val)
                clauses.append(f'("{col}" IS NULL OR NOT ("{col}" {op} {fval}))')
            except (TypeError, ValueError):
                pass
    return " AND ".join(clauses) if clauses else "TRUE"


def run_qc_report(
    workspace: ProjectWorkspace,
    qc_rules: Optional[QCRules] = None,
    feature_metadata: Optional[list[FeatureMetadata]] = None,
    corr_sample_rows: int = 50_000,
) -> dict[str, Any]:
    """Compute comprehensive QC diagnostics directly against Parquet files via DuckDB.

    Biological outliers are never auto-dropped; only explicit user exclusions affect post-filter counts.
    """
    if not workspace.raw_objects_parquet.exists():
        raise FileNotFoundError("Raw objects Parquet cache does not exist. Run Import first.")

    rules = qc_rules or workspace.config.qc_rules
    features = feature_metadata if feature_metadata is not None else workspace.load_feature_metadata()
    feat_names = [f.sanitized_name for f in features]
    excluded_feat_set = {x.get("feature") for x in rules.excluded_features}

    raw_sql = _escape(str(workspace.raw_objects_parquet))
    has_map = workspace.plate_map_parquet.exists()
    map_sql = _escape(str(workspace.plate_map_parquet)) if has_map else ""
    keep_sql = build_exclusion_sql(rules)

    con = workspace.connect_duckdb()
    try:
        # 1. Total pre- and post-filter counts
        pre_total = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{raw_sql}')").fetchone()[0])
        post_total = int(
            con.execute(f"SELECT COUNT(*) FROM read_parquet('{raw_sql}') WHERE {keep_sql}").fetchone()[0]
        )

        # 2. Counts by plate (pre and post)
        plate_rows = con.execute(
            f"""
            SELECT "__plate_id" AS plate_id,
                   COUNT(*) AS pre_count,
                   SUM(CASE WHEN {keep_sql} THEN 1 ELSE 0 END) AS post_count,
                   COUNT(DISTINCT "__well") AS n_wells,
                   COUNT(DISTINCT "__field_id") AS n_fields
            FROM read_parquet('{raw_sql}')
            GROUP BY "__plate_id"
            ORDER BY "__plate_id"
            """
        ).fetchall()
        counts_by_plate = [
            {
                "plate_id": r[0],
                "pre_count": int(r[1]),
                "post_count": int(r[2]),
                "n_wells": int(r[3]),
                "n_fields": int(r[4]),
            }
            for r in plate_rows
        ]

        # 3. Counts by plate & well (pre and post), joined with plate map if available
        if has_map:
            well_rows = con.execute(
                f"""
                WITH obj AS (
                    SELECT "__plate_id" AS plate_id,
                           "__well" AS well,
                           COUNT(*) AS pre_count,
                           SUM(CASE WHEN {keep_sql} THEN 1 ELSE 0 END) AS post_count,
                           COUNT(DISTINCT "__field_id") AS observed_fields
                    FROM read_parquet('{raw_sql}')
                    GROUP BY "__plate_id", "__well"
                )
                SELECT COALESCE(m.plate_id, o.plate_id) AS plate_id,
                       COALESCE(m.well, o.well) AS well,
                       COALESCE(o.pre_count, 0) AS pre_count,
                       COALESCE(o.post_count, 0) AS post_count,
                       COALESCE(o.observed_fields, 0) AS observed_fields,
                       COALESCE(m.compound, '') AS compound,
                       m.concentration,
                       COALESCE(m.unit, '') AS unit,
                       m.concentration_molar,
                       COALESCE(m.control_type, 'unmapped') AS control_type,
                       COALESCE(m.cell_model, '') AS cell_model,
                       COALESCE(m.time_point, '') AS time_point,
                       COALESCE(m.replicate, '') AS replicate,
                       COALESCE(m.batch, '') AS batch
                FROM read_parquet('{map_sql}') m
                FULL OUTER JOIN obj o
                  ON m.plate_id = o.plate_id AND m.well = o.well
                ORDER BY 1, 2
                """
            ).fetchall()
        else:
            well_rows = con.execute(
                f"""
                SELECT "__plate_id" AS plate_id,
                       "__well" AS well,
                       COUNT(*) AS pre_count,
                       SUM(CASE WHEN {keep_sql} THEN 1 ELSE 0 END) AS post_count,
                       COUNT(DISTINCT "__field_id") AS observed_fields,
                       '' AS compound,
                       NULL AS concentration,
                       '' AS unit,
                       NULL AS concentration_molar,
                       'unmapped' AS control_type,
                       '' AS cell_model,
                       '' AS time_point,
                       '' AS replicate,
                       '' AS batch
                FROM read_parquet('{raw_sql}')
                GROUP BY "__plate_id", "__well"
                ORDER BY 1, 2
                """
            ).fetchall()

        excluded_well_map = {
            (str(e.get("plate_id", "")), str(e.get("well", ""))): e.get("reason", "User excluded")
            for e in rules.excluded_wells
        }

        # Determine max fields per plate to flag empty/missing fields
        max_fields_by_plate: dict[str, int] = {}
        for r in well_rows:
            pid = str(r[0] or "")
            max_fields_by_plate[pid] = max(max_fields_by_plate.get(pid, 0), int(r[4]))

        counts_by_well: list[dict[str, Any]] = []
        low_count_wells: list[dict[str, Any]] = []
        for r in well_rows:
            pid, well = str(r[0] or ""), str(r[1] or "")
            pre_c, post_c, obs_f = int(r[2]), int(r[3]), int(r[4])
            ctrl = str(r[9] or "unmapped")
            flags: list[str] = []
            if (pid, well) in excluded_well_map:
                flags.append(f"excluded:{excluded_well_map[(pid, well)]}")
            if pre_c == 0:
                flags.append("empty_well")
            elif pre_c < rules.min_cells_per_well and ctrl != "blank":
                flags.append(f"low_count(<{rules.min_cells_per_well})")
            exp_f = max_fields_by_plate.get(pid, 0)
            if exp_f > 1 and obs_f < exp_f and ctrl != "blank":
                flags.append(f"missing_fields({obs_f}/{exp_f})")

            entry = {
                "plate_id": pid,
                "well": well,
                "pre_count": pre_c,
                "post_count": post_c,
                "observed_fields": obs_f,
                "expected_fields": exp_f,
                "compound": r[5],
                "concentration": r[6],
                "unit": r[7],
                "concentration_molar": r[8],
                "control_type": ctrl,
                "cell_model": r[10],
                "time_point": r[11],
                "replicate": r[12],
                "batch": r[13],
                "flags": flags,
                "qc_status": "excluded"
                if (pid, well) in excluded_well_map
                else ("flagged" if flags else "pass"),
            }
            counts_by_well.append(entry)
            if pre_c < rules.min_cells_per_well and ctrl != "blank":
                low_count_wells.append(entry)

        # 4. Counts by field (and empty/low-count fields)
        field_rows = con.execute(
            f"""
            SELECT "__plate_id", "__well", COALESCE("__field_id", 'N/A'),
                   COUNT(*) AS pre_count,
                   SUM(CASE WHEN {keep_sql} THEN 1 ELSE 0 END) AS post_count
            FROM read_parquet('{raw_sql}')
            GROUP BY 1, 2, 3
            ORDER BY 1, 2, 3
            """
        ).fetchall()
        counts_by_field = [
            {
                "plate_id": r[0],
                "well": r[1],
                "field_id": r[2],
                "pre_count": int(r[3]),
                "post_count": int(r[4]),
                "flagged_low_field": int(r[3]) < rules.min_cells_per_field,
            }
            for r in field_rows
        ]
        empty_fields = [f for f in counts_by_field if f["flagged_low_field"]]
        # Also include wells missing expected fields
        missing_field_wells = [
            w for w in counts_by_well if w["expected_fields"] > 1 and w["observed_fields"] < w["expected_fields"]
        ]

        # 5. Counts by population
        pop_rows = con.execute(
            f"""
            SELECT COALESCE("__population", 'Unassigned') AS population,
                   COUNT(*) AS pre_count,
                   SUM(CASE WHEN {keep_sql} THEN 1 ELSE 0 END) AS post_count
            FROM read_parquet('{raw_sql}')
            GROUP BY 1
            ORDER BY 2 DESC
            """
        ).fetchall()
        counts_by_population = [
            {"population": r[0], "pre_count": int(r[1]), "post_count": int(r[2])} for r in pop_rows
        ]

        # 6. Feature-level QC (missingness, invalid/non-finite, variance, low-variance flag)
        feature_qc: list[dict[str, Any]] = []
        if feat_names and pre_total > 0:
            # Query stats in chunks of 40 features to keep SQL manageable on wide tables
            chunk_size = 40
            for i in range(0, len(feat_names), chunk_size):
                chunk = feat_names[i : i + chunk_size]
                exprs = []
                for col in chunk:
                    c = f'"{col}"'
                    exprs.append(f"SUM(CASE WHEN {c} IS NULL OR isnan({c}) OR isinf({c}) THEN 1 ELSE 0 END)")
                    exprs.append(f"VAR_POP(CASE WHEN isfinite({c}) THEN {c} ELSE NULL END)")
                    exprs.append(f"AVG(CASE WHEN isfinite({c}) THEN {c} ELSE NULL END)")
                    exprs.append(f"MIN(CASE WHEN isfinite({c}) THEN {c} ELSE NULL END)")
                    exprs.append(f"MAX(CASE WHEN isfinite({c}) THEN {c} ELSE NULL END)")
                row = con.execute(f"SELECT {', '.join(exprs)} FROM read_parquet('{raw_sql}')").fetchone()
                for j, col in enumerate(chunk):
                    missing_cnt = int(row[j * 5] or 0)
                    var_val = row[j * 5 + 1]
                    mean_val = row[j * 5 + 2]
                    min_val = row[j * 5 + 3]
                    max_val = row[j * 5 + 4]
                    missing_frac = missing_cnt / pre_total if pre_total > 0 else 0.0
                    var_clean = float(var_val) if var_val is not None and math.isfinite(var_val) else 0.0
                    flags = []
                    if missing_frac > rules.max_missing_fraction_per_feature:
                        flags.append(f"high_missing({missing_frac:.1%})")
                    if var_clean <= rules.min_feature_variance:
                        flags.append("low_variance")
                    if col in excluded_feat_set:
                        flags.append("excluded")
                    meta_obj = features[i + j]
                    feature_qc.append(
                        {
                            "feature": col,
                            "original_header": meta_obj.original_header,
                            "channel": meta_obj.channel,
                            "unit": meta_obj.unit,
                            "missing_count": missing_cnt,
                            "missing_fraction": missing_frac,
                            "variance": var_clean,
                            "mean": float(mean_val) if mean_val is not None and math.isfinite(mean_val) else None,
                            "min": float(min_val) if min_val is not None and math.isfinite(min_val) else None,
                            "max": float(max_val) if max_val is not None and math.isfinite(max_val) else None,
                            "flags": flags,
                        }
                    )

        # 7. Highly correlated feature pairs (bounded sample from Parquet for speed & bounded RAM)
        high_corr_pairs: list[dict[str, Any]] = []
        valid_feats_for_corr = [
            fq["feature"]
            for fq in feature_qc
            if fq["variance"] > rules.min_feature_variance and fq["missing_fraction"] < 0.9
        ][:150]
        if len(valid_feats_for_corr) >= 2 and post_total >= 10:
            cols_sql = ", ".join(f'"{c}"' for c in valid_feats_for_corr)
            sample_rows = con.execute(
                f"SELECT {cols_sql} FROM read_parquet('{raw_sql}') WHERE {keep_sql} USING SAMPLE {int(min(corr_sample_rows, post_total))} ROWS"
            ).fetchnumpy()
            mat = np.column_stack([np.asarray(sample_rows[c], dtype=np.float64) for c in valid_feats_for_corr])
            # Impute NaNs with column median for correlation screening only
            col_meds = np.nanmedian(mat, axis=0)
            col_meds = np.where(np.isfinite(col_meds), col_meds, 0.0)
            inds = np.where(~np.isfinite(mat))
            mat[inds] = np.take(col_meds, inds[1])
            stds = np.std(mat, axis=0)
            nonzero = stds > 1e-12
            if np.sum(nonzero) >= 2:
                active_names = [valid_feats_for_corr[k] for k in range(len(valid_feats_for_corr)) if nonzero[k]]
                corr_mat = np.corrcoef(mat[:, nonzero], rowvar=False)
                n_a = len(active_names)
                for a in range(n_a):
                    for b in range(a + 1, n_a):
                        r_val = float(corr_mat[a, b])
                        if math.isfinite(r_val) and abs(r_val) >= rules.high_correlation_threshold:
                            high_corr_pairs.append(
                                {
                                    "feature_a": active_names[a],
                                    "feature_b": active_names[b],
                                    "pearson_r": round(r_val, 5),
                                }
                            )

        # 8. Spatial pattern detection per plate (edge vs interior cell count ratio, row/col drift)
        spatial_qc: list[dict[str, Any]] = []
        wells_by_plate: dict[str, list[dict[str, Any]]] = {}
        for w in counts_by_well:
            wells_by_plate.setdefault(w["plate_id"], []).append(w)

        for pid, pwells in sorted(wells_by_plate.items()):
            fmt = infer_plate_format([w["well"] for w in pwells if w["well"]])
            n_rows, n_cols = (16, 24) if fmt == 384 else (8, 12)
            edge_counts = []
            interior_counts = []
            row_idxs, col_idxs, counts_arr = [], [], []
            for w in pwells:
                if w["control_type"] == "blank" or not w["well"]:
                    continue
                try:
                    ri, ci = parse_well_coords(w["well"])
                except ValueError:
                    continue
                is_edge = ri == 0 or ri == n_rows - 1 or ci == 0 or ci == n_cols - 1
                if is_edge:
                    edge_counts.append(w["pre_count"])
                else:
                    interior_counts.append(w["pre_count"])
                row_idxs.append(ri)
                col_idxs.append(ci)
                counts_arr.append(w["pre_count"])

            edge_med = float(np.median(edge_counts)) if edge_counts else None
            int_med = float(np.median(interior_counts)) if interior_counts else None
            ratio = (edge_med / int_med) if (edge_med is not None and int_med and int_med > 0) else None
            row_corr = (
                float(np.corrcoef(row_idxs, counts_arr)[0, 1])
                if len(counts_arr) >= 4 and np.std(row_idxs) > 0 and np.std(counts_arr) > 0
                else 0.0
            )
            col_corr = (
                float(np.corrcoef(col_idxs, counts_arr)[0, 1])
                if len(counts_arr) >= 4 and np.std(col_idxs) > 0 and np.std(counts_arr) > 0
                else 0.0
            )
            edge_flag = bool(ratio is not None and (ratio < 0.75 or ratio > 1.25))
            gradient_flag = bool(abs(row_corr) >= 0.45 or abs(col_corr) >= 0.45)
            spatial_qc.append(
                {
                    "plate_id": pid,
                    "plate_format": fmt,
                    "edge_median_count": edge_med,
                    "interior_median_count": int_med,
                    "edge_to_interior_ratio": round(ratio, 4) if ratio is not None else None,
                    "row_count_corr": round(row_corr, 4),
                    "col_count_corr": round(col_corr, 4),
                    "edge_effect_flagged": edge_flag,
                    "spatial_gradient_flagged": gradient_flag,
                }
            )

        # 9. Per-plate assay QC (vehicle CV, positive/negative separation, Z-prime, robust Z-prime, replicate concordance)
        plate_assay_qc = compute_plate_assay_qc(counts_by_well, endpoint_key="post_count")

        # Build explicit exclusions export list
        exclusions_log = [
            {"scope": "well", "target": f"{e.get('plate_id')}:{e.get('well')}", "reason": e.get("reason", "")}
            for e in rules.excluded_wells
        ] + [
            {"scope": "feature", "target": str(e.get("feature")), "reason": e.get("reason", "")}
            for e in rules.excluded_features
        ]

        report = {
            "pre_filter_object_count": pre_total,
            "post_filter_object_count": post_total,
            "excluded_object_count": pre_total - post_total,
            "counts_by_plate": counts_by_plate,
            "counts_by_well": counts_by_well,
            "counts_by_field_summary": {
                "total_fields": len(counts_by_field),
                "low_or_empty_fields": len(empty_fields),
                "wells_missing_fields": len(missing_field_wells),
            },
            "counts_by_field": counts_by_field[:2000],
            "counts_by_population": counts_by_population,
            "low_count_wells": low_count_wells,
            "feature_qc": feature_qc,
            "high_correlation_pairs": high_corr_pairs[:500],
            "spatial_qc": spatial_qc,
            "plate_assay_qc": plate_assay_qc,
            "exclusions": exclusions_log,
            "biological_outliers_policy": "Biological outliers are kept visible unless explicitly excluded by the user.",
        }
        workspace.update_analysis_state("qc_report", report)
        return report
    finally:
        con.close()


def compute_plate_assay_qc(
    well_records: list[dict[str, Any]],
    endpoint_key: str = "post_count",
) -> list[dict[str, Any]]:
    """Compute per-plate vehicle CV, positive/negative separation, Z', robust Z', and replicate concordance."""
    by_plate: dict[str, list[dict[str, Any]]] = {}
    for w in well_records:
        if w.get("qc_status") == "excluded":
            continue
        by_plate.setdefault(str(w.get("plate_id", "")), []).append(w)

    results: list[dict[str, Any]] = []
    for pid, wells in sorted(by_plate.items()):
        veh_vals = [
            float(w[endpoint_key])
            for w in wells
            if w.get("control_type") == "vehicle" and w.get(endpoint_key) is not None and math.isfinite(float(w[endpoint_key]))
        ]
        pos_vals = [
            float(w[endpoint_key])
            for w in wells
            if w.get("control_type") == "positive" and w.get(endpoint_key) is not None and math.isfinite(float(w[endpoint_key]))
        ]

        veh_mean = float(np.mean(veh_vals)) if veh_vals else None
        veh_sd = float(np.std(veh_vals, ddof=1)) if len(veh_vals) >= 2 else None
        veh_med = float(np.median(veh_vals)) if veh_vals else None
        veh_mad = float(np.median(np.abs(np.asarray(veh_vals) - veh_med))) if veh_vals else None
        veh_cv = (
            float(veh_sd / abs(veh_mean))
            if (veh_sd is not None and veh_mean is not None and abs(veh_mean) > 1e-12)
            else None
        )

        pos_mean = float(np.mean(pos_vals)) if pos_vals else None
        pos_sd = float(np.std(pos_vals, ddof=1)) if len(pos_vals) >= 2 else None
        pos_med = float(np.median(pos_vals)) if pos_vals else None
        pos_mad = float(np.median(np.abs(np.asarray(pos_vals) - pos_med))) if pos_vals else None

        separation = (
            abs(veh_mean - pos_mean) if (veh_mean is not None and pos_mean is not None) else None
        )

        z_prime = None
        if len(veh_vals) >= 2 and len(pos_vals) >= 2 and separation is not None and separation > 1e-12:
            z_prime = float(1.0 - (3.0 * (veh_sd + pos_sd)) / separation)

        robust_z_prime = None
        if len(veh_vals) >= 2 and len(pos_vals) >= 2 and veh_med is not None and pos_med is not None:
            med_sep = abs(veh_med - pos_med)
            if med_sep > 1e-12:
                robust_z_prime = float(1.0 - (3.0 * (1.4826 * veh_mad + 1.4826 * pos_mad)) / med_sep)

        # Within-plate technical replicate concordance (coefficient of determination / within-condition CV)
        cond_groups: dict[tuple[str, Any], list[float]] = {}
        for w in wells:
            if w.get("control_type") == "blank":
                continue
            v = w.get(endpoint_key)
            if v is None or not math.isfinite(float(v)):
                continue
            key = (str(w.get("compound", "")), w.get("concentration_molar"))
            cond_groups.setdefault(key, []).append(float(v))

        rep_pairs_a, rep_pairs_b = [], []
        for vals in cond_groups.values():
            if len(vals) >= 2:
                rep_pairs_a.append(vals[0])
                rep_pairs_b.append(vals[1])
        rep_corr = (
            float(np.corrcoef(rep_pairs_a, rep_pairs_b)[0, 1])
            if len(rep_pairs_a) >= 3 and np.std(rep_pairs_a) > 0 and np.std(rep_pairs_b) > 0
            else None
        )

        notes = []
        if len(veh_vals) < 2:
            notes.append("Insufficient vehicle control replicates (<2) for CV/Z-prime.")
        if len(pos_vals) < 2:
            notes.append("Insufficient positive control replicates (<2) for Z-prime.")

        results.append(
            {
                "plate_id": pid,
                "endpoint": endpoint_key,
                "n_vehicle_wells": len(veh_vals),
                "n_positive_wells": len(pos_vals),
                "vehicle_mean": veh_mean,
                "vehicle_sd": veh_sd,
                "vehicle_median": veh_med,
                "vehicle_cv": veh_cv,
                "positive_mean": pos_mean,
                "positive_median": pos_med,
                "control_separation": separation,
                "z_prime": z_prime,
                "robust_z_prime": robust_z_prime,
                "replicate_pearson_r": rep_corr,
                "notes": notes,
            }
        )
    return results
