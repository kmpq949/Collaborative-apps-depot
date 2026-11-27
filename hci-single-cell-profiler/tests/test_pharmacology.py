"""Tests for 4PL potency recovery within tolerance, relative vs absolute 50%, GI50/GR50 gating, CI suppression & flags."""

from __future__ import annotations

import math
from pathlib import Path

from hci_profiler.core.example_data import GROUND_TRUTH_POTENCIES, generate_synthetic_384_project
from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.models import CurveRequest
from hci_profiler.core.normalization import run_normalization
from hci_profiler.core.pharmacology import compare_compounds_auc, fit_dose_response_curve
from hci_profiler.core.plate_map import parse_plate_map_files, save_plate_map_working_copy
from hci_profiler.core.profiles import build_well_profiles, load_well_profiles
from hci_profiler.core.workspace import ProjectWorkspace


def _prepare_profiles(tmp_path: Path, n_plates: int = 3):
    info = generate_synthetic_384_project(tmp_path, seed=42, n_plates=n_plates, base_cells_per_well=80)
    ws = ProjectWorkspace(info["workspace_dir"])
    ingest_measurement_csvs(ws)
    recs, _, _ = parse_plate_map_files(
        ws.config.plate_map_files, ws.config.plate_map_csv_settings, ws.config.plate_map_mapping
    )
    save_plate_map_working_copy(ws, recs)
    run_normalization(ws)
    meta = build_well_profiles(ws)
    profs = load_well_profiles(ws)
    return ws, meta, profs


def test_known_synthetic_potency_recovery_and_growth_metrics(tmp_path: Path):
    _ws, meta, profs = _prepare_profiles(tmp_path, n_plates=3)

    # 1. Palbociclib_Sim cell_count IC50 (true = 0.10 uM on MCF7_Sim; tolerance +/- 0.25 log10 units)
    c_palbo = fit_dose_response_curve(
        profs,
        CurveRequest(
            endpoint="cell_count",
            compound="Palbociclib_Sim",
            cell_model="MCF7_Sim",
            concentration_unit="uM",
            direction="decreasing",
            normalization="percent_of_control",
            bootstrap_n=40,
            random_seed=42,
        ),
    )
    assert c_palbo["converged"] is True
    assert c_palbo["potency_status"] == "estimable"
    est_ic50 = c_palbo["fit_parameters"]["relative_potency_display"]
    true_ic50 = GROUND_TRUTH_POTENCIES["Palbociclib_Sim"]["cell_count_ic50_uM"]
    assert abs(math.log10(est_ic50) - math.log10(true_ic50)) < 0.20

    # Distinguish relative IC50 (half fitted span, bottom ~35% -> midpoint ~67.5%) vs absolute 50% inhibition!
    abs_ic50 = c_palbo["fit_parameters"]["absolute_50_display"]
    assert abs_ic50 is not None
    assert abs_ic50 > est_ic50  # Because bottom plateau is ~35%, crossing 50% requires a higher dose than crossing 67.5%!

    # pIC50 uses Molar units: 0.10 uM = 1e-7 M -> pIC50 ~ 7.0
    assert abs(c_palbo["fit_parameters"]["p_metric"] - 7.0) < 0.20

    # Unit-aware bootstrap CI enabled with 3 independent runs
    assert c_palbo["bootstrap"]["ci_estimable"] is True
    assert c_palbo["bootstrap"]["experimental_unit"] == "replicate"
    assert c_palbo["bootstrap"]["n_independent_units"] == 3

    # GI50 & GR50 enabled because time_zero + vehicle controls exist
    assert c_palbo["growth_metrics"]["enabled"] is True
    assert c_palbo["growth_metrics"]["gi50_display"] is not None
    assert c_palbo["growth_metrics"]["gr50_display"] is not None

    # 2. Olaparib_Sim nuclear γH2AX EC50 (true = 0.50 uM on MCF7_Sim)
    yh2ax_ep = [b["endpoint"] for b in meta["biology_endpoints"] if b["role"] == "yh2ax"][0]
    c_olap = fit_dose_response_curve(
        profs,
        CurveRequest(
            endpoint=yh2ax_ep,
            compound="Olaparib_Sim",
            cell_model="MCF7_Sim",
            concentration_unit="uM",
            direction="increasing",
            normalization="none",
            bootstrap_n=30,
            random_seed=42,
        ),
    )
    assert c_olap["converged"] is True
    est_ec50 = c_olap["fit_parameters"]["relative_potency_display"]
    assert abs(math.log10(est_ec50) - math.log10(0.50)) < 0.20

    # 3. Paclitaxel_Sim cell_count IC50 (true = 0.015 uM = 15 nM; mixed nM/uM doses pooled consistently)
    c_pac = fit_dose_response_curve(
        profs,
        CurveRequest(
            endpoint="cell_count",
            compound="Paclitaxel_Sim",
            cell_model="MCF7_Sim",
            concentration_unit="nM",
            direction="decreasing",
            normalization="percent_of_control",
            bootstrap_n=30,
            random_seed=42,
        ),
    )
    assert abs(math.log10(c_pac["fit_parameters"]["relative_potency_display"]) - math.log10(15.0)) < 0.20

    # 4. WeakCtrl_Sim flagged (beyond max tested dose / flat) while preserving observed summaries
    c_weak = fit_dose_response_curve(
        profs,
        CurveRequest(
            endpoint="cell_count",
            compound="WeakCtrl_Sim",
            cell_model="MCF7_Sim",
            concentration_unit="uM",
            direction="decreasing",
            normalization="percent_of_control",
            bootstrap_n=30,
            random_seed=42,
        ),
    )
    assert len(c_weak["flags"]) >= 1
    assert c_weak["potency_status"] != "estimable"
    assert c_weak["observed_summary"]["max_observed_response"] is not None

    # 5. Cross-compound AUC uses common tested log10(M) range
    cmp_rows = compare_compounds_auc([c_palbo, c_pac], profs)
    assert len(cmp_rows) == 2
    assert all(r["common_range_used"] is True for r in cmp_rows)


