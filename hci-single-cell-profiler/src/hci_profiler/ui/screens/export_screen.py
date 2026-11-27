"""Screen 7: Export — Parquet/optional CSV single-cell export, Excel summary workbook, publication plots & run manifest."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from PySide6.QtWidgets import (
    QCheckBox,
    QFileDialog,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPushButton,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.export import export_project_results
from hci_profiler.core.workspace import ProjectWorkspace


class ExportScreen(QWidget):
    """Screen 7: Export reproducible outputs, Excel summary workbook (without full cell tables), plots & lineage manifest."""

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.workspace: Optional[ProjectWorkspace] = None

        root = QVBoxLayout(self)

        box = QGroupBox("Export Reproducible Analysis Bundle (100% Local)")
        bv = QVBoxLayout(box)

        r1 = QHBoxLayout()
        r1.addWidget(QLabel("Export Directory:"))
        self.out_edit = QLineEdit()
        browse_btn = QPushButton("Browse...")
        browse_btn.clicked.connect(self._browse_out)
        r1.addWidget(self.out_edit, stretch=1)
        r1.addWidget(browse_btn)
        bv.addLayout(r1)

        r2 = QHBoxLayout()
        self.csv_chk = QCheckBox("Also export full single-cell table as streamed CSV (Parquet is always exported)")
        self.plots_chk = QCheckBox("Export publication-ready plots (300 DPI PNG + SVG)")
        self.plots_chk.setChecked(True)
        r2.addWidget(self.csv_chk)
        r2.addWidget(self.plots_chk)
        r2.addStretch(1)
        bv.addLayout(r2)

        policy = QLabel(
            "Excel Workbook Policy: hci_pharmacology_summary.xlsx includes Plate QC, Well Summaries, "
            "Pharmacology Curves, Curve Well Inputs, Exclusions, Gate Thresholds, and Feature Metadata. "
            "Full single-cell tables are kept out of Excel by default and referenced by filename in the Manifest sheet."
        )
        policy.setProperty("banner", "ok")
        policy.setWordWrap(True)
        bv.addWidget(policy)

        self.export_btn = QPushButton("Export All Results, Workbook, Plots & Run Manifest")
        self.export_btn.setProperty("primary", True)
        self.export_btn.clicked.connect(self.run_export)
        bv.addWidget(self.export_btn)
        root.addWidget(box)

        self.lineage_table = QTableWidget(0, 2)
        self.lineage_table.setHorizontalHeaderLabels(["Artifact Key", "Output File Path"])
        self.lineage_table.horizontalHeader().setStretchLastSection(True)
        root.addWidget(QLabel("Exported Output Lineage:"))
        root.addWidget(self.lineage_table, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        self.out_edit.setText(str(workspace.exports_dir))

    def _browse_out(self) -> None:
        folder = QFileDialog.getExistingDirectory(self, "Select Export Output Directory", self.out_edit.text() or str(Path.home()))
        if folder:
            self.out_edit.setText(folder)

    def run_export(self) -> Optional[dict]:
        if self.workspace is None:
            return None
        out_dir = self.out_edit.text().strip() or str(self.workspace.exports_dir)
        try:
            manifest = export_project_results(
                self.workspace,
                output_dir=out_dir,
                export_single_cell_csv=self.csv_chk.isChecked(),
                export_plots=self.plots_chk.isChecked(),
            )
        except Exception as exc:
            QMessageBox.critical(self, "Export Failed", str(exc))
            return None

        lineage = manifest.get("output_lineage", {})
        self.lineage_table.setRowCount(len(lineage))
        for ri, (k, v) in enumerate(sorted(lineage.items())):
            self.lineage_table.setItem(ri, 0, QTableWidgetItem(k))
            self.lineage_table.setItem(ri, 1, QTableWidgetItem(v))
        return manifest
