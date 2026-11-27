"""Interactive 96/384-well plate grid widget colored by compound, concentration, control type, or QC status."""

from __future__ import annotations

import math
from typing import Any, Optional

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QColor
from PySide6.QtWidgets import (
    QComboBox,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QPushButton,
    QScrollArea,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.units import infer_plate_format, row_index_to_letter

COMPOUND_PALETTE = [
    "#3B82F6",
    "#10B981",
    "#F59E0B",
    "#8B5CF6",
    "#EC4899",
    "#06B6D4",
    "#84CC16",
    "#F97316",
    "#6366F1",
    "#14B8A6",
]

CONTROL_COLORS = {
    "vehicle": "#64748B",
    "positive": "#DC2626",
    "blank": "#E5E7EB",
    "time_zero": "#0EA5E9",
    "treatment": "#2563EB",
    "unmapped": "#F3F4F6",
}

QC_COLORS = {
    "pass": "#10B981",
    "flagged": "#F59E0B",
    "excluded": "#EF4444",
    "empty": "#E5E7EB",
}


class PlateGridWidget(QWidget):
    """Interactive 96- or 384-well grid allowing click selection to inspect well metadata and objects."""

    well_clicked = Signal(str, str)  # plate_id, well

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self._records: list[dict[str, Any]] = []
        self._qc_by_key: dict[tuple[str, str], dict[str, Any]] = {}
        self._selected_key: Optional[tuple[str, str]] = None
        self._buttons: dict[str, QPushButton] = {}

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)

        top = QHBoxLayout()
        top.addWidget(QLabel("Plate:"))
        self.plate_combo = QComboBox()
        self.plate_combo.currentTextChanged.connect(self.render_grid)
        top.addWidget(self.plate_combo)

        top.addWidget(QLabel("Color by:"))
        self.color_combo = QComboBox()
        self.color_combo.addItems(["compound", "concentration", "control_type", "qc_status"])
        self.color_combo.currentTextChanged.connect(self.render_grid)
        top.addWidget(self.color_combo)

        self.legend_label = QLabel("")
        top.addWidget(self.legend_label, stretch=1)
        layout.addLayout(top)

        self.scroll = QScrollArea()
        self.scroll.setWidgetResizable(True)
        self.grid_container = QWidget()
        self.grid_layout = QGridLayout(self.grid_container)
        self.grid_layout.setSpacing(2)
        self.scroll.setWidget(self.grid_container)
        layout.addWidget(self.scroll, stretch=1)

    def set_data(
        self,
        plate_map_records: list[dict[str, Any]],
        qc_well_records: Optional[list[dict[str, Any]]] = None,
    ) -> None:
        self._records = list(plate_map_records)
        self._qc_by_key = {
            (str(w.get("plate_id", "")), str(w.get("well", ""))): w for w in (qc_well_records or [])
        }
        plates = sorted({str(r.get("plate_id", "")) for r in self._records if r.get("plate_id")} | {k[0] for k in self._qc_by_key})
        cur = self.plate_combo.currentText()
        self.plate_combo.blockSignals(True)
        self.plate_combo.clear()
        self.plate_combo.addItems(plates)
        if cur in plates:
            self.plate_combo.setCurrentText(cur)
        self.plate_combo.blockSignals(False)
        self.render_grid()

    def _clear_grid(self) -> None:
        self._buttons.clear()
        while self.grid_layout.count():
            item = self.grid_layout.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()

    def render_grid(self) -> None:
        self._clear_grid()
        plate_id = self.plate_combo.currentText()
        if not plate_id:
            return

        color_mode = self.color_combo.currentText()
        plate_recs = {
            str(r["well"]): r for r in self._records if str(r.get("plate_id", "")) == plate_id and r.get("well")
        }
        qc_wells = {w: rec for (pid, w), rec in self._qc_by_key.items() if pid == plate_id}
        all_wells = list(set(plate_recs.keys()) | set(qc_wells.keys()))
        fmt = infer_plate_format(all_wells)
        n_rows, n_cols = (16, 24) if fmt == 384 else (8, 12)

        # Build color scales
        compounds = sorted({str(r.get("compound", "")) for r in plate_recs.values() if r.get("compound")})
        comp_colors = {c: COMPOUND_PALETTE[i % len(COMPOUND_PALETTE)] for i, c in enumerate(compounds)}
        pos_concs = [
            math.log10(float(r["concentration_molar"]))
            for r in plate_recs.values()
            if r.get("concentration_molar") is not None and float(r["concentration_molar"]) > 0
        ]
        c_min = min(pos_concs) if pos_concs else -9.0
        c_max = max(pos_concs) if pos_concs else -5.0

        # Column headers
        for c in range(n_cols):
            lbl = QLabel(str(c + 1))
            lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
            lbl.setStyleSheet("font-weight: 600; color: #4B5563;")
            self.grid_layout.addWidget(lbl, 0, c + 1)

        btn_size = 28 if fmt == 384 else 42
        for r in range(n_rows):
            row_l = row_index_to_letter(r)
            rlbl = QLabel(row_l)
            rlbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
            rlbl.setStyleSheet("font-weight: 600; color: #4B5563;")
            self.grid_layout.addWidget(rlbl, r + 1, 0)

            for c in range(n_cols):
                well = f"{row_l}{c + 1:02d}"
                rec = plate_recs.get(well)
                qc = qc_wells.get(well)
                bg = "#F9FAFB"
                fg = "#111827"
                tip_lines = [f"{plate_id} — {well}"]
                if rec:
                    tip_lines.append(
                        f"Compound: {rec.get('compound', '')} | Conc: {rec.get('concentration', '')} {rec.get('unit', '')} | Type: {rec.get('control_type', '')}"
                    )
                if qc:
                    tip_lines.append(
                        f"Cells (pre/post): {qc.get('pre_count', 0)}/{qc.get('post_count', 0)} | QC: {qc.get('qc_status', '')}"
                    )

                if color_mode == "compound" and rec:
                    ctrl = rec.get("control_type", "treatment")
                    if ctrl in ("vehicle", "positive", "blank", "time_zero"):
                        bg = CONTROL_COLORS[ctrl]
                    else:
                        bg = comp_colors.get(str(rec.get("compound", "")), "#93C5FD")
                elif color_mode == "control_type" and rec:
                    bg = CONTROL_COLORS.get(str(rec.get("control_type", "treatment")), "#2563EB")
                elif color_mode == "concentration" and rec:
                    cm = rec.get("concentration_molar")
                    if cm is None or float(cm) <= 0:
                        bg = "#CBD5E1"
                    else:
                        t = (math.log10(float(cm)) - c_min) / max(1e-6, c_max - c_min)
                        t = max(0.0, min(1.0, t))
                        col = QColor.fromRgbF(0.85 - 0.70 * t, 0.92 - 0.60 * t, 0.99 - 0.30 * t)
                        bg = col.name()
                elif color_mode == "qc_status":
                    if qc:
                        bg = QC_COLORS.get(str(qc.get("qc_status", "pass")), "#10B981")
                    else:
                        bg = QC_COLORS["empty"]

                qcol = QColor(bg)
                luma = 0.299 * qcol.red() + 0.587 * qcol.green() + 0.114 * qcol.blue()
                fg = "#FFFFFF" if luma < 145 else "#111827"

                btn = QPushButton(well if fmt == 96 else f"{row_l}{c + 1}")
                btn.setFixedSize(btn_size, btn_size)
                btn.setToolTip("\n".join(tip_lines))
                border = "2px solid #111827" if self._selected_key == (plate_id, well) else "1px solid #D1D5DB"
                btn.setStyleSheet(
                    f"QPushButton {{ background-color: {bg}; color: {fg}; border: {border}; "
                    f"border-radius: 3px; font-size: {'9px' if fmt == 384 else '10px'}; padding: 0px; }}"
                )
                btn.clicked.connect(lambda _checked=False, p=plate_id, w=well: self._on_click(p, w))
                self.grid_layout.addWidget(btn, r + 1, c + 1)
                self._buttons[well] = btn

        self.legend_label.setText(f"{fmt}-well format | {len(plate_recs)} mapped well(s) | Click any well to inspect")

    def _on_click(self, plate_id: str, well: str) -> None:
        self._selected_key = (plate_id, well)
        self.render_grid()
        self.well_clicked.emit(plate_id, well)
