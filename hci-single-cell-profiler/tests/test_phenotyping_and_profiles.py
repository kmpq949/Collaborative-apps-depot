"""Tests for batched PCA, stratified sampling, UMAP/PHATE, full-data clustering, 3D organoid rollup, profiles & FDR."""

from __future__ import annotations

from pathlib import Path

from hci_profiler.core.example_data import generate_synthetic_384_project
from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.normalization import run_normalization
from hci_profiler.core.phenotyping import run_embedding_and_clustering
from hci_profiler.core.plate_map import parse_plate_map_files, save_plate_map_working_copy
from hci_profiler.core.profiles import (
    build_well_profiles,
    compare_features_across_conditions,
    load_well_profiles,
)
from hci_profiler.core.workspace import ProjectWorkspace


def test_phenotyping_profiles_organoids_and_fdr(tmp_path: Path):
    info = generate_synthetic_384_project(
        tmp_path,
        seed=42,
        n_plates=2,
        base_cells_per_well=60,
        include_organoids=True,
    )
    ws = ProjectWorkspace(info["workspace_dir"])
    ingest_measurement_csvs(ws)
    recs, _, _ = parse_plate_map_files(
        ws.config.plate_map_files, ws.config.plate_map_csv_settings, ws.config.plate_map_mapping
    )
    save_plate_map_working_copy(ws, recs)
    run_normalization(ws)

    ws.config.embedding.pca_components = 8
    ws.config.embedding.pca_batch_size = 5000
    ws.config.embedding.max_sample_objects = 600
    ws.config.embedding.run_phate = True
    ws.config.embedding.phate_max_objects = 200
    ws.config.embedding.n_clusters = 4
    ws.config.embedding.assign_full_data = True
    ws.save_config()

    pheno = run_embedding_and_clustering(ws)
    assert pheno["pca"]["n_components"] == 8
    assert pheno["pca"]["n_objects_fitted"] > 5000
    assert pheno["sampling"]["displayed_objects"] <= 600
    assert len(pheno["sampling"]["coverage"]) > 0
    assert pheno["phate"]["enabled"] is True and pheno["phate"]["displayed_objects"] == 200
    assert pheno["clustering"]["full_data_assigned"] is True
    assert pheno["clustering"]["condition_proportions"][0]["basis"] == "all_eligible_objects"
    assert sum(cs["full_data_count"] for cs in pheno["clustering"]["cluster_summaries"]) == pheno["sampling"]["total_eligible_objects"]

    # Build well profiles with 3D organoid rollup + biology gates + multivariate distance (NOT UMAP!)
    prof_meta = build_well_profiles(ws, organoid_weighting="equal_organoid")
    assert prof_meta["has_3d_organoids"] is True
    assert prof_meta["organoid_weighting"] == "equal_organoid"
    assert prof_meta["distance_space"]["uses_umap_coordinates"] is False
    gate_names = {g["name"] for g in prof_meta["applied_gates"]}
    assert {"EdU_positive_fraction", "Ki67_positive_fraction", "pH3_positive_fraction"} <= gate_names

    profs = load_well_profiles(ws)
    assert len(profs) > 100
    assert "multivariate_distance_from_vehicle" in profs[0]
    assert "n_organoids" in profs[0]
    assert prof_meta["replicate_concordance"]["median_within_condition_pearson"] is not None

    # Design-aware multi-feature FDR comparison
    fdr = compare_features_across_conditions(profs, compound="Olaparib_Sim")
    assert fdr["multiple_testing_method"] == "Benjamini-Hochberg FDR"
    assert len(fdr["results"]) > 0
    assert any(r["significant_fdr_0_05"] for r in fdr["results"])
