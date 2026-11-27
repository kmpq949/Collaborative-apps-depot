"""Export engine: Parquet/optional CSV single-cell tables, Excel summary workbook, publication plots, and run manifest."""

from __future__ import annotations

import csv
import json
import math
import shutil
from pathlib import Path
from typing import Any, Optional

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import openpyxl
import pyarrow.parquet as pq
from openpyxl.styles import Alignment, Font, PatternFill

from hci_profiler.core.profiles import load_well_profiles
from hci_profiler.core.workspace import (
    ProjectWorkspace,
    atomic_write_json,
    collect_software_versions,
    utc_now_iso,
)


def _write_dicts_csv(path: Path, rows: list[dict[str, Any]], fieldnames: Optional[list[str]] = None) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if fieldnames is None:
        keys: list[str] = []
        for r in rows:
            for k in r.keys():
                if k not in keys:
                    keys.append(k)
        fieldnames = keys
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        if fieldnames:
            writer.writeheader()
        for r in rows:
            clean = {}
            for k in fieldnames:
                v = r.get(k)
                if isinstance(v, (list, dict)):
                    clean[k] = json.dumps(v)
                elif v is None:
                    clean[k] = ""
                else:
                    clean[k] = v
            writer.writerow(clean)
    return path


def _stream_parquet_to_csv(parquet_path: Path, csv_path: Path, batch_size: int = 50_000) -> Path:
    """Stream a potentially very large Parquet file to CSV in bounded batches."""
    pf = pq.ParquetFile(str(parquet_path))
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    with csv_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.writer(fh)
        header_written = False
        for rb in pf.iter_batches(batch_size=batch_size):
            if not header_written:
                writer.writerow(rb.schema.names)
                header_written = True
            cols = [rb.column(i).to_pylist() for i in range(rb.num_columns)]
            for row in zip(*cols):
                writer.writerow(["" if v is None else v for v in row])
    return csv_path