def test_ci_suppressed_with_insufficient_replicates_and_gi50_disabled_without_t0(tmp_path: Path):
    # Only 1 plate / 1 biological replicate -> CI must NOT be reported as precise!
    _ws, _meta, profs = _prepare_profiles(tmp_path, n_plates=1)
    # Remove time_zero wells to verify GI50/GR50 is disabled when T0 is unavailable
    profs_no_t0 = [p for p in profs if p.get("control_type") != "time_zero"]

    c = fit_dose_response_curve(
        profs_no_t0,
        CurveRequest(
            endpoint="cell_count",
            compound="Palbociclib_Sim",
            cell_model="MCF7_Sim",
            direction="decreasing",
            normalization="percent_of_control",
            bootstrap_n=40,
        ),
    )
    assert c["bootstrap"]["ci_estimable"] is False
    assert c["bootstrap"]["potency_display_ci95"] is None
    assert c["growth_metrics"]["enabled"] is False
    assert c["growth_metrics"]["gi50_molar"] is None
    assert c["growth_metrics"]["gr50_molar"] is None

    # Fewer than 4 distinct doses -> insufficient_dose_coverage flag
    sparse_profs = [
        p
        for p in profs_no_t0
        if p.get("control_type") != "treatment" or (p.get("concentration_molar") or 0) >= 1e-6
    ]
    c_sparse = fit_dose_response_curve(
        sparse_profs,
        CurveRequest(
            endpoint="cell_count",
            compound="Palbociclib_Sim",
            cell_model="MCF7_Sim",
            direction="decreasing",
            normalization="percent_of_control",
            bootstrap_n=0,
        ),
    )
    assert any("insufficient_dose_coverage" in f for f in c_sparse["flags"])
