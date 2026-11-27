"""Configurable feature transformations, plate-matched vehicle control normalization, and explicit batch correction."""

from __future__ import annotations

import math
from typing import Any, Callable, Optional

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from hci_profiler.core.models import NormalizationConfig
from hci_profiler.core.qc import build_exclusion_sql
from hci_profiler.core.workspace import ProjectWorkspace, atomic_publish_file, utc_now_iso


def apply_transform(arr: np.ndarray, transform: str, asinh_cofactor: float = 5.0) -> np.ndarray:
    """Apply a documented monotonic feature transformation while preserving NaNs."""
    x = np.asarray(arr, dtype=np.float64)
    if transform == "none":
        return x.copy()
    if transform == "log1p":
        # Signed log1p handles occasional negative background-subtracted intensities safely
        return np.sign(x) * np.log1p(np.abs(x))
    if transform == "asinh":
        cf = max(1e-9, float(asinh_cofactor))
        return np.arcsinh(x / cf)
    if transform == "log10":
        out = np.full_like(x, np.nan)
        valid = np.isfinite(x)
        out[valid] = np.log10(np.maximum(x[valid], 1e-6))
        return out
    raise ValueError(f"Unsupported transform: {transform!r}")


def _sql_transform_expr(col_quoted: str, transform: str, asinh_cofactor: float = 5.0) -> str:
    if transform == "none":
        return col_quoted
    if transform == "log1p":
        return f"(SIGN({col_quoted}) * LN(1.0 + ABS({col_quoted})))"
    if transform == "asinh":
        cf = max(1e-9, float(asinh_cofactor))
        return f"ASINH({col_quoted} / {cf})"
    if transform == "log10":
        return f"LOG10(GREATEST({col_quoted}, 1e-6))"
    raise ValueError(f"Unsupported transform: {transform!r}")


