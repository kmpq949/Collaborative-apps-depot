"""Tests for streaming CSV ingestion, explicit plate assignment, Harmony TSV fixture, caching, cancellation & tracing."""

from __future__ import annotations

import csv
from pathlib import Path

import pytest

from hci_profiler.core.csv_preview import preview_csv_page
from hci_profiler.core.ingest import (
    IngestCancelledError,
    IngestValidationError,
    ingest_measurement_csvs,
)
from hci_profiler.core.models import CsvSettings, MeasurementFileEntry
from hci_profiler.core.presets import (
    detect_best_preset,
    load_mapping_preset,
    save_mapping_preset,
    suggest_mapping_for_headers,
)
from hci_profiler.core.workspace import ProjectWorkspace


def test_explicit_plate_assignment_required_and_harmony_tsv(tmp_path: Path):
    # Harmony-style TSV without PlateName column (uses Row + Column)
    tsv_path = tmp_path / "harmony_no_plate.tsv"
    with tsv_path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh, delimiter="\t")
        w.writerow(["Row", "Column", "Field", "Object No", "Nucleus Area [µm²]", "Nucleus EdU Mean Intensity [RFU]"])
        for i in range(1, 21):
            w.writerow([1, 1 if i <= 10 else 2, (i % 2) + 1, i, 120.0 + i, 300.0 + i * 10])

    settings = CsvSettings(delimiter="\t", encoding="utf-8", header_row=0)
    page = preview_csv_page(tsv_path, settings, page=0, page_size=10, column_search="Nucleus")
    assert len(page.visible_columns) == 2
    assert detect_best_preset(page.headers) == "Operetta Harmony (Provisional)"

    mapping = suggest_mapping_for_headers(
        page.headers,
        preset_name="Operetta Harmony (Provisional)",
        numeric_columns=page.numeric_columns,
    )
    assert mapping.provisional is True
    assert mapping.plate_id is None
    assert mapping.row == "Row" and mapping.column == "Column"

    ws = ProjectWorkspace(tmp_path / "ws")
    ws.config.measurement_files = [MeasurementFileEntry(file_id="h1", path=str(tsv_path), csv_settings=settings)]
    ws.config.column_mapping = mapping

    # Must fail until explicit plate_id is assigned
    with pytest.raises(IngestValidationError, match="explicit plate ID"):
        ingest_measurement_csvs(ws)

    # Assign explicit plate ID -> succeeds and builds canonical wells A01 & A02
    ws.config.measurement_files[0].assigned_plate_id = "HARMONY_PLATE_01"
    res = ingest_measurement_csvs(ws)
    assert res.total_rows == 20
    assert res.plates == ["HARMONY_PLATE_01"]
    assert res.from_cache is False

    # Reopening workspace reuses cache without reparsing
    ws2 = ProjectWorkspace(tmp_path / "ws")
    res2 = ingest_measurement_csvs(ws2, force=False)
    assert res2.from_cache is True
    assert res2.total_rows == 20

    # Source-row traceability back to exact row number and object ID
    cols, rows = ws2.trace_objects_by_row_keys([("h1", 5), ("h1", 15)])
    assert len(rows) == 2
    idx_well = cols.index("__well")
    idx_rnum = cols.index("__source_row_number")
    by_rnum = {r[idx_rnum]: r[idx_well] for r in rows}
    assert by_rnum == {5: "A01", 15: "A02"}

    # Preset save/load roundtrip
    preset_file = save_mapping_preset(tmp_path / "my_preset.json", "Harmony Custom", mapping, settings)
    name, loaded_map, loaded_set = load_mapping_preset(preset_file)
    assert name == "Harmony Custom"
    assert loaded_map.row == "Row"
    assert loaded_set.delimiter == "\t"


def test_cancellation_preserves_prior_cache_and_source_readonly(tmp_path: Path):
    csv_path = tmp_path / "cells.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["Plate Name", "Well Name", "FOV", "Object ID", "FeatureA [AU]"])
        for i in range(1, 501):
            w.writerow(["P1", "A01", "1", i, float(i)])

    orig_bytes = csv_path.read_bytes()
    ws = ProjectWorkspace(tmp_path / "ws")
    ws.config.measurement_files = [MeasurementFileEntry(file_id="f1", path=str(csv_path))]
    ws.config.column_mapping = suggest_mapping_for_headers(
        ["Plate Name", "Well Name", "FOV", "Object ID", "FeatureA [AU]"],
        preset_name="ImageXpress IN Carta (Provisional)",
        numeric_columns={"FeatureA [AU]"},
    )
    first = ingest_measurement_csvs(ws)
    assert first.total_rows == 500

    # Cancel during forced re-ingest -> staging cleaned up, published cache untouched!
    with pytest.raises(IngestCancelledError):
        ingest_measurement_csvs(ws, force=True, cancel_check=lambda: True)

    assert len(list(ws.staging_dir.iterdir())) == 0
    ws_reopened = ProjectWorkspace(tmp_path / "ws")
    assert ws_reopened.is_raw_cache_valid() is True
    _cols, _rows, total = ws_reopened.query_objects_page(plate_id="P1", well="A01")
    assert total == 500
    assert csv_path.read_bytes() == orig_bytes