def plot_dose_response_figure(curve: dict[str, Any], out_png: Path, out_svg: Optional[Path] = None) -> None:
    """Generate publication-ready dose-response figure with separate zero-dose vehicle panel and log-scale positive doses."""
    req = curve["request"]
    unit = req.get("concentration_unit", "uM")
    well_inputs = [w for w in curve.get("well_inputs", []) if w.get("log10_molar") is not None]
    veh_inputs = curve.get("vehicle_inputs", [])
    rep_sums = curve.get("replicate_summaries", [])
    pred_grid = curve.get("prediction_grid", [])

    fig, (ax_veh, ax_dose) = plt.subplots(
        1,
        2,
        figsize=(7.5, 4.6),
        dpi=300,
        gridspec_kw={"width_ratios": [1.0, 4.5], "wspace": 0.08},
        sharey=True,
    )

    # Left panel: Zero-dose vehicle control
    if veh_inputs:
        rng = np.random.default_rng(0)
        vy = np.array([float(v["response"]) for v in veh_inputs], dtype=np.float64)
        vx = rng.uniform(-0.14, 0.14, size=len(vy))
        ax_veh.scatter(vx, vy, color="#4B5563", alpha=0.75, s=26, zorder=3, label="Vehicle wells")
        ax_veh.hlines(float(np.median(vy)), -0.25, 0.25, colors="#111827", linewidths=2.0, zorder=4)
    ax_veh.set_xlim(-0.5, 0.5)
    ax_veh.set_xticks([0])
    ax_veh.set_xticklabels(["Vehicle\n(0)"])
    ax_veh.set_ylabel(f"{req['endpoint']} ({req.get('normalization', 'none')})")
    ax_veh.grid(axis="y", linestyle=":", alpha=0.5)
    ax_veh.spines["top"].set_visible(False)
    ax_veh.spines["right"].set_visible(False)

    # Right panel: Positive doses on log10 scale
    if well_inputs:
        wx = [float(w["concentration_display"]) for w in well_inputs]
        wy = [float(w["response"]) for w in well_inputs]
        ax_dose.scatter(wx, wy, color="#2563EB", alpha=0.55, s=24, zorder=3, label="Individual wells")

    if rep_sums:
        rx = [float(r["concentration_display"]) for r in rep_sums]
        ry = [float(r["mean"]) for r in rep_sums]
        rsd = [float(r["sd"]) if r["sd"] is not None else 0.0 for r in rep_sums]
        ax_dose.errorbar(
            rx,
            ry,
            yerr=rsd,
            fmt="o",
            color="#1E3A8A",
            ecolor="#60A5FA",
            capsize=3,
            markersize=5,
            zorder=4,
            label="Replicate mean ± SD",
        )

    if pred_grid:
        px = [float(p["concentration_display"]) for p in pred_grid]
        py = [float(p["predicted"]) for p in pred_grid]
        ax_dose.plot(px, py, color="#DC2626", linewidth=2.0, zorder=5, label="4PL fit")
        if pred_grid[0].get("ci95_low") is not None:
            plo = [float(p["ci95_low"]) for p in pred_grid]
            phi = [float(p["ci95_high"]) for p in pred_grid]
            ax_dose.fill_between(px, plo, phi, color="#FCA5A5", alpha=0.35, zorder=2, label="95% CI band")

    ax_dose.set_xscale("log")
    ax_dose.set_xlabel(f"Concentration ({unit}, log scale)")
    ax_dose.grid(True, which="major", linestyle=":", alpha=0.5)
    ax_dose.spines["top"].set_visible(False)
    ax_dose.spines["right"].set_visible(False)
    ax_dose.legend(frameon=False, fontsize=8, loc="best")

    fp = curve.get("fit_parameters", {})
    pot_disp = fp.get("relative_potency_display")
    p_met = fp.get("p_metric")
    status = curve.get("potency_status", "not_estimable")
    if status == "estimable" and pot_disp is not None and p_met is not None:
        subtitle = f"{curve['potency_label']} = {pot_disp:.4g} {unit} ({curve['p_metric_label']} = {p_met:.2f})"
    else:
        subtitle = f"{curve['potency_label']}: {status}"

    fig.suptitle(f"{req['compound']} — {req['endpoint']}\n{subtitle}", fontsize=10, fontweight="bold")
    fig.subplots_adjust(top=0.84, bottom=0.14, left=0.12, right=0.97)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(str(out_png), dpi=300)
    if out_svg is not None:
        fig.savefig(str(out_svg))
    plt.close(fig)


def plot_umap_and_pca_figure(workspace: ProjectWorkspace, phenotyping: dict[str, Any], out_png: Path) -> None:
    """Export publication-ready PCA variance + UMAP exploratory scatter plot with displayed object count."""
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(9.5, 4.2), dpi=300)

    pca = phenotyping.get("pca", {})
    evr = pca.get("explained_variance_ratio", [])
    if evr:
        pcs = np.arange(1, len(evr) + 1)
        ax1.bar(pcs, [100.0 * v for v in evr], color="#2563EB", alpha=0.8, label="Individual PC")
        ax1.plot(pcs, [100.0 * v for v in pca.get("cumulative_variance_ratio", [])], "o-", color="#DC2626", label="Cumulative")
        ax1.set_xlabel("Principal Component")
        ax1.set_ylabel("Explained Variance (%)")
        ax1.set_title(f"Batched PCA (n={pca.get('n_objects_fitted', 0):,} objects)")
        ax1.legend(frameon=False, fontsize=8)
        ax1.grid(axis="y", linestyle=":", alpha=0.5)

    if workspace.embedding_parquet.exists():
        tbl = pq.read_table(str(workspace.embedding_parquet))
        u1 = tbl.column("UMAP1").to_numpy(zero_copy_only=False)
        u2 = tbl.column("UMAP2").to_numpy(zero_copy_only=False)
        cl = tbl.column("cluster_id").to_numpy(zero_copy_only=False)
        sc = ax2.scatter(u1, u2, c=cl, cmap="tab10", s=6, alpha=0.7)
        ax2.set_xlabel("UMAP 1 (exploratory only)")
        ax2.set_ylabel("UMAP 2 (exploratory only)")
        samp = phenotyping.get("sampling", {})
        ax2.set_title(
            f"UMAP (displayed n={len(u1):,} of {samp.get('total_eligible_objects', len(u1)):,}; "
            f"{samp.get('sampling_method', 'sample')})"
        )
        plt.colorbar(sc, ax=ax2, label="Cluster ID")

    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(str(out_png), dpi=300)
    plt.close(fig)


