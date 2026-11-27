"""Tests for disk-backed QC counts, flags, exclusions, plate-matched normalization, and explicit batch correction."""

from __future__ import annotations

from pathlib import Path

import pyarrow.parquet as pq

from hci_profiler.core.example_data import generate_synthetic_384_project
from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.normalization import run_normalization
from hci_profiler.core.plate_map import parse_plate_map_files, save_plate_map_working_copy
from hci_profiler.core.qc import run_qc_report
from hci_profiler.core.workspace import ProjectWorkspace


def test_qc_flags_exclusions_and_normalization(tmp_path: Path):
    info = generate_synthetic_384_project(tmp_path, seed=42, n_plates=3, base_cells_per_well=70)
    ws = ProjectWorkspace(info["workspace_dir"])
    ingest_measurement_csvs(ws)
    recs, _, _ = parse_plate_map_files(
        ws.config.plate_map_files, ws.config.plate_map_csv_settings, ws.config.plate_map_mapping
    )
    save_plate_map_working_copy(ws, recs)

    # Exclude one specific well explicitly and check pre vs post counts
    ws.config.qc_rules.excluded_wells = [{"plate_id": "PLATE_RUN1", "well": "A01", "reason": "Bubbles in FOV"}]
    ws.config.qc_rules.min_cells_per_well = 30
    ws.save_config()

    qc = run_qc_report(ws)
    assert qc["pre_filter_object_count"] > qc["post_filter_object_count"]
    assert qc["excluded_object_count"] > 0
    assert len(qc["exclusions"]) == 1
    assert qc["exclusions"][0]["reason"] == "Bubbles in FOV"

    # High-correlation feature pair (Nucleus Area vs Nucleus Perimeter) detected
    assert len(qc["high_correlation_pairs"]) >= 1
    # Low-variance feature (Constant Artifact [AU]) flagged
    const_fq = next(f for f in qc["feature_qc"] if "constant_artifact" in f["feature"])
    assert "low_variance" in const_fq["flags"]

    # Plate Z-prime and robust Z-prime computed and strong (> 0.5) on synthetic data
    assert len(qc["plate_assay_qc"]) == 3
    for pqc in qc["plate_assay_qc"]:
        assert pqc["z_prime"] is not None and pqc["z_prime"] > 0.5
        assert pqc["robust_z_prime"] is not None and pqc["robust_z_prime"] > 0.5
        assert pqc["vehicle_cv"] is not None and pqc["vehicle_cv"] < 0.2

    # Plate-matched robust z-score normalization + explicit batch correction with before/after QC
    ws.config.normalization.transform = "log1p"
    ws.config.normalization.method = "robust_zscore"
    ws.config.normalization.plate_matched = True
    ws.config.normalization.batch_correction = "median_center"
    ws.save_config()

    norm = run_normalization(ws)
    assert norm["normalized_object_count"] == qc["post_filter_object_count"]
    assert len(norm["missing_control_plates"]) == 0
    # Zero MAD flagged cleanly on Constant Artifact feature
    assert any("constant_artifact" in z["feature"] for z in norm["zero_mad_flags"])
    assert norm["batch_correction_applied"] is True
    assert "mean_inter_batch_vehicle_median_sd" in norm["batch_correction_qc_before"]
    assert "mean_inter_batch_vehicle_median_sd" in norm["batch_correction_qc_after"]
    assert (
        norm["batch_correction_qc_after"]["mean_inter_batch_vehicle_median_sd"]
        <= norm["batch_correction_qc_before"]["mean_inter_batch_vehicle_median_sd"] + 1e-9
    )

    # Verify raw feature values are preserved alongside norm__ columns
    schema_names = set(pq.read_schema(str(ws.normalized_objects_parquet)).names)
    assert "nucleus_area_um_2" in schema_names
    assert "norm__nucleus_area_um_2" in schema_names
