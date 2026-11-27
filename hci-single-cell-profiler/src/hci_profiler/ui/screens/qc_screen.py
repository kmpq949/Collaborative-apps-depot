"""Screen 3: QC & Normalization — pre/post counts, flags, exclusions, plate Z', normalization & explicit batch correction."""

from __future__ import annotations

from typing import Any, Optional

from PySide6.QtCore import Signal
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDoubleSpinBox,
    QGroupBox,
    QHBoxLayout,
    QInputDialog,
    QLabel,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QTableWidget,
    QTableWidgetItem,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.jobs import job_run_qc_and_normalization
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.widgets.job_banner import JobBanner


def _fill_table(table: QTableWidget, rows: list[dict[str, Any]], cols: list[str]) -> None:
    table.clear()
    table.setColumnCount(len(cols))
    table.setRowCount(len(rows))
    table.setHorizontalHeaderLabels(cols)
    for ri, row in enumerate(rows):
        for ci, col in enumerate(cols):
            val = row.get(col)
            if isinstance(val, float):
                txt = f"{val:.4g}"
            elif isinstance(val, list):
                txt = ", ".join(str(x) for x in val)
            elif val is None:
                txt = ""
            else:
                txt = str(val)
            table.setItem(ri, ci, QTableWidgetItem(txt))


