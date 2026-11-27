"""Tests for well normalization, mixed dose unit conversion, long/grid plate maps, and join blocking."""

from __future__ import annotations

import csv
from pathlib import Path

import pytest

from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.models import CsvSettings, MeasurementFileEntry, PlateMapMapping
from hci_profiler.core.plate_map import (
    export_corrected_plate_map_csv,
    parse_plate_map_files,
    save_plate_map_working_copy,
    validate_plate_map_join,
)
from hci_profiler.core.presets import suggest_mapping_for_headers
from hci_profiler.core.units import (
    from_molar,
    molar_to_p_metric,
    normalize_well,
    to_molar,
    well_from_row_col,
)
from hci_profiler.core.workspace import ProjectWorkspace


def test_well_normalization_and_units():
    assert normalize_well("A1") == "A01"
    assert normalize_well("a01") == "A01"
    assert normalize_well("P-24") == "P24"
    assert normalize_well("R02C03") == "B03"
    assert well_from_row_col("1", "12") == "A12"
    assert well_from_row_col("H", "1") == "H01"
    assert normalize_well("Z99") is None

    m1, err1 = to_molar(100.0, "nM")
    m2, err2 = to_molar(0.1, "uM")
    m3, err3 = to_molar(0.1, "µM")
    assert err1 is None and err2 is None and err3 is None
    assert pytest.approx(m1, rel=1e-9) == 1e-7
    assert pytest.approx(m2, rel=1e-9) == m1
    assert pytest.approx(m3, rel=1e-9) == m1
    assert pytest.approx(from_molar(m1, "uM"), rel=1e-9) == 0.1
    assert pytest.approx(molar_to_p_metric(m1), rel=1e-9) == 7.0

    # Zero concentration succeeds even without unit
    mz, errz = to_molar(0.0, None)
    assert mz == 0.0 and errz is None


def test_duplicate_map_keys_block_analysis_and_vehicle_preserved(tmp_path: Path):
    # Two plates with repeated well names (A01, A02)
    meas_csv = tmp_path / "meas.csv"
    with meas_csv.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["Plate Name", "Well Name", "FOV", "Object ID", "Intensity [RFU]"])
        w.writerow(["P1", "A1", "1", "1", "100"])
        w.writerow(["P1", "A02", "1", "2", "200"])
        w.writerow(["P2", "A1", "1", "1", "110"])
        w.writerow(["P2", "A02", "1", "2", "210"])

    ws = ProjectWorkspace(tmp_path / "ws")
    ws.config.measurement_files = [MeasurementFileEntry(file_id="f1", path=str(meas_csv))]
    ws.config.column_mapping = suggest_mapping_for_headers(
        ["Plate Name", "Well Name", "FOV", "Object ID", "Intensity [RFU]"],
        preset_name="ImageXpress IN Carta (Provisional)",
        numeric_columns={"Intensity [RFU]"},
    )
    ingest_measurement_csvs(ws)

    # Plate map WITH duplicate key (P1, A01) — must BLOCK!
    dup_map = tmp_path / "dup_map.csv"
    with dup_map.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["plate_id", "well", "compound", "concentration", "unit", "control_type"])
        w.writerow(["P1", "A1", "DMSO", "", "uM", "vehicle"])
        w.writerow(["P1", "A01", "DMSO", "", "uM", "vehicle"])  # Duplicate after normalization!
        w.writerow(["P1", "A2", "DrugX", "100", "nM", "treatment"])
        w.writerow(["P2", "A01", "DMSO", "", "uM", "vehicle"])
        w.writerow(["P2", "A02", "DrugX", "0.1", "uM", "treatment"])

    mapping = PlateMapMapping(
        plate_id="plate_id",
        well="well",
        compound="compound",
        concentration="concentration",
        unit="unit",
        control_type="control_type",
    )
    recs, inv_w, inv_c = parse_plate_map_files([dup_map], CsvSettings(), mapping)
    rep_dup = validate_plate_map_join(ws, recs, inv_w, inv_c)
    assert rep_dup.valid is False
    assert len(rep_dup.duplicate_map_keys) == 1
    assert "multiply" in (rep_dup.blocked_reason or "").lower()

    # Deduplicate in working copy -> valid, vehicle wells preserved with blank dose, mixed nM/uM equal in molar!
    deduped = [recs[0], recs[2], recs[3], recs[4]]
    rep_ok = validate_plate_map_join(ws, deduped, inv_w, inv_c)
    assert rep_ok.valid is True
    assert rep_ok.vehicle_wells_preserved == 2
    assert rep_ok.matched_object_count == 4

    # Verify mixed units (100 nM vs 0.1 uM) converted identically to 1e-7 M
    drug_rows = [r for r in deduped if r["compound"] == "DrugX"]
    assert pytest.approx(drug_rows[0]["concentration_molar"], rel=1e-9) == 1e-7
    assert pytest.approx(drug_rows[1]["concentration_molar"], rel=1e-9) == 1e-7

    # Export corrected CSV & reload
    corrected_csv = tmp_path / "corrected.csv"
    export_corrected_plate_map_csv(deduped, corrected_csv)
    assert corrected_csv.exists()
    save_plate_map_working_copy(ws, deduped)
    assert ws.plate_map_parquet.exists()


def test_grid_plate_map_and_invalid_concentration_detection(tmp_path: Path):
    grid_csv = tmp_path / "grid_compound.csv"
    with grid_csv.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["Row", "1", "2", "3"])
        w.writerow(["A", "DMSO", "DrugA @ 10 uM", "DrugA @ 500 nM"])
        w.writerow(["B", "DMSO", "DrugA @ -5 uM", "DrugA @ bad_dose"])

    mapping = PlateMapMapping(format_type="grid", grid_plate_id="GRID_P1", grid_field_name="compound", grid_unit="uM")
    recs, inv_w, inv_c = parse_plate_map_files([grid_csv], CsvSettings(), mapping)
    assert len(recs) == 6
    assert len(inv_c) == 2  # negative and non-numeric dose flagged!
    a01 = next(r for r in recs if r["well"] == "A01")
    a02 = next(r for r in recs if r["well"] == "A02")
    a03 = next(r for r in recs if r["well"] == "A03")
    assert a01["control_type"] == "vehicle" and a01["concentration_molar"] == 0.0
    assert pytest.approx(a02["concentration_molar"], rel=1e-9) == 1e-5
    assert pytest.approx(a03["concentration_molar"], rel=1e-9) == 5e-7
