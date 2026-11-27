"""Screen 1: Import — separate measurement & plate-map browsers, drag-drop, preview, vendor presets & column mapping."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QDragEnterEvent, QDropEvent
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QFileDialog,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QListWidget,
    QMessageBox,
    QPushButton,
    QSplitter,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.csv_preview import detect_csv_settings
from hci_profiler.core.jobs import job_ingest_measurement_csvs
from hci_profiler.core.models import ColumnMapping, CsvSettings, MeasurementFileEntry
from hci_profiler.core.presets import (
    BUILTIN_PRESETS,
    detect_best_preset,
    load_mapping_preset,
    save_mapping_preset,
    suggest_mapping_for_headers,
)
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.widgets.csv_preview_widget import CsvPreviewWidget
from hci_profiler.ui.widgets.job_banner import JobBanner


class DropFileListWidget(QListWidget):
    """QListWidget supporting drag-and-drop of local or network CSV/TSV files."""

    files_dropped = Signal(list)

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.setAcceptDrops(True)

    def dragEnterEvent(self, event: QDragEnterEvent) -> None:
        if event.mimeData().hasUrls():
            event.acceptProposedAction()
        else:
            super().dragEnterEvent(event)

    def dragMoveEvent(self, event) -> None:
        if event.mimeData().hasUrls():
            event.acceptProposedAction()
        else:
            super().dragMoveEvent(event)

    def dropEvent(self, event: QDropEvent) -> None:
        if event.mimeData().hasUrls():
            paths = [u.toLocalFile() for u in event.mimeData().urls() if u.isLocalFile()]
            if paths:
                self.files_dropped.emit(paths)
            event.acceptProposedAction()
        else:
            super().dropEvent(event)


class ImportScreen(QWidget):
    """Screen 1: File browser, SSD workspace config, paginated CSV preview, presets & streaming Parquet ingest."""

    ingest_completed = Signal(dict)
    workspace_changed = Signal(str)

    def __init__(self, job_banner: JobBanner, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.job_banner = job_banner
        self.workspace: Optional[ProjectWorkspace] = None
        self._current_headers: list[str] = []
        self._numeric_columns: set[str] = set()

        root = QVBoxLayout(self)

        # Workspace SSD selector
        ws_box = QGroupBox("Local SSD Workspace (Parsing, Parquet Cache & DuckDB Temp Directory)")
        ws_row = QHBoxLayout(ws_box)
        self.ws_edit = QLineEdit()
        self.ws_edit.setPlaceholderText("Select local SSD folder for project cache and analysis...")
        ws_browse = QPushButton("Choose Workspace Folder...")
        ws_browse.clicked.connect(self._browse_workspace)
        ws_row.addWidget(self.ws_edit, stretch=1)
        ws_row.addWidget(ws_browse)
        root.addWidget(ws_box)

        splitter = QSplitter(Qt.Orientation.Horizontal)

        # Left column: File lists + Mapping
        left = QWidget()
        left_lay = QVBoxLayout(left)
        left_lay.setContentsMargins(0, 0, 0, 0)

        # Measurement CSVs group
        meas_box = QGroupBox("1. Single-Cell Measurement CSVs (Read-Only Source, Supports >1 GB & Drag-and-Drop)")
        meas_lay = QVBoxLayout(meas_box)
        m_btns = QHBoxLayout()
        self.browse_meas_btn = QPushButton("Browse Measurement CSVs...")
        self.browse_meas_btn.setProperty("primary", True)
        self.browse_meas_btn.clicked.connect(self._browse_measurement_csvs)
        self.clear_meas_btn = QPushButton("Clear")
        self.clear_meas_btn.clicked.connect(self._clear_measurement_csvs)
        m_btns.addWidget(self.browse_meas_btn)
        m_btns.addWidget(self.clear_meas_btn)
        m_btns.addStretch(1)
        meas_lay.addLayout(m_btns)

        self.meas_table = QTableWidget(0, 3)
        self.meas_table.setHorizontalHeaderLabels(["File", "Explicit Plate ID (if missing in CSV)", "Size (MB)"])
        self.meas_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.meas_table.cellClicked.connect(self._on_meas_row_clicked)
        self.meas_table.itemChanged.connect(self._on_plate_assign_edited)
        meas_lay.addWidget(self.meas_table)
        left_lay.addWidget(meas_box)

        # Plate-Map CSVs group
        pm_box = QGroupBox("2. Separate Plate-Map CSVs (Drag-and-Drop Supported)")
        pm_lay = QVBoxLayout(pm_box)
        p_btns = QHBoxLayout()
        self.browse_pm_btn = QPushButton("Browse Plate-Map CSVs...")
        self.browse_pm_btn.setProperty("primary", True)
        self.browse_pm_btn.clicked.connect(self._browse_plate_map_csvs)
        self.clear_pm_btn = QPushButton("Clear")
        self.clear_pm_btn.clicked.connect(self._clear_plate_map_csvs)
        p_btns.addWidget(self.browse_pm_btn)
        p_btns.addWidget(self.clear_pm_btn)
        p_btns.addStretch(1)
        pm_lay.addLayout(p_btns)

        self.pm_list = DropFileListWidget()
        self.pm_list.setMaximumHeight(90)
        self.pm_list.files_dropped.connect(self._add_plate_map_files)
        self.pm_list.currentRowChanged.connect(self._on_pm_row_clicked)
        pm_lay.addWidget(self.pm_list)
        left_lay.addWidget(pm_box)

        # Vendor Preset & Column Mapping
        map_box = QGroupBox("3. Vendor Preset & Identifier Column Mapping")
        map_lay = QVBoxLayout(map_box)
        preset_row = QHBoxLayout()
        self.preset_combo = QComboBox()
        self.preset_combo.addItems(list(BUILTIN_PRESETS.keys()))
        self.preset_combo.currentTextChanged.connect(self._apply_preset)
        self.load_preset_btn = QPushButton("Load Preset...")
        self.load_preset_btn.clicked.connect(self._load_preset_dialog)
        self.save_preset_btn = QPushButton("Save Preset...")
        self.save_preset_btn.clicked.connect(self._save_preset_dialog)
        preset_row.addWidget(QLabel("Preset:"))
        preset_row.addWidget(self.preset_combo, stretch=1)
        preset_row.addWidget(self.load_preset_btn)
        preset_row.addWidget(self.save_preset_btn)
        map_lay.addLayout(preset_row)

        self.provisional_lbl = QLabel(
            "Provisional vendor mapping (synthetic fixtures only until tested with real IN Carta / Harmony exports)."
        )
        self.provisional_lbl.setProperty("banner", "warning")
        self.provisional_lbl.setWordWrap(True)
        map_lay.addWidget(self.provisional_lbl)

        form = QFormLayout()
        self.col_combos: dict[str, QComboBox] = {}
        for key, label in [
            ("plate_id", "Plate ID"),
            ("well", "Well Name"),
            ("row", "Row (optional if Well mapped)"),
            ("column", "Column (optional if Well mapped)"),
            ("field_id", "Field / Site / FOV"),
            ("object_id", "Object ID"),
            ("time_point", "Time Point (optional)"),
            ("population", "Population (optional)"),
            ("parent_organoid_id", "Parent Organoid ID (3D optional)"),
        ]:
            cb = QComboBox()
            cb.addItem("<None>", "")
            self.col_combos[key] = cb
            form.addRow(label + ":", cb)

        self.entity_edit = QLineEdit("Detected Object (unconfirmed)")
        self.entity_confirm_chk = QCheckBox("Confirm what each exported row represents (e.g. Nuclei / Single Cells / Organoids)")
        form.addRow("Row Entity Label:", self.entity_edit)
        form.addRow("", self.entity_confirm_chk)
        map_lay.addLayout(form)

        action_row = QHBoxLayout()
        self.import_btn = QPushButton("Stream Import to Parquet Cache")
        self.import_btn.setProperty("primary", True)
        self.import_btn.clicked.connect(lambda: self.run_import(force=False))
        self.force_import_btn = QPushButton("Force Reparse")
        self.force_import_btn.clicked.connect(lambda: self.run_import(force=True))
        action_row.addWidget(self.import_btn)
        action_row.addWidget(self.force_import_btn)
        map_lay.addLayout(action_row)

        left_lay.addWidget(map_box)
        splitter.addWidget(left)

        # Right column: Bounded CSV Preview
        right_box = QGroupBox("Bounded CSV Preview (Paginated, Searchable, No Full-File RAM Load)")
        right_lay = QVBoxLayout(right_box)
        self.preview_widget = CsvPreviewWidget()
        self.preview_widget.preview_loaded.connect(self._on_preview_loaded)
        self.preview_widget.settings_changed.connect(self._on_preview_settings_changed)
        right_lay.addWidget(self.preview_widget)
        splitter.addWidget(right_box)
        splitter.setSizes([520, 680])

        root.addWidget(splitter, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        self.ws_edit.setText(str(workspace.root))
        self._refresh_file_views()
        if workspace.config.measurement_files:
            first = workspace.config.measurement_files[0]
            self.preview_widget.load_file(first.path, settings=first.csv_settings)
            self._populate_mapping_from_config(workspace.config.column_mapping)

    def _browse_workspace(self) -> None:
        folder = QFileDialog.getExistingDirectory(self, "Select Local SSD Workspace Directory", self.ws_edit.text() or str(Path.home()))
        if folder:
            self.ws_edit.setText(folder)
            self.workspace_changed.emit(folder)

    def _browse_measurement_csvs(self) -> None:
        paths, _ = QFileDialog.getOpenFileNames(
            self,
            "Select Single-Cell Measurement CSV Files",
            "",
            "Delimited Files (*.csv *.tsv *.txt);;All Files (*)",
        )
        if paths:
            self._add_measurement_files(paths)

    def _add_measurement_files(self, paths: list[str]) -> None:
        if self.workspace is None:
            return
        existing = {e.path for e in self.workspace.config.measurement_files}
        for p in paths:
            if p in existing:
                continue
            settings = detect_csv_settings(p)
            idx = len(self.workspace.config.measurement_files) + 1
            size = Path(p).stat().st_size if Path(p).exists() else 0
            self.workspace.config.measurement_files.append(
                MeasurementFileEntry(
                    file_id=f"file_{idx}",
                    path=p,
                    csv_settings=settings,
                    file_size_bytes=size,
                )
            )
        self.workspace.save_config()
        self._refresh_file_views()
        if self.workspace.config.measurement_files:
            first = self.workspace.config.measurement_files[0]
            page = self.preview_widget.load_file(first.path, settings=first.csv_settings)
            if page and page.headers:
                best = detect_best_preset(page.headers)
                self.preset_combo.setCurrentText(best)
                self._apply_preset(best)

    def _clear_measurement_csvs(self) -> None:
        if self.workspace is None:
            return
        self.workspace.config.measurement_files.clear()
        self.workspace.save_config()
        self._refresh_file_views()

    def _browse_plate_map_csvs(self) -> None:
        paths, _ = QFileDialog.getOpenFileNames(
            self,
            "Select Plate-Map CSV Files",
            "",
            "Delimited Files (*.csv *.tsv *.txt);;All Files (*)",
        )
        if paths:
            self._add_plate_map_files(paths)

    def _add_plate_map_files(self, paths: list[str]) -> None:
        if self.workspace is None:
            return
        for p in paths:
            if p not in self.workspace.config.plate_map_files:
                self.workspace.config.plate_map_files.append(p)
        if self.workspace.config.plate_map_files:
            self.workspace.config.plate_map_csv_settings = detect_csv_settings(self.workspace.config.plate_map_files[0])
        self.workspace.save_config()
        self._refresh_file_views()

    def _clear_plate_map_csvs(self) -> None:
        if self.workspace is None:
            return
        self.workspace.config.plate_map_files.clear()
        self.workspace.save_config()
        self._refresh_file_views()

    def _refresh_file_views(self) -> None:
        if self.workspace is None:
            return
        self.meas_table.blockSignals(True)
        self.meas_table.setRowCount(len(self.workspace.config.measurement_files))
        for r, entry in enumerate(self.workspace.config.measurement_files):
            p = Path(entry.path)
            sz_mb = (p.stat().st_size / (1024 * 1024)) if p.exists() else 0.0
            it0 = QTableWidgetItem(p.name)
            it0.setToolTip(entry.path)
            it0.setFlags(it0.flags() & ~Qt.ItemFlag.ItemIsEditable)
            it1 = QTableWidgetItem(entry.assigned_plate_id or "")
            it2 = QTableWidgetItem(f"{sz_mb:.2f}")
            it2.setFlags(it2.flags() & ~Qt.ItemFlag.ItemIsEditable)
            self.meas_table.setItem(r, 0, it0)
            self.meas_table.setItem(r, 1, it1)
            self.meas_table.setItem(r, 2, it2)
        self.meas_table.blockSignals(False)

        self.pm_list.clear()
        for pm in self.workspace.config.plate_map_files:
            self.pm_list.addItem(pm)

    def _on_meas_row_clicked(self, row: int, _col: int) -> None:
        if self.workspace is None or row >= len(self.workspace.config.measurement_files):
            return
        entry = self.workspace.config.measurement_files[row]
        self.preview_widget.load_file(entry.path, settings=entry.csv_settings)

    def _on_pm_row_clicked(self, row: int) -> None:
        if self.workspace is None or row < 0 or row >= len(self.workspace.config.plate_map_files):
            return
        self.preview_widget.load_file(
            self.workspace.config.plate_map_files[row],
            settings=self.workspace.config.plate_map_csv_settings,
        )

    def _on_plate_assign_edited(self, item: QTableWidgetItem) -> None:
        if self.workspace is None or item.column() != 1:
            return
        r = item.row()
        if 0 <= r < len(self.workspace.config.measurement_files):
            val = item.text().strip()
            self.workspace.config.measurement_files[r].assigned_plate_id = val or None
            self.workspace.save_config()

    def _on_preview_settings_changed(self, settings: CsvSettings) -> None:
        if self.workspace is None:
            return
        cur_row = self.meas_table.currentRow()
        if 0 <= cur_row < len(self.workspace.config.measurement_files):
            self.workspace.config.measurement_files[cur_row].csv_settings = settings
            self.workspace.save_config()

    def _on_preview_loaded(self, page) -> None:
        if not page.headers:
            return
        # Update combos only when previewing a measurement file
        if self.workspace and any(e.path == page.path for e in self.workspace.config.measurement_files):
            self._current_headers = list(page.headers)
            self._numeric_columns = set(page.numeric_columns)
            for key, cb in self.col_combos.items():
                cur = cb.currentData()
                cb.blockSignals(True)
                cb.clear()
                cb.addItem("<None>", "")
                for h in self._current_headers:
                    cb.addItem(h, h)
                idx = cb.findData(cur)
                if idx >= 0:
                    cb.setCurrentIndex(idx)
                cb.blockSignals(False)

    def _apply_preset(self, preset_name: str) -> None:
        if not self._current_headers:
            return
        mapping = suggest_mapping_for_headers(
            self._current_headers,
            preset_name=preset_name,
            numeric_columns=self._numeric_columns or None,
        )
        self._populate_mapping_from_config(mapping)

    def _populate_mapping_from_config(self, mapping: ColumnMapping) -> None:
        for key, cb in self.col_combos.items():
            val = getattr(mapping, key, None) or ""
            idx = cb.findData(val)
            if idx >= 0:
                cb.setCurrentIndex(idx)
            elif val:
                cb.addItem(val, val)
                cb.setCurrentIndex(cb.count() - 1)
        self.entity_edit.setText(mapping.object_entity_label)
        self.entity_confirm_chk.setChecked(mapping.object_entity_confirmed)

    def collect_column_mapping(self) -> ColumnMapping:
        preset_name = self.preset_combo.currentText()
        mapping = ColumnMapping(
            preset_name=preset_name,
            provisional=True,
            object_entity_label=self.entity_edit.text().strip() or "Detected Object (unconfirmed)",
            object_entity_confirmed=self.entity_confirm_chk.isChecked(),
            plate_id=self.col_combos["plate_id"].currentData() or None,
            well=self.col_combos["well"].currentData() or None,
            row=self.col_combos["row"].currentData() or None,
            column=self.col_combos["column"].currentData() or None,
            field_id=self.col_combos["field_id"].currentData() or None,
            object_id=self.col_combos["object_id"].currentData() or None,
            time_point=self.col_combos["time_point"].currentData() or None,
            population=self.col_combos["population"].currentData() or None,
            parent_organoid_id=self.col_combos["parent_organoid_id"].currentData() or None,
        )
        reserved = {
            c
            for c in [
                mapping.plate_id,
                mapping.well,
                mapping.row,
                mapping.column,
                mapping.field_id,
                mapping.object_id,
                mapping.time_point,
                mapping.population,
                mapping.parent_organoid_id,
            ]
            if c
        }
        if self._current_headers:
            if self._numeric_columns:
                mapping.feature_columns = [h for h in self._current_headers if h not in reserved and h in self._numeric_columns]
                mapping.metadata_columns = [h for h in self._current_headers if h not in reserved and h not in self._numeric_columns]
            else:
                mapping.feature_columns = [h for h in self._current_headers if h not in reserved]
        elif self.workspace:
            mapping.feature_columns = list(self.workspace.config.column_mapping.feature_columns)
            mapping.metadata_columns = list(self.workspace.config.column_mapping.metadata_columns)
        return mapping

    def _save_preset_dialog(self) -> None:
        if self.workspace is None:
            return
        path, _ = QFileDialog.getSaveFileName(
            self,
            "Save Column Mapping Preset",
            str(self.workspace.presets_dir / "custom_preset.json"),
            "JSON Files (*.json)",
        )
        if path:
            save_mapping_preset(path, Path(path).stem, self.collect_column_mapping(), self.preview_widget.current_settings())
            QMessageBox.information(self, "Preset Saved", f"Saved reusable mapping preset to:\n{path}")

    def _load_preset_dialog(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Load Column Mapping Preset", "", "JSON Files (*.json)")
        if path:
            _name, mapping, settings = load_mapping_preset(path)
            self.preview_widget.set_settings(settings)
            self._populate_mapping_from_config(mapping)

    def run_import(self, force: bool = False) -> None:
        if self.workspace is None:
            return
        if not self.workspace.config.measurement_files:
            QMessageBox.warning(self, "No Files", "Please select at least one measurement CSV file first.")
            return
        self.workspace.config.column_mapping = self.collect_column_mapping()
        self.workspace.save_config()

        self.job_banner.start_job(
            target=job_ingest_measurement_csvs,
            args=(str(self.workspace.root), force),
            initial_message="Streaming measurement CSV(s) into disk-backed Parquet cache...",
            on_done=self._on_import_done,
            on_error=lambda err: QMessageBox.critical(self, "Import Error", err),
        )

    def _on_import_done(self, result: dict) -> None:
        self.ingest_completed.emit(result)
