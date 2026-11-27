"""Tests for complete export bundle, Excel policy (no full cell tables), and deterministic rerun reproducibility."""

from __future__ import annotations

from pathlib import Path

import openpyxl
import pyarrow.parquet as pq
import pytest

from hci_profiler.core.example_data import generate_synthetic_384_project
from hci_profiler.core.export import export_project_results
from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.models import CurveRequest
from hci_profiler.core.normalization import run_normalization
from hci_profiler.core.pharmacology import fit_dose_response_curve
from hci_profiler.core.phenotyping import run_embedding_and_clustering
from hci_profiler.core.plate_map import (
    parse_plate_map_files,
    save_plate_map_working_copy,
    validate_plate_map_join,
)
from hci_profiler.core.profiles import build_well_profiles, load_well_profiles
from hci_profiler.core.qc import run_qc_report
from hci_profiler.core.workspace import ProjectWorkspace


def _run_full_pipeline(root: Path, seed: int = 42):
    info = generate_synthetic_384_project(root, seed=seed, n_plates=2, base_cells_per_well=45)
    ws = ProjectWorkspace(info["workspace_dir"])
    ingest_measurement_csvs(ws)
    recs, inv_w, inv_c = parse_plate_map_files(
        ws.config.plate_map_files, ws.config.plate_map_csv_settings, ws.config.plate_map_mapping
    )
    save_plate_map_working_copy(ws, recs)
    jrep = validate_plate_map_join(ws, recs, inv_w, inv_c)
    ws.update_analysis_state("join_report", jrep.to_dict())
    run_qc_report(ws)
    run_normalization(ws)
    ws.config.embedding.max_sample_objects = 300
    ws.config.embedding.random_seed = seed
    ws.save_config()
    pheno = run_embedding_and_clustering(ws)
    build_well_profiles(ws)
    profs = load_well_profiles(ws)
    curve = fit_dose_response_curve(
        profs,
        CurveRequest(
            endpoint="cell_count",
            compound="Palbociclib_Sim",
            cell_model="MCF7_Sim",
            direction="decreasing",
            normalization="percent_of_control",
            bootstrap_n=25,
            random_seed=seed,
        ),
    )
    manifest = export_project_results(
        ws,
        root / "exports",
        curves=[curve],
        join_report=jrep.to_dict(),
        export_single_cell_csv=True,
        export_plots=True,
    )
    return ws, pheno, curve, manifest


def test_export_bundle_excel_policy_and_reproducibility(tmp_path: Path):
    ws1, pheno1, curve1, man1 = _run_full_pipeline(tmp_path / "run1", seed=42)
    ws2, pheno2, curve2, man2 = _run_full_pipeline(tmp_path / "run2", seed=42)

    # Verify reproducibility with same seed & settings
    assert pytest.approx(curve1["fit_parameters"]["relative_potency_molar"], rel=1e-9) == curve2["fit_parameters"]["relative_potency_molar"]
    assert pytest.approx(curve1["auc"]["auc_normalized_by_range"], rel=1e-9) == curve2["auc"]["auc_normalized_by_range"]
    assert pheno1["pca"]["explained_variance_ratio"] == pytest.approx(pheno2["pca"]["explained_variance_ratio"], rel=1e-6)
    assert pheno1["clustering"]["condition_proportions"] == pheno2["clustering"]["condition_proportions"]

    # Verify source-row traceability columns exist in exported single-cell Parquet
    sc_parquet = Path(man1["output_lineage"]["single_cell_parquet"])
    assert sc_parquet.exists()
    sc_cols = set(pq.read_schema(str(sc_parquet)).names)
    assert {"__source_file_id", "__source_file", "__source_row_number", "__plate_id", "__well", "__field_id", "__object_id"} <= sc_cols

    # Verify Excel workbook structure: summary sheets present, NO full single-cell sheet, links to Parquet/CSV present
    xlsx = Path(man1["output_lineage"]["excel_summary_workbook"])
    assert xlsx.exists()
    wb = openpyxl.load_workbook(str(xlsx))
    assert "Manifest_and_Data_Links" in wb.sheetnames
    assert "Plate_QC" in wb.sheetnames
    assert "Well_Summaries" in wb.sheetnames
    assert "Pharmacology_Curves" in wb.sheetnames
    assert "Curve_Well_Inputs" in wb.sheetnames
    assert "Single_Cell" not in wb.sheetnames
    manifest_text = "\n".join(str(cell.value or "") for row in wb["Manifest_and_Data_Links"].iter_rows() for cell in row)
    assert "single_cell_results.parquet" in manifest_text

    # Verify publication plots & manifest lineage
    assert Path(man1["output_lineage"]["plot_curve_1_png"]).exists()
    assert Path(man1["output_lineage"]["plot_curve_1_svg"]).exists()
    assert Path(man1["output_lineage"]["plot_pca_umap_png"]).exists()
    assert Path(man1["output_lineage"]["plot_heatmap_png"]).exists()
    assert Path(man1["output_lineage"]["run_manifest_json"]).exists()
    assert "software_versions" in man1 and "duckdb" in man1["software_versions"]
