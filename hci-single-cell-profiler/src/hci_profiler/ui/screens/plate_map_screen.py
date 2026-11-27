"""Screen 2: Plate Map — long/grid mapping, join validation blocker, interactive plate grid, editor & object viewer."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Optional

from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QComboBox,
    QFileDialog,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPushButton,
    QSplitter,
    QTableWidget,
    QTableWidgetItem,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.csv_preview import preview_csv_page
from hci_profiler.core.models import JoinReport, PlateMapMapping
from hci_profiler.core.plate_map import (
    export_corrected_plate_map_csv,
    load_plate_map_working_copy,
    parse_plate_map_files,
    save_plate_map_working_copy,
    suggest_plate_map_mapping,
    validate_plate_map_join,
)
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.widgets.plate_grid_widget import PlateGridWidget


class PlateMapScreen(QWidget):
    """Screen 2: Plate map mapping, strict join validation, interactive plate grid, working-copy edits & object paging."""

    join_validated = Signal(dict)

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.workspace: Optional[ProjectWorkspace] = None
        self.records: list[dict[str, Any]] = []
        self.last_join_report: Optional[JoinReport] = None
        self._selected_well: Optional[tuple[str, str]] = None
        self._obj_page = 0
        self._obj_page_size = 50
        self._obj_total = 0

        root = QVBoxLayout(self)

        # Top mapping & validation bar
        map_box = QGroupBox("Plate-Map Format & Column Mapping")
        map_v = QVBoxLayout(map_box)

        row1 = QHBoxLayout()
        row1.addWidget(QLabel("Format:"))
        self.fmt_combo = QComboBox()
        self.fmt_combo.addItems(["long", "grid"])
        row1.addWidget(self.fmt_combo)

        row1.addWidget(QLabel("Default Plate ID:"))
        self.default_plate_edit = QLineEdit()
        self.default_plate_edit.setPlaceholderText("Used if map lacks plate_id")
        row1.addWidget(self.default_plate_edit)

        row1.addWidget(QLabel("Default Unit:"))
        self.default_unit_combo = QComboBox()
        self.default_unit_combo.addItems(["uM", "nM", "mM", "M", "pM"])
        row1.addWidget(self.default_unit_combo)

        self.validate_btn = QPushButton("Parse Plate Map & Validate Join")
        self.validate_btn.setProperty("primary", True)
        self.validate_btn.clicked.connect(self.parse_and_validate)
        row1.addWidget(self.validate_btn)

        self.export_csv_btn = QPushButton("Export Corrected Plate-Map CSV...")
        self.export_csv_btn.clicked.connect(self._export_corrected_csv)
        row1.addWidget(self.export_csv_btn)
        map_v.addLayout(row1)

        row2 = QHBoxLayout()
        self.pm_combos: dict[str, QComboBox] = {}
        for key, lbl in [
            ("plate_id", "Plate"),
            ("well", "Well"),
            ("compound", "Compound"),
            ("concentration", "Conc"),
            ("unit", "Unit"),
            ("control_type", "Control"),
            ("cell_model", "Model"),
            ("time_point", "Time"),
            ("replicate", "Rep"),
            ("batch", "Batch"),
        ]:
            row2.addWidget(QLabel(lbl + ":"))
            cb = QComboBox()
            cb.addItem("<None>", "")
            cb.setMinimumWidth(85)
            self.pm_combos[key] = cb
            row2.addWidget(cb)
        map_v.addLayout(row2)

        self.join_banner = QLabel("Load a plate-map CSV and click 'Parse Plate Map & Validate Join'.")
        self.join_banner.setProperty("banner", "warning")
        self.join_banner.setWordWrap(True)
        map_v.addWidget(self.join_banner)
        root.addWidget(map_box)

        # Main splitter: Plate Grid on left, Well Editor + Join Diagnostics + Paginated Object Viewer on right
        splitter = QSplitter(Qt.Orientation.Horizontal)

        grid_box = QGroupBox("Interactive Plate Grid (96 / 384-Well)")
        grid_lay = QVBoxLayout(grid_box)
        self.plate_grid = PlateGridWidget()
        self.plate_grid.well_clicked.connect(self._on_well_selected)
        grid_lay.addWidget(self.plate_grid)
        splitter.addWidget(grid_box)

        right = QWidget()
        right_lay = QVBoxLayout(right)
        right_lay.setContentsMargins(0, 0, 0, 0)

        # Working-copy well editor
        edit_box = QGroupBox("Selected Well Metadata & Working-Copy Editor")
        edit_v = QVBoxLayout(edit_box)
        self.well_summary_lbl = QLabel("Click any well in the plate grid to inspect metadata and objects.")
        edit_v.addWidget(self.well_summary_lbl)

        form = QFormLayout()
        self.ed_compound = QLineEdit()
        self.ed_conc = QLineEdit()
        self.ed_unit = QComboBox()
        self.ed_unit.addItems(["uM", "nM", "mM", "M", "pM", ""])
        self.ed_ctrl = QComboBox()
        self.ed_ctrl.addItems(["treatment", "vehicle", "positive", "blank", "time_zero"])
        self.ed_model = QLineEdit()
        self.ed_tp = QLineEdit()
        self.ed_rep = QLineEdit()
        self.ed_batch = QLineEdit()
        form.addRow("Compound:", self.ed_compound)
        form.addRow("Concentration:", self.ed_conc)
        form.addRow("Unit:", self.ed_unit)
        form.addRow("Control Type:", self.ed_ctrl)
        form.addRow("Cell Model:", self.ed_model)
        form.addRow("Time Point:", self.ed_tp)
        form.addRow("Replicate:", self.ed_rep)
        form.addRow("Batch:", self.ed_batch)
        edit_v.addLayout(form)

        apply_btn = QPushButton("Save Well Edit to Working Copy & Re-validate")
        apply_btn.clicked.connect(self._apply_well_edit)
        edit_v.addWidget(apply_btn)
        right_lay.addWidget(edit_box)

        # Paginated objects in clicked well (queried directly from Parquet via DuckDB)
        obj_box = QGroupBox("Underlying Objects in Selected Well (Disk-Backed Pagination)")
        obj_v = QVBoxLayout(obj_box)
        pager = QHBoxLayout()
        self.obj_prev = QPushButton("Prev")
        self.obj_prev.clicked.connect(self._prev_obj_page)
        self.obj_page_lbl = QLabel("No well selected")
        self.obj_next = QPushButton("Next")
        self.obj_next.clicked.connect(self._next_obj_page)
        pager.addWidget(self.obj_prev)
        pager.addWidget(self.obj_page_lbl, stretch=1)
        pager.addWidget(self.obj_next)
        obj_v.addLayout(pager)

        self.obj_table = QTableWidget()
        self.obj_table.setAlternatingRowColors(True)
        self.obj_table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        obj_v.addWidget(self.obj_table)
        right_lay.addWidget(obj_box, stretch=1)

        # Join diagnostics details
        diag_box = QGroupBox("Join Validation Report Details")
        diag_lay = QVBoxLayout(diag_box)
        self.diag_text = QTextEdit()
        self.diag_text.setReadOnly(True)
        self.diag_text.setMaximumHeight(110)
        diag_lay.addWidget(self.diag_text)
        right_lay.addWidget(diag_box)

        splitter.addWidget(right)
        splitter.setSizes([640, 560])
        root.addWidget(splitter, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        self._load_plate_map_headers()
        existing = load_plate_map_working_copy(workspace)
        if existing:
            self.records = existing
            qc_wells = workspace.load_analysis_state().get("qc_report", {}).get("counts_by_well", [])
            self.plate_grid.set_data(self.records, qc_wells)
            rep = validate_plate_map_join(workspace, self.records, extra_join_keys=workspace.config.plate_map_mapping.extra_join_keys)
            self._display_join_report(rep)

    def _load_plate_map_headers(self) -> None:
        if self.workspace is None or not self.workspace.config.plate_map_files:
            return
        first = self.workspace.config.plate_map_files[0]
        if not Path(first).exists():
            return
        page = preview_csv_page(first, self.workspace.config.plate_map_csv_settings, page=0, page_size=5)
        suggested = suggest_plate_map_mapping(page.headers, page.rows)
        cfg_map = self.workspace.config.plate_map_mapping

        self.fmt_combo.setCurrentText(cfg_map.format_type or suggested.format_type)
        self.default_plate_edit.setText(cfg_map.default_plate_id or "")
        self.default_unit_combo.setCurrentText(cfg_map.default_unit or "uM")

        for key, cb in self.pm_combos.items():
            cb.blockSignals(True)
            cb.clear()
            cb.addItem("<None>", "")
            for h in page.headers:
                cb.addItem(h, h)
            val = getattr(cfg_map, key, None) or getattr(suggested, key, None) or ""
            idx = cb.findData(val)
            if idx >= 0:
                cb.setCurrentIndex(idx)
            cb.blockSignals(False)

    def collect_mapping(self) -> PlateMapMapping:
        return PlateMapMapping(
            format_type=self.fmt_combo.currentText(),
            plate_id=self.pm_combos["plate_id"].currentData() or None,
            default_plate_id=self.default_plate_edit.text().strip() or None,
            well=self.pm_combos["well"].currentData() or None,
            compound=self.pm_combos["compound"].currentData() or None,
            concentration=self.pm_combos["concentration"].currentData() or None,
            unit=self.pm_combos["unit"].currentData() or None,
            default_unit=self.default_unit_combo.currentText(),
            control_type=self.pm_combos["control_type"].currentData() or None,
            cell_model=self.pm_combos["cell_model"].currentData() or None,
            time_point=self.pm_combos["time_point"].currentData() or None,
            replicate=self.pm_combos["replicate"].currentData() or None,
            batch=self.pm_combos["batch"].currentData() or None,
            grid_plate_id=self.default_plate_edit.text().strip() or None,
            grid_unit=self.default_unit_combo.currentText(),
        )

    def parse_and_validate(self) -> Optional[JoinReport]:
        if self.workspace is None:
            return None
        if not self.workspace.config.plate_map_files:
            QMessageBox.warning(self, "No Plate Map", "Select a plate-map CSV on the Import screen first.")
            return None
        mapping = self.collect_mapping()
        self.workspace.config.plate_map_mapping = mapping
        self.workspace.save_config()

        records, inv_w, inv_c = parse_plate_map_files(
            self.workspace.config.plate_map_files,
            self.workspace.config.plate_map_csv_settings,
            mapping,
        )
        self.records = records
        rep = validate_plate_map_join(
            self.workspace,
            self.records,
            invalid_wells=inv_w,
            invalid_concentrations=inv_c,
            extra_join_keys=mapping.extra_join_keys,
        )
        if self.records:
            save_plate_map_working_copy(self.workspace, self.records)
        self.workspace.update_analysis_state("join_report", rep.to_dict())
        self._display_join_report(rep)
        qc_wells = self.workspace.load_analysis_state().get("qc_report", {}).get("counts_by_well", [])
        self.plate_grid.set_data(self.records, qc_wells)
        self.join_validated.emit(rep.to_dict())
        return rep

    def _display_join_report(self, rep: JoinReport) -> None:
        self.last_join_report = rep
        if rep.valid:
            self.join_banner.setProperty("banner", "ok")
            self.join_banner.setText(
                f"JOIN VALID — {rep.matched_plate_wells}/{rep.measurement_plate_wells} measurement wells matched "
                f"({rep.matched_object_count:,} objects) | Vehicle wells preserved: {rep.vehicle_wells_preserved}"
            )
        else:
            self.join_banner.setProperty("banner", "error")
            self.join_banner.setText(f"ANALYSIS BLOCKED — {rep.blocked_reason}")
        self.join_banner.style().unpolish(self.join_banner)
        self.join_banner.style().polish(self.join_banner)

        lines = [
            f"Join keys: {', '.join(rep.join_keys)}",
            f"Plate-map rows: {rep.total_map_rows} (unique keys: {rep.unique_map_keys})",
            f"Duplicate keys: {len(rep.duplicate_map_keys)} | Invalid wells: {len(rep.invalid_wells)} | Invalid concentrations: {len(rep.invalid_concentrations)}",
            f"Matched objects: {rep.matched_object_count:,} | Unmatched objects: {rep.unmatched_object_count:,} | Missing (empty) map wells: {len(rep.missing_measurement_wells)}",
        ]
        if rep.duplicate_map_keys:
            lines.append(f"Sample duplicate keys: {rep.duplicate_map_keys[:5]}")
        if rep.invalid_concentrations:
            lines.append(f"Sample invalid concentrations: {rep.invalid_concentrations[:5]}")
        for w in rep.warnings:
            lines.append(f"Warning: {w}")
        self.diag_text.setPlainText("\n".join(lines))

    def _on_well_selected(self, plate_id: str, well: str) -> None:
        self._selected_well = (plate_id, well)
        self._obj_page = 0
        rec = next((r for r in self.records if r.get("plate_id") == plate_id and r.get("well") == well), None)
        if rec:
            self.ed_compound.setText(str(rec.get("compound") or ""))
            self.ed_conc.setText("" if rec.get("concentration") is None else str(rec.get("concentration")))
            self.ed_unit.setCurrentText(str(rec.get("unit") or ""))
            self.ed_ctrl.setCurrentText(str(rec.get("control_type") or "treatment"))
            self.ed_model.setText(str(rec.get("cell_model") or ""))
            self.ed_tp.setText(str(rec.get("time_point") or ""))
            self.ed_rep.setText(str(rec.get("replicate") or ""))
            self.ed_batch.setText(str(rec.get("batch") or ""))
        self._load_well_objects()

    def _load_well_objects(self) -> None:
        if self.workspace is None or self._selected_well is None:
            return
        pid, well = self._selected_well
        cols, rows, total = self.workspace.query_objects_page(
            plate_id=pid,
            well=well,
            page=self._obj_page,
            page_size=self._obj_page_size,
        )
        self._obj_total = total
        self.well_summary_lbl.setText(f"Selected: {pid} — {well} | Total objects in well: {total:,}")
        show_cols = cols[:18]
        self.obj_table.clear()
        self.obj_table.setColumnCount(len(show_cols))
        self.obj_table.setRowCount(len(rows))
        self.obj_table.setHorizontalHeaderLabels(show_cols)
        for ri, row in enumerate(rows):
            for ci in range(len(show_cols)):
                v = row[ci]
                self.obj_table.setItem(ri, ci, QTableWidgetItem("" if v is None else str(v)))
        max_p = max(1, (total + self._obj_page_size - 1) // self._obj_page_size)
        self.obj_page_lbl.setText(f"Page {self._obj_page + 1} / {max_p} ({total:,} objects)")
        self.obj_prev.setEnabled(self._obj_page > 0)
        self.obj_next.setEnabled((self._obj_page + 1) * self._obj_page_size < total)

    def _prev_obj_page(self) -> None:
        if self._obj_page > 0:
            self._obj_page -= 1
            self._load_well_objects()

    def _next_obj_page(self) -> None:
        if (self._obj_page + 1) * self._obj_page_size < self._obj_total:
            self._obj_page += 1
            self._load_well_objects()

    def _apply_well_edit(self) -> None:
        if self.workspace is None or self._selected_well is None:
            return
        pid, well = self._selected_well
        rec = next((r for r in self.records if r.get("plate_id") == pid and r.get("well") == well), None)
        if rec is None:
            rec = {"plate_id": pid, "well": well, "__source_map_file": "manual_edit", "__source_map_row": 0}
            self.records.append(rec)
        rec["compound"] = self.ed_compound.text().strip()
        rec["concentration"] = self.ed_conc.text().strip() or None
        rec["unit"] = self.ed_unit.currentText().strip()
        rec["control_type"] = self.ed_ctrl.currentText().strip()
        rec["cell_model"] = self.ed_model.text().strip()
        rec["time_point"] = self.ed_tp.text().strip()
        rec["replicate"] = self.ed_rep.text().strip()
        rec["batch"] = self.ed_batch.text().strip()

        rep = validate_plate_map_join(self.workspace, self.records)
        save_plate_map_working_copy(self.workspace, self.records)
        self.workspace.update_analysis_state("join_report", rep.to_dict())
        self._display_join_report(rep)
        self.plate_grid.set_data(self.records)
        self.join_validated.emit(rep.to_dict())

    def _export_corrected_csv(self) -> None:
        if not self.records:
            QMessageBox.information(self, "No Plate Map", "No plate-map working copy to export.")
            return
        default_dir = str(self.workspace.exports_dir / "corrected_plate_map.csv") if self.workspace else "corrected_plate_map.csv"
        path, _ = QFileDialog.getSaveFileName(self, "Export Corrected Plate-Map CSV", default_dir, "CSV Files (*.csv)")
        if path:
            export_corrected_plate_map_csv(self.records, path)
            QMessageBox.information(self, "Exported", f"Corrected plate-map CSV exported to:\n{path}")