def plot_well_heatmap_figure(well_profiles: list[dict[str, Any]], heatmap_features: list[str], out_png: Path) -> None:
    """Export well/condition normalized feature heatmap."""
    if not well_profiles or not heatmap_features:
        return
    # Aggregate by (compound, concentration_molar) for legible heatmap
    groups: dict[str, list[dict[str, Any]]] = {}
    for w in well_profiles:
        if w.get("control_type") == "blank":
            continue
        cm = w.get("concentration_molar")
        if w.get("control_type") == "vehicle":
            label = f"Vehicle ({w.get('compound', 'DMSO')})"
        elif cm is not None and cm > 0:
            label = f"{w.get('compound', '')} ({cm * 1e6:.3g} uM)"
        else:
            label = f"{w.get('compound', '')} ({w.get('control_type', '')})"
        groups.setdefault(label, []).append(w)

    labels = sorted(groups.keys())[:40]
    feats = heatmap_features[:20]
    mat = np.zeros((len(labels), len(feats)), dtype=np.float64)
    for i, lbl in enumerate(labels):
        for j, f in enumerate(feats):
            vals = [float(r[f]) for r in groups[lbl] if r.get(f) is not None and math.isfinite(float(r[f]))]
            mat[i, j] = float(np.median(vals)) if vals else 0.0

    fig, ax = plt.subplots(figsize=(max(6.5, len(feats) * 0.45), max(4.5, len(labels) * 0.28)), dpi=250)
    im = ax.imshow(np.clip(mat, -5.0, 5.0), aspect="auto", cmap="RdBu_r", vmin=-5.0, vmax=5.0)
    ax.set_yticks(np.arange(len(labels)))
    ax.set_yticklabels(labels, fontsize=7)
    ax.set_xticks(np.arange(len(feats)))
    ax.set_xticklabels([f.removeprefix("med__norm__") for f in feats], rotation=45, ha="right", fontsize=7)
    ax.set_title("Condition-Level Phenotypic Feature Heatmap (Median Normalized Z-Score)")
    plt.colorbar(im, ax=ax, label="Robust Z-Score (clipped ±5)")
    fig.tight_layout()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(str(out_png), dpi=250)
    plt.close(fig)


def _style_header_row(ws) -> None:
    fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    font = Font(color="FFFFFF", bold=True, size=10)
    for cell in ws[1]:
        cell.fill = fill
        cell.font = font
        cell.alignment = Alignment(horizontal="center", vertical="center")


def _append_table_sheet(wb: openpyxl.Workbook, title: str, rows: list[dict[str, Any]], columns: Optional[list[str]] = None) -> None:
    ws = wb.create_sheet(title=title[:31])
    if not rows:
        ws.append(["No records available"])
        return
    cols = columns or list(rows[0].keys())
    ws.append(cols)
    _style_header_row(ws)
    for r in rows:
        out_row = []
        for c in cols:
            v = r.get(c)
            if isinstance(v, (list, dict)):
                out_row.append(json.dumps(v))
            elif isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
                out_row.append(None)
            else:
                out_row.append(v)
        ws.append(out_row)
    ws.freeze_panes = "A2"