class QCScreen(QWidget):
    """Screen 3: Disk-backed QC diagnostics, explicit exclusions, and plate-matched control normalization."""

    qc_norm_completed = Signal(dict)

    def __init__(self, job_banner: JobBanner, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.job_banner = job_banner
        self.workspace: Optional[ProjectWorkspace] = None
        self._last_qc: dict[str, Any] = {}
        self._last_norm: dict[str, Any] = {}

        root = QVBoxLayout(self)

        # Controls bar: QC rules + Normalization + Explicit Batch Correction
        ctrl_box = QGroupBox("QC Thresholds, Control Normalization & Explicit Batch Correction")
        ctrl_v = QVBoxLayout(ctrl_box)

        r1 = QHBoxLayout()
        r1.addWidget(QLabel("Min cells/well:"))
        self.min_well_spin = QSpinBox()
        self.min_well_spin.setRange(1, 100000)
        self.min_well_spin.setValue(50)
        r1.addWidget(self.min_well_spin)

        r1.addWidget(QLabel("High corr |r| >=:"))
        self.corr_spin = QDoubleSpinBox()
        self.corr_spin.setRange(0.5, 0.999)
        self.corr_spin.setSingleStep(0.05)
        self.corr_spin.setValue(0.95)
        r1.addWidget(self.corr_spin)

        r1.addWidget(QLabel("Transform:"))
        self.transform_combo = QComboBox()
        self.transform_combo.addItems(["log1p", "asinh", "log10", "none"])
        r1.addWidget(self.transform_combo)

        r1.addWidget(QLabel("Normalization:"))
        self.norm_combo = QComboBox()
        self.norm_combo.addItems(["robust_zscore", "zscore", "percent_of_control", "fold_change", "none"])
        r1.addWidget(self.norm_combo)

        self.plate_matched_chk = QCheckBox("Plate-matched vehicle")
        self.plate_matched_chk.setChecked(True)
        r1.addWidget(self.plate_matched_chk)
        ctrl_v.addLayout(r1)

        r2 = QHBoxLayout()
        r2.addWidget(QLabel("Explicit Batch Correction (optional):"))
        self.batch_combo = QComboBox()
        self.batch_combo.addItems(["none", "median_center", "location_scale"])
        r2.addWidget(self.batch_combo)

        self.run_btn = QPushButton("Run QC & Normalization")
        self.run_btn.setProperty("primary", True)
        self.run_btn.clicked.connect(self.run_qc_norm)
        r2.addWidget(self.run_btn)
        r2.addStretch(1)
        ctrl_v.addLayout(r2)

        self.summary_lbl = QLabel(
            "Run QC & Normalization to inspect counts, plate Z-prime, feature flags, and scaling parameters. "
            "Biological outliers remain visible unless explicitly excluded."
        )
        self.summary_lbl.setProperty("banner", "warning")
        self.summary_lbl.setWordWrap(True)
        ctrl_v.addWidget(self.summary_lbl)
        root.addWidget(ctrl_box)

        # Tabs for detailed QC inspection
        self.tabs = QTabWidget()

        # Tab 1: Plate Assay QC + Spatial
        t_plate = QWidget()
        tp_lay = QVBoxLayout(t_plate)
        self.plate_qc_table = QTableWidget()
        self.spatial_qc_table = QTableWidget()
        tp_lay.addWidget(QLabel("Per-Plate Assay QC (Vehicle CV, Control Separation, Z-prime & Robust Z-prime):"))
        tp_lay.addWidget(self.plate_qc_table)
        tp_lay.addWidget(QLabel("Spatial Pattern QC (Edge vs Interior Ratio & Row/Column Gradients):"))
        tp_lay.addWidget(self.spatial_qc_table)
        self.tabs.addTab(t_plate, "Plate & Spatial QC")

        # Tab 2: Well Counts & Explicit Exclusions
        t_well = QWidget()
        tw_lay = QVBoxLayout(t_well)
        w_btns = QHBoxLayout()
        excl_well_btn = QPushButton("Exclude Selected Well (with Reason)...")
        excl_well_btn.clicked.connect(self._exclude_selected_well)
        clear_ex_btn = QPushButton("Clear All Well Exclusions")
        clear_ex_btn.clicked.connect(self._clear_well_exclusions)
        w_btns.addWidget(excl_well_btn)
        w_btns.addWidget(clear_ex_btn)
        w_btns.addStretch(1)
        tw_lay.addLayout(w_btns)
        self.well_qc_table = QTableWidget()
        tw_lay.addWidget(self.well_qc_table)
        self.tabs.addTab(t_well, "Well Counts & Exclusions")

        # Tab 3: Feature QC & Correlations
        t_feat = QWidget()
        tf_lay = QVBoxLayout(t_feat)
        f_btns = QHBoxLayout()
        excl_feat_btn = QPushButton("Exclude Selected Feature...")
        excl_feat_btn.clicked.connect(self._exclude_selected_feature)
        f_btns.addWidget(excl_feat_btn)
        f_btns.addStretch(1)
        tf_lay.addLayout(f_btns)
        self.feat_qc_table = QTableWidget()
        self.corr_table = QTableWidget()
        tf_lay.addWidget(self.feat_qc_table, stretch=2)
        tf_lay.addWidget(QLabel("Highly Correlated Feature Pairs:"))
        tf_lay.addWidget(self.corr_table, stretch=1)
        self.tabs.addTab(t_feat, "Feature QC & Correlations")

        # Tab 4: Normalization Controls & Batch QC
        t_norm = QWidget()
        tn_lay = QVBoxLayout(t_norm)
        self.norm_notes_lbl = QLabel("")
        self.norm_notes_lbl.setWordWrap(True)
        tn_lay.addWidget(self.norm_notes_lbl)
        self.ctrl_used_table = QTableWidget()
        tn_lay.addWidget(self.ctrl_used_table)
        self.tabs.addTab(t_norm, "Controls & Scaling")

        root.addWidget(self.tabs, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        rules = workspace.config.qc_rules
        norm = workspace.config.normalization
        self.min_well_spin.setValue(rules.min_cells_per_well)
        self.corr_spin.setValue(rules.high_correlation_threshold)
        self.transform_combo.setCurrentText(norm.transform)
        self.norm_combo.setCurrentText(norm.method)
        self.plate_matched_chk.setChecked(norm.plate_matched)
        self.batch_combo.setCurrentText(norm.batch_correction)

        state = workspace.load_analysis_state()
        if state.get("qc_report") or state.get("normalization"):
            self._render_results({"qc_report": state.get("qc_report", {}), "normalization": state.get("normalization", {})})

    def run_qc_norm(self) -> None:
        if self.workspace is None:
            return
        join_rep = self.workspace.load_analysis_state().get("join_report")
        if join_rep and not join_rep.get("valid", False):
            QMessageBox.critical(
                self,
                "Join Blocked",
                f"Analysis is blocked until plate-map join errors are resolved:\n{join_rep.get('blocked_reason')}",
            )
            return

        self.workspace.config.qc_rules.min_cells_per_well = int(self.min_well_spin.value())
        self.workspace.config.qc_rules.high_correlation_threshold = float(self.corr_spin.value())
        self.workspace.config.normalization.transform = self.transform_combo.currentText()
        self.workspace.config.normalization.method = self.norm_combo.currentText()
        self.workspace.config.normalization.plate_matched = self.plate_matched_chk.isChecked()
        self.workspace.config.normalization.batch_correction = self.batch_combo.currentText()
        self.workspace.save_config()

        self.job_banner.start_job(
            target=job_run_qc_and_normalization,
            args=(str(self.workspace.root),),
            initial_message="Running disk-backed QC diagnostics and plate-matched normalization...",
            on_done=self._on_done,
            on_error=lambda err: QMessageBox.critical(self, "QC / Normalization Error", err),
        )

    def _on_done(self, payload: dict) -> None:
        self._render_results(payload)
        self.qc_norm_completed.emit(payload)

    def _render_results(self, payload: dict) -> None:
        qc = payload.get("qc_report", {})
        norm = payload.get("normalization", {})
        self._last_qc = qc
        self._last_norm = norm

        pre = qc.get("pre_filter_object_count", 0)
        post = qc.get("post_filter_object_count", 0)
        low_w = len(qc.get("low_count_wells", []))
        zero_mad = len(norm.get("zero_mad_flags", []))
        miss_ctrl = len(norm.get("missing_control_plates", []))

        self.summary_lbl.setProperty("banner", "ok" if miss_ctrl == 0 else "warning")
        self.summary_lbl.setText(
            f"Objects pre-filter: {pre:,} | post-filter: {post:,} (excluded: {pre - post:,}) | "
            f"Low-count wells: {low_w} | High-corr pairs: {len(qc.get('high_correlation_pairs', []))} | "
            f"Zero-MAD flags: {zero_mad} | Missing-control plates: {miss_ctrl}"
        )
        self.summary_lbl.style().unpolish(self.summary_lbl)
        self.summary_lbl.style().polish(self.summary_lbl)

        _fill_table(
            self.plate_qc_table,
            qc.get("plate_assay_qc", []),
            [
                "plate_id",
                "n_vehicle_wells",
                "n_positive_wells",
                "vehicle_mean",
                "vehicle_cv",
                "positive_mean",
                "control_separation",
                "z_prime",
                "robust_z_prime",
                "replicate_pearson_r",
            ],
        )
        _fill_table(
            self.spatial_qc_table,
            qc.get("spatial_qc", []),
            [
                "plate_id",
                "plate_format",
                "edge_median_count",
                "interior_median_count",
                "edge_to_interior_ratio",
                "row_count_corr",
                "col_count_corr",
                "edge_effect_flagged",
                "spatial_gradient_flagged",
            ],
        )
        _fill_table(
            self.well_qc_table,
            qc.get("counts_by_well", []),
            [
                "plate_id",
                "well",
                "compound",
                "concentration",
                "unit",
                "control_type",
                "pre_count",
                "post_count",
                "observed_fields",
                "qc_status",
                "flags",
            ],
        )
        _fill_table(
            self.feat_qc_table,
            qc.get("feature_qc", []),
            ["feature", "original_header", "channel", "unit", "missing_fraction", "variance", "mean", "flags"],
        )
        _fill_table(
            self.corr_table,
            qc.get("high_correlation_pairs", []),
            ["feature_a", "feature_b", "pearson_r"],
        )

        ctrls = list(norm.get("controls_used", {}).values())
        _fill_table(
            self.ctrl_used_table,
            ctrls,
            ["plate_id", "control_type", "n_control_wells", "n_control_objects", "missing_controls", "control_wells"],
        )
        b_note = "Batch correction: OFF"
        if norm.get("batch_correction_applied"):
            b0 = norm.get("batch_correction_qc_before", {}).get("mean_inter_batch_vehicle_median_sd", 0.0)
            b1 = norm.get("batch_correction_qc_after", {}).get("mean_inter_batch_vehicle_median_sd", 0.0)
            b_note = (
                f"Explicit Batch Correction ON ({norm.get('config', {}).get('batch_correction')}) — "
                f"Inter-batch vehicle median SD BEFORE: {b0:.4f} -> AFTER: {b1:.4f}"
            )
        self.norm_notes_lbl.setText(
            f"Raw values preserved verbatim in normalized_objects.parquet. {b_note} | "
            f"Zero-MAD flags: {norm.get('zero_mad_flags', [])[:5]}"
        )

    def _exclude_selected_well(self) -> None:
        if self.workspace is None:
            return
        r = self.well_qc_table.currentRow()
        if r < 0:
            return
        pid = self.well_qc_table.item(r, 0).text()
        well = self.well_qc_table.item(r, 1).text()
        reason, ok = QInputDialog.getText(self, "Exclude Well", f"Reason for excluding {pid}:{well}:", text="Manual QC exclusion")
        if ok and reason.strip():
            self.workspace.config.qc_rules.excluded_wells.append({"plate_id": pid, "well": well, "reason": reason.strip()})
            self.workspace.save_config()
            self.run_qc_norm()

    def _clear_well_exclusions(self) -> None:
        if self.workspace is None:
            return
        self.workspace.config.qc_rules.excluded_wells.clear()
        self.workspace.save_config()
        self.run_qc_norm()

    def _exclude_selected_feature(self) -> None:
        if self.workspace is None:
            return
        r = self.feat_qc_table.currentRow()
        if r < 0:
            return
        feat = self.feat_qc_table.item(r, 0).text()
        reason, ok = QInputDialog.getText(self, "Exclude Feature", f"Reason for excluding feature {feat}:", text="Low variance / artifact")
        if ok and reason.strip():
            self.workspace.config.qc_rules.excluded_features.append({"feature": feat, "reason": reason.strip()})
            self.workspace.save_config()
            self.run_qc_norm()
