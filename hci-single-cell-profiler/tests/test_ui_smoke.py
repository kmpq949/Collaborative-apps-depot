"""Offscreen PySide6 desktop GUI smoke test covering all 7 ordered screens and interactive workflow."""

from __future__ import annotations

import os
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtWidgets import QApplication

from hci_profiler.core.example_data import generate_synthetic_384_project
from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.normalization import run_normalization
from hci_profiler.core.profiles import build_well_profiles
from hci_profiler.core.qc import run_qc_report
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.main_window import WORKFLOW_STEPS, MainWindow


def _get_qapp() -> QApplication:
    app = QApplication.instance()
    if app is None:
        app = QApplication([])
    return app  # type: ignore[return-value]


def test_pyside6_seven_screen_workflow_smoke(tmp_path: Path):
    _get_qapp()
    info = generate_synthetic_384_project(tmp_path, seed=42, n_plates=2, base_cells_per_well=40)
    ws = ProjectWorkspace(info["workspace_dir"])
    ingest_measurement_csvs(ws)

    win = MainWindow(workspace_dir=info["workspace_dir"])
    assert [win.nav_list.item(i).text() for i in range(win.nav_list.count())] == WORKFLOW_STEPS
    assert win.stack.count() == 7

    # Screen 1: Import screen bound with files and preview
    assert win.import_screen.meas_table.rowCount() == 2
    assert win.import_screen.pm_list.count() == 1

    # Screen 2: Plate Map — parse, validate join, and click well A01
    win.nav_list.setCurrentRow(1)
    rep = win.plate_map_screen.parse_and_validate()
    assert rep is not None and rep.valid is True
    win.plate_map_screen._on_well_selected("PLATE_RUN1", "A01")
    assert win.plate_map_screen.obj_table.rowCount() > 0

    # Run QC + Norm + Profiles synchronously for deterministic fast UI test
    run_qc_report(ws)
    run_normalization(ws)
    build_well_profiles(ws)

    # Screen 3: QC
    win.nav_list.setCurrentRow(2)
    assert win.qc_screen.plate_qc_table.rowCount() == 2

    # Screen 4: Single-Cell Explorer
    win.nav_list.setCurrentRow(3)
    win.explorer_screen._auto_detect_gates()
    assert win.explorer_screen.gates_table.rowCount() >= 3

    # Screen 5: Well Profiles
    win.nav_list.setCurrentRow(4)
    assert win.profiles_screen.wells_table.rowCount() > 100

    # Screen 6: Dose Response — fit a curve in the UI
    win.nav_list.setCurrentRow(5)
    win.dose_response_screen.boot_spin.setValue(0)
    curve = win.dose_response_screen.fit_selected_curve()
    assert curve is not None
    assert win.dose_response_screen.metrics_table.rowCount() == 1

    # Screen 7: Export
    win.nav_list.setCurrentRow(6)
    manifest = win.export_screen.run_export()
    assert manifest is not None
    assert win.export_screen.lineage_table.rowCount() >= 8

    win.close()