def export_project_results(
    workspace: ProjectWorkspace,
    output_dir: str | Path,
    curves: Optional[list[dict[str, Any]]] = None,
    join_report: Optional[dict[str, Any]] = None,
    export_single_cell_csv: bool = False,
    export_plots: bool = True,
) -> dict[str, Any]:
    """Export complete analysis bundle (Parquet, optional CSV, Excel workbook, plots, and run manifest)."""
    out_root = Path(output_dir).expanduser().resolve()
    out_root.mkdir(parents=True, exist_ok=True)
    plots_dir = out_root / "plots"
    tables_dir = out_root / "tables"
    plots_dir.mkdir(exist_ok=True)
    tables_dir.mkdir(exist_ok=True)

    analysis_state = workspace.load_analysis_state()
    qc_report = analysis_state.get("qc_report", {})
    norm_report = analysis_state.get("normalization", {})
    pheno_report = analysis_state.get("phenotyping", {})
    well_summary_meta = analysis_state.get("well_profiles", {})
    well_profiles = load_well_profiles(workspace)
    curves = list(curves if curves is not None else analysis_state.get("curves", []))
    join_report = join_report if join_report is not None else analysis_state.get("join_report", {})
    feature_meta = [f.to_dict() for f in workspace.load_feature_metadata()]

    exported_files: dict[str, str] = {}

    # 1. Single-cell Parquet (and optional streamed CSV) — kept OUT of Excel!
    sc_source = (
        workspace.normalized_objects_parquet
        if workspace.normalized_objects_parquet.exists()
        else workspace.raw_objects_parquet
    )
    if sc_source.exists():
        sc_parquet_out = out_root / "single_cell_results.parquet"
        shutil.copy2(sc_source, sc_parquet_out)
        exported_files["single_cell_parquet"] = str(sc_parquet_out)
        if export_single_cell_csv:
            sc_csv_out = out_root / "single_cell_results.csv"
            _stream_parquet_to_csv(sc_parquet_out, sc_csv_out)
            exported_files["single_cell_csv"] = str(sc_csv_out)

    # 2. Cluster annotations Parquet/CSV if available
    if workspace.clusters_parquet.exists():
        cl_out = out_root / "single_cell_clusters.parquet"
        shutil.copy2(workspace.clusters_parquet, cl_out)
        exported_files["single_cell_clusters_parquet"] = str(cl_out)
    if pheno_report.get("clustering", {}).get("condition_proportions"):
        p = _write_dicts_csv(
            tables_dir / "cluster_condition_proportions.csv",
            pheno_report["clustering"]["condition_proportions"],
        )
        exported_files["cluster_condition_proportions_csv"] = str(p)
    if pheno_report.get("clustering", {}).get("well_distributions"):
        p = _write_dicts_csv(
            tables_dir / "cluster_well_distributions.csv",
            pheno_report["clustering"]["well_distributions"],
        )
        exported_files["cluster_well_distributions_csv"] = str(p)

    # 3. Join report, QC metrics, exclusions, feature metadata, gates
    if join_report:
        jp = atomic_write_json(tables_dir / "plate_map_join_report.json", join_report)
        exported_files["plate_map_join_report_json"] = str(jp)

    if qc_report:
        qp = atomic_write_json(tables_dir / "qc_metrics.json", qc_report)
        exported_files["qc_metrics_json"] = str(qp)
        if qc_report.get("exclusions"):
            ex_p = _write_dicts_csv(tables_dir / "exclusions.csv", qc_report["exclusions"])
            exported_files["exclusions_csv"] = str(ex_p)
        if qc_report.get("plate_assay_qc"):
            pq_p = _write_dicts_csv(tables_dir / "plate_assay_qc.csv", qc_report["plate_assay_qc"])
            exported_files["plate_assay_qc_csv"] = str(pq_p)

    if feature_meta:
        fm_p = _write_dicts_csv(tables_dir / "feature_metadata.csv", feature_meta)
        exported_files["feature_metadata_csv"] = str(fm_p)

    gates_list = well_summary_meta.get("applied_gates", [g.to_dict() for g in workspace.config.gates])
    if gates_list:
        gp = _write_dicts_csv(tables_dir / "gate_thresholds.csv", gates_list)
        exported_files["gate_thresholds_csv"] = str(gp)

    # 4. Well summaries
    if well_profiles:
        wp_csv = _write_dicts_csv(tables_dir / "well_summaries.csv", well_profiles)
        exported_files["well_summaries_csv"] = str(wp_csv)
    if workspace.well_profiles_parquet.exists():
        wp_pq = out_root / "well_summaries.parquet"
        shutil.copy2(workspace.well_profiles_parquet, wp_pq)
        exported_files["well_summaries_parquet"] = str(wp_pq)

    # 5. Curve parameters, fit diagnostics, and per-well curve inputs
    curve_param_rows: list[dict[str, Any]] = []
    curve_well_input_rows: list[dict[str, Any]] = []
    for idx, c in enumerate(curves):
        req = c.get("request", {})
        fp = c.get("fit_parameters", {})
        obs = c.get("observed_summary", {})
        auc = c.get("auc", {})
        boot = c.get("bootstrap", {})
        gm = c.get("growth_metrics", {})
        curve_param_rows.append(
            {
                "curve_index": idx + 1,
                "compound": req.get("compound"),
                "endpoint": req.get("endpoint"),
                "cell_model": req.get("cell_model") or "All",
                "time_point": req.get("time_point") or "All",
                "direction": req.get("direction"),
                "normalization": req.get("normalization"),
                "concentration_unit": req.get("concentration_unit"),
                "potency_label": c.get("potency_label"),
                "potency_status": c.get("potency_status"),
                "relative_potency_display": fp.get("relative_potency_display"),
                "relative_potency_molar": fp.get("relative_potency_molar"),
                "p_metric": fp.get("p_metric"),
                "absolute_50_display": fp.get("absolute_50_display"),
                "absolute_50_molar": fp.get("absolute_50_molar"),
                "bottom": fp.get("bottom"),
                "top": fp.get("top"),
                "hill_slope": fp.get("hill_slope"),
                "r_squared": fp.get("r_squared"),
                "rmse": fp.get("rmse"),
                "max_observed_response": obs.get("max_observed_response"),
                "n_positive_wells": obs.get("n_positive_wells"),
                "n_distinct_doses": obs.get("n_distinct_positive_doses"),
                "auc_raw": auc.get("auc_raw"),
                "auc_normalized_by_range": auc.get("auc_normalized_by_range"),
                "activity_area": auc.get("activity_area"),
                "auc_log10_m_range": auc.get("log10_m_range"),
                "ci_estimable": boot.get("ci_estimable"),
                "bootstrap_unit": boot.get("experimental_unit"),
                "bootstrap_n_units": boot.get("n_independent_units"),
                "potency_display_ci95": boot.get("potency_display_ci95"),
                "gi50_display": gm.get("gi50_display"),
                "gr50_display": gm.get("gr50_display"),
                "converged": c.get("converged"),
                "flags": c.get("flags"),
            }
        )
        for w in c.get("well_inputs", []) + c.get("vehicle_inputs", []):
            curve_well_input_rows.append(
                {
                    "curve_index": idx + 1,
                    "curve_compound": req.get("compound"),
                    "endpoint": req.get("endpoint"),
                    **w,
                }
            )

    if curve_param_rows:
        cp_csv = _write_dicts_csv(tables_dir / "curve_parameters_and_diagnostics.csv", curve_param_rows)
        exported_files["curve_parameters_csv"] = str(cp_csv)
        cp_json = atomic_write_json(tables_dir / "curves_full.json", curves)
        exported_files["curves_full_json"] = str(cp_json)
    if curve_well_input_rows:
        cw_csv = _write_dicts_csv(tables_dir / "curve_per_well_inputs.csv", curve_well_input_rows)
        exported_files["curve_per_well_inputs_csv"] = str(cw_csv)

    # 6. Publication-ready plots
    if export_plots:
        for idx, c in enumerate(curves):
            comp_safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(c["request"]["compound"]))
            ep_safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(c["request"]["endpoint"]))
            png_p = plots_dir / f"dose_response_{idx + 1}_{comp_safe}_{ep_safe}.png"
            svg_p = plots_dir / f"dose_response_{idx + 1}_{comp_safe}_{ep_safe}.svg"
            plot_dose_response_figure(c, png_p, svg_p)
            exported_files[f"plot_curve_{idx + 1}_png"] = str(png_p)
            exported_files[f"plot_curve_{idx + 1}_svg"] = str(svg_p)
        if pheno_report:
            up = plots_dir / "pca_and_umap_explorer.png"
            plot_umap_and_pca_figure(workspace, pheno_report, up)
            exported_files["plot_pca_umap_png"] = str(up)
        if well_profiles and well_summary_meta.get("heatmap_features"):
            hp = plots_dir / "well_phenotypic_heatmap.png"
            plot_well_heatmap_figure(well_profiles, well_summary_meta["heatmap_features"], hp)
            exported_files["plot_heatmap_png"] = str(hp)

    # 7. Multi-sheet Excel workbook (plate, well, pharmacology, QC, manifest — NO full cell tables!)
    xlsx_path = out_root / "hci_pharmacology_summary.xlsx"
    wb = openpyxl.Workbook()
    ws0 = wb.active
    ws0.title = "Manifest_and_Data_Links"
    ws0.append(["Field", "Value"])
    _style_header_row(ws0)
    ws0.append(["Project Name", workspace.config.project_name])
    ws0.append(["Exported At (UTC)", utc_now_iso()])
    ws0.append(["Random Seed", workspace.config.random_seed])
    ws0.append(["Object Entity Label", workspace.config.column_mapping.object_entity_label])
    ws0.append(["Single-Cell Table Policy", "Full single-cell tables are kept out of Excel by default. See Parquet/CSV links below."])
    for k, v in sorted(exported_files.items()):
        ws0.append([f"Export: {k}", Path(v).name])
    ws0.freeze_panes = "A2"

    _append_table_sheet(wb, "Plate_QC", qc_report.get("plate_assay_qc", []))
    # Keep Well_Summaries concise and readable in Excel (core columns + gates + distance + first 12 medians)
    if well_profiles:
        priority_cols = [
            "plate_id",
            "well",
            "compound",
            "concentration",
            "unit",
            "concentration_molar",
            "control_type",
            "cell_model",
            "time_point",
            "replicate",
            "batch",
            "cell_count",
            "field_count",
            "multivariate_distance_from_vehicle",
            "similarity_to_vehicle_cosine",
            "similarity_to_positive_cosine",
        ]
        all_keys = list(well_profiles[0].keys())
        gate_cols = [k for k in all_keys if k.startswith("gate__")]
        org_cols = [k for k in all_keys if k in ("n_organoids", "median_cells_per_organoid", "organoid_weighting")]
        med_cols = [k for k in all_keys if k.startswith("med__") and not k.startswith("med__norm__")][:12]
        excel_well_cols = [c for c in priority_cols if c in all_keys] + gate_cols + org_cols + med_cols
        _append_table_sheet(wb, "Well_Summaries", well_profiles, columns=excel_well_cols)
    else:
        _append_table_sheet(wb, "Well_Summaries", [])

    _append_table_sheet(wb, "Pharmacology_Curves", curve_param_rows)
    _append_table_sheet(wb, "Curve_Well_Inputs", curve_well_input_rows)
    _append_table_sheet(wb, "Exclusions", qc_report.get("exclusions", []))
    _append_table_sheet(wb, "Gate_Thresholds", gates_list)
    _append_table_sheet(wb, "Feature_Metadata", feature_meta)
    wb.save(str(xlsx_path))
    exported_files["excel_summary_workbook"] = str(xlsx_path)

    # 8. Run manifest with full settings, versions, source provenance, and output lineage
    manifest = {
        "exported_at": utc_now_iso(),
        "software_versions": collect_software_versions(),
        "project_config": workspace.config.to_dict(),
        "cache_state": workspace.load_cache_state(),
        "normalization_summary": {
            "config": norm_report.get("config"),
            "missing_control_plates": norm_report.get("missing_control_plates"),
            "zero_mad_flags": norm_report.get("zero_mad_flags"),
            "batch_correction_applied": norm_report.get("batch_correction_applied"),
        },
        "phenotyping_summary": {
            "sampling": pheno_report.get("sampling"),
            "clustering_assignment_method": pheno_report.get("clustering", {}).get("assignment_method"),
            "full_data_assigned": pheno_report.get("clustering", {}).get("full_data_assigned"),
        },
        "output_lineage": exported_files,
        "telemetry": "disabled (100% local processing)",
    }
    manifest_path = atomic_write_json(out_root / "run_manifest.json", manifest)
    exported_files["run_manifest_json"] = str(manifest_path)

    return manifest