def run_normalization(
    workspace: ProjectWorkspace,
    config: Optional[NormalizationConfig] = None,
    batch_size: int = 50_000,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    """Fit plate-matched vehicle control scaling parameters and stream raw + normalized features to Parquet.

    Preserves all raw feature columns verbatim, adds `norm__<feature>` columns, records fitted scaling
    parameters and flags (missing controls, zero MAD), and optionally applies explicit batch correction
    with before-and-after QC metrics.
    """
    if not workspace.raw_objects_parquet.exists():
        raise FileNotFoundError("Raw objects Parquet cache missing.")
    if not workspace.plate_map_parquet.exists():
        raise FileNotFoundError("Plate map Parquet cache missing. Validate plate map first.")

    cfg = config or workspace.config.normalization
    features = workspace.load_feature_metadata()
    excluded_feats = {x.get("feature") for x in workspace.config.qc_rules.excluded_features}
    active_features = [f.sanitized_name for f in features if f.sanitized_name not in excluded_feats]

    raw_sql = str(workspace.raw_objects_parquet).replace("'", "''")
    map_sql = str(workspace.plate_map_parquet).replace("'", "''")
    keep_sql = build_exclusion_sql(workspace.config.qc_rules)
    ctrl_escaped = cfg.control_type.replace("'", "''")

    con = workspace.connect_duckdb()
    try:
        # 1. Identify plates and control wells used per plate
        plate_ctrl_rows = con.execute(
            f"""
            SELECT r."__plate_id",
                   COUNT(DISTINCT CASE WHEN m.control_type = '{ctrl_escaped}' THEN r."__well" END) AS n_ctrl_wells,
                   SUM(CASE WHEN m.control_type = '{ctrl_escaped}' THEN 1 ELSE 0 END) AS n_ctrl_objects,
                   LIST(DISTINCT CASE WHEN m.control_type = '{ctrl_escaped}' THEN r."__well" END) AS ctrl_wells
            FROM read_parquet('{raw_sql}') r
            INNER JOIN read_parquet('{map_sql}') m
              ON r."__plate_id" = m.plate_id AND r."__well" = m.well
            WHERE {keep_sql}
            GROUP BY r."__plate_id"
            ORDER BY r."__plate_id"
            """
        ).fetchall()

        controls_summary: dict[str, dict[str, Any]] = {}
        missing_control_plates: list[str] = []
        for row in plate_ctrl_rows:
            pid = str(row[0])
            n_w = int(row[1] or 0)
            n_o = int(row[2] or 0)
            wells_list = sorted([w for w in (row[3] or []) if w is not None])
            controls_summary[pid] = {
                "plate_id": pid,
                "control_type": cfg.control_type,
                "n_control_wells": n_w,
                "n_control_objects": n_o,
                "control_wells": wells_list,
                "missing_controls": n_o == 0,
            }
            if n_o == 0:
                missing_control_plates.append(pid)

        # 2. Fit scaling parameters per plate (or globally if plate_matched=False) using DuckDB
        scaling_params: dict[str, dict[str, dict[str, Any]]] = {}
        zero_mad_flags: list[dict[str, str]] = []

        group_keys = sorted(controls_summary.keys()) if cfg.plate_matched else ["__GLOBAL__"]
        for gk in group_keys:
            scaling_params[gk] = {}

        if progress_cb:
            progress_cb(0.15, "Fitting plate-matched control normalization parameters...")

        # Compute control stats in batches of 25 features
        chunk_size = 25
        for c_idx in range(0, len(active_features), chunk_size):
            if cancel_check and cancel_check():
                raise RuntimeError("Normalization cancelled.")
            chunk = active_features[c_idx : c_idx + chunk_size]
            for feat in chunk:
                t_expr = _sql_transform_expr(f'r."{feat}"', cfg.transform, cfg.asinh_cofactor)
                grp_col = 'r."__plate_id"' if cfg.plate_matched else "'__GLOBAL__'"
                stats_rows = con.execute(
                    f"""
                    WITH ctrl_vals AS (
                        SELECT {grp_col} AS grp,
                               {t_expr} AS val
                        FROM read_parquet('{raw_sql}') r
                        INNER JOIN read_parquet('{map_sql}') m
                          ON r."__plate_id" = m.plate_id AND r."__well" = m.well
                        WHERE {keep_sql}
                          AND m.control_type = '{ctrl_escaped}'
                          AND isfinite(r."{feat}")
                    ),
                    meds AS (
                        SELECT grp,
                               MEDIAN(val) AS med,
                               AVG(val) AS mu,
                               STDDEV_POP(val) AS sd,
                               COUNT(*) AS n_ctrl
                        FROM ctrl_vals
                        GROUP BY grp
                    )
                    SELECT c.grp,
                           m.med,
                           MEDIAN(ABS(c.val - m.med)) AS mad,
                           m.mu,
                           m.sd,
                           m.n_ctrl
                    FROM ctrl_vals c
                    JOIN meds m ON c.grp = m.grp
                    GROUP BY c.grp, m.med, m.mu, m.sd, m.n_ctrl
                    """
                ).fetchall()

                seen_grps = set()
                for srow in stats_rows:
                    gk = str(srow[0])
                    seen_grps.add(gk)
                    med = float(srow[1]) if srow[1] is not None else math.nan
                    mad = float(srow[2]) if srow[2] is not None else 0.0
                    mad_scaled = 1.4826 * mad
                    mu = float(srow[3]) if srow[3] is not None else math.nan
                    sd = float(srow[4]) if srow[4] is not None else 0.0
                    n_ctrl = int(srow[5] or 0)
                    flags = []
                    if n_ctrl == 0:
                        flags.append("missing_controls")
                    if cfg.method == "robust_zscore" and (not math.isfinite(mad_scaled) or mad_scaled <= 1e-12):
                        flags.append("zero_mad")
                        zero_mad_flags.append({"plate_or_group": gk, "feature": feat})
                    if cfg.method == "zscore" and (not math.isfinite(sd) or sd <= 1e-12):
                        flags.append("zero_sd")
                    scaling_params.setdefault(gk, {})[feat] = {
                        "median": med,
                        "mad": mad,
                        "mad_scaled": mad_scaled,
                        "mean": mu,
                        "std": sd,
                        "n_control_objects": n_ctrl,
                        "flags": flags,
                    }

                for gk in group_keys:
                    if gk not in seen_grps:
                        scaling_params.setdefault(gk, {})[feat] = {
                            "median": None,
                            "mad": None,
                            "mad_scaled": None,
                            "mean": None,
                            "std": None,
                            "n_control_objects": 0,
                            "flags": ["missing_controls"],
                        }

        # 3. Optional batch correction parameters (explicit only) + before/after QC
        batch_col = cfg.batch_column if cfg.batch_column in {"batch", "replicate", "plate_id"} else "batch"
        batch_params: dict[str, dict[str, dict[str, float]]] = {}
        batch_qc_before: dict[str, Any] = {}
        batch_qc_after: dict[str, Any] = {}

        # Helper to compute normalized values for a numpy array
        def _normalize_column(
            raw_vals: np.ndarray,
            plate_ids: list[str],
            batch_ids: list[str],
            feat: str,
            apply_batch: bool,
        ) -> np.ndarray:
            t_vals = apply_transform(raw_vals, cfg.transform, cfg.asinh_cofactor)
            if cfg.method == "none":
                out = t_vals
            else:
                out = np.full_like(t_vals, np.nan)
                plate_arr = np.asarray(plate_ids, dtype=object)
                unique_plates = np.unique(plate_arr)
                for pid in unique_plates:
                    mask = plate_arr == pid
                    gk = str(pid) if cfg.plate_matched else "__GLOBAL__"
                    p = scaling_params.get(gk, {}).get(feat)
                    if not p or p["n_control_objects"] == 0:
                        continue
                    sub = t_vals[mask]
                    if cfg.method == "robust_zscore":
                        denom = p["mad_scaled"]
                        if denom is not None and denom > 1e-12:
                            out[mask] = (sub - p["median"]) / denom
                    elif cfg.method == "zscore":
                        denom = p["std"]
                        if denom is not None and denom > 1e-12:
                            out[mask] = (sub - p["mean"]) / denom
                    elif cfg.method == "percent_of_control":
                        med = p["median"]
                        if med is not None and abs(med) > 1e-12:
                            out[mask] = 100.0 * (sub / med)
                    elif cfg.method == "fold_change":
                        med = p["median"]
                        if med is not None and abs(med) > 1e-12:
                            out[mask] = sub / med

            if apply_batch and cfg.batch_correction != "none" and feat in batch_params:
                b_arr = np.asarray(batch_ids, dtype=object)
                for b_id, bp in batch_params[feat].items():
                    bmask = b_arr == b_id
                    if not np.any(bmask):
                        continue
                    if cfg.batch_correction == "median_center":
                        out[bmask] = out[bmask] - bp["shift"]
                    elif cfg.batch_correction == "location_scale":
                        out[bmask] = (out[bmask] - bp["batch_median"]) * bp["scale_factor"] + bp["global_median"]
            return out

        # If explicit batch correction is enabled, compute per-batch vehicle stats from a first streaming pass
        if cfg.batch_correction != "none":
            if progress_cb:
                progress_cb(0.35, f"Estimating explicit batch correction ({cfg.batch_correction})...")
            # Query vehicle control objects only (compact) for batch alignment & before/after QC
            feat_select = ", ".join(f'r."{f}"' for f in active_features)
            veh_rel = con.execute(
                f"""
                SELECT r."__plate_id", COALESCE(m."{batch_col}", 'default') AS b_id, {feat_select}
                FROM read_parquet('{raw_sql}') r
                INNER JOIN read_parquet('{map_sql}') m
                  ON r."__plate_id" = m.plate_id AND r."__well" = m.well
                WHERE {keep_sql} AND m.control_type = '{ctrl_escaped}'
                """
            )
            veh_cols = veh_rel.fetchnumpy()
            if len(veh_cols["__plate_id"]) > 0:
                p_list = [str(x) for x in veh_cols["__plate_id"]]
                b_list = [str(x) for x in veh_cols["b_id"]]
                unique_batches = sorted(set(b_list))
                before_dispersions = []
                after_dispersions = []
                for feat in active_features:
                    norm_before = _normalize_column(
                        np.asarray(veh_cols[feat], dtype=np.float64),
                        p_list,
                        b_list,
                        feat,
                        apply_batch=False,
                    )
                    b_arr = np.asarray(b_list, dtype=object)
                    finite_all = norm_before[np.isfinite(norm_before)]
                    if len(finite_all) == 0:
                        continue
                    g_med = float(np.median(finite_all))
                    g_mad = float(1.4826 * np.median(np.abs(finite_all - g_med)))
                    b_meds_before = []
                    batch_params[feat] = {}
                    for b_id in unique_batches:
                        sub = norm_before[(b_arr == b_id) & np.isfinite(norm_before)]
                        if len(sub) == 0:
                            continue
                        bm = float(np.median(sub))
                        bmad = float(1.4826 * np.median(np.abs(sub - bm)))
                        b_meds_before.append(bm)
                        scale = (g_mad / bmad) if (bmad > 1e-12 and g_mad > 1e-12) else 1.0
                        batch_params[feat][b_id] = {
                            "batch_median": bm,
                            "global_median": g_med,
                            "shift": bm - g_med,
                            "scale_factor": scale,
                        }
                    if len(b_meds_before) >= 2:
                        before_dispersions.append(float(np.std(b_meds_before)))

                    norm_after = _normalize_column(
                        np.asarray(veh_cols[feat], dtype=np.float64),
                        p_list,
                        b_list,
                        feat,
                        apply_batch=True,
                    )
                    b_meds_after = []
                    for b_id in unique_batches:
                        sub = norm_after[(b_arr == b_id) & np.isfinite(norm_after)]
                        if len(sub) > 0:
                            b_meds_after.append(float(np.median(sub)))
                    if len(b_meds_after) >= 2:
                        after_dispersions.append(float(np.std(b_meds_after)))

                batch_qc_before = {
                    "n_batches": len(unique_batches),
                    "batches": unique_batches,
                    "mean_inter_batch_vehicle_median_sd": float(np.mean(before_dispersions)) if before_dispersions else 0.0,
                }
                batch_qc_after = {
                    "n_batches": len(unique_batches),
                    "batches": unique_batches,
                    "mean_inter_batch_vehicle_median_sd": float(np.mean(after_dispersions)) if after_dispersions else 0.0,
                }

        # 4. Stream joined raw objects + plate map metadata + normalized features into cache/normalized_objects.parquet
        if progress_cb:
            progress_cb(0.45, "Writing normalized single-cell Parquet table in bounded batches...")

        total_rows = int(
            con.execute(
                f"""
                SELECT COUNT(*)
                FROM read_parquet('{raw_sql}') r
                INNER JOIN read_parquet('{map_sql}') m
                  ON r."__plate_id" = m.plate_id AND r."__well" = m.well
                WHERE {keep_sql}
                """
            ).fetchone()[0]
        )

        # Build Arrow streaming reader via DuckDB RecordBatchReader (bounded memory!)
        join_query = f"""
            SELECT r.*,
                   m.compound AS __compound,
                   m.concentration AS __concentration,
                   m.unit AS __unit,
                   m.concentration_molar AS __concentration_molar,
                   m.control_type AS __control_type,
                   m.cell_model AS __cell_model,
                   COALESCE(NULLIF(r."__time_point", ''), m.time_point) AS __resolved_time_point,
                   m.replicate AS __replicate,
                   m.batch AS __batch
            FROM read_parquet('{raw_sql}') r
            INNER JOIN read_parquet('{map_sql}') m
              ON r."__plate_id" = m.plate_id AND r."__well" = m.well
            WHERE {keep_sql}
        """

        staging_path = workspace.new_staging_path(".parquet")
        stream_cur = con.cursor()
        rel = stream_cur.sql(join_query)
        if hasattr(rel, "to_arrow_reader"):
            reader = rel.to_arrow_reader(batch_size=batch_size)
        else:
            reader = rel.fetch_record_batch(rows_per_batch=batch_size)
        writer: Optional[pq.ParquetWriter] = None
        written_rows = 0
        try:
            for rb in reader:
                if cancel_check and cancel_check():
                    raise RuntimeError("Normalization cancelled during Parquet write.")
                if rb.num_rows == 0:
                    continue

                plate_ids = [str(x or "") for x in rb.column("__plate_id").to_pylist()]
                b_col_name = f"__{batch_col}" if f"__{batch_col}" in rb.schema.names else "__batch"
                batch_ids = [str(x or "default") for x in rb.column(b_col_name).to_pylist()]

                arrays = [rb.column(i) for i in range(rb.num_columns)]
                fields = list(rb.schema)

                for feat in active_features:
                    raw_np = rb.column(feat).to_numpy(zero_copy_only=False).astype(np.float64, copy=False)
                    norm_np = _normalize_column(raw_np, plate_ids, batch_ids, feat, apply_batch=True)
                    mask = ~np.isfinite(norm_np)
                    arrays.append(pa.array(norm_np, mask=mask, type=pa.float64()))
                    fields.append(pa.field(f"norm__{feat}", pa.float64()))

                out_schema = pa.schema(fields)
                out_batch = pa.RecordBatch.from_arrays(arrays, schema=out_schema)
                if writer is None:
                    writer = pq.ParquetWriter(str(staging_path), schema=out_schema, compression="snappy")
                writer.write_batch(out_batch)
                written_rows += rb.num_rows
                if progress_cb and total_rows > 0:
                    progress_cb(
                        0.45 + 0.54 * min(1.0, written_rows / total_rows),
                        f"Normalized {written_rows:,} / {total_rows:,} objects...",
                    )

            if writer is not None:
                writer.close()
                writer = None
            else:
                # Handle edge case of 0 matched rows gracefully
                empty_tbl = pa.table({"__plate_id": pa.array([], type=pa.string())})
                pq.write_table(empty_tbl, str(staging_path))

            atomic_publish_file(staging_path, workspace.normalized_objects_parquet)
        except Exception:
            if writer is not None:
                try:
                    writer.close()
                except Exception:
                    pass
            if staging_path.exists():
                staging_path.unlink(missing_ok=True)
            raise

        summary = {
            "config": cfg.to_dict(),
            "normalized_object_count": written_rows,
            "active_features": active_features,
            "controls_used": controls_summary,
            "missing_control_plates": missing_control_plates,
            "zero_mad_flags": zero_mad_flags,
            "scaling_parameters": scaling_params,
            "batch_correction_applied": cfg.batch_correction != "none",
            "batch_correction_qc_before": batch_qc_before,
            "batch_correction_qc_after": batch_qc_after,
            "published_at": utc_now_iso(),
        }
        workspace.update_analysis_state("normalization", summary)
        if progress_cb:
            progress_cb(1.0, f"Normalized {written_rows:,} objects across {len(active_features)} features.")
        return summary
    finally:
        con.close()
