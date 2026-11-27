"""Screen 6: Dose Response — curve builder, bounded 4PL fit, separate vehicle display, potency/AUC/GI50/GR50 & flags."""

from __future__ import annotations

from typing import Any, Optional

import numpy as np
from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QComboBox,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QSplitter,
    QTableWidget,
    QTableWidgetItem,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.models import CurveRequest
from hci_profiler.core.pharmacology import (
    FORMULAS_DOCUMENTATION,
    compare_compounds_auc,
    fit_dose_response_curve,
)
from hci_profiler.core.profiles import load_well_profiles
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.widgets.plot_canvas import PlotCanvas


class DoseResponseScreen(QWidget):
    """Screen 6: Pharmacology curve builder, bounded 4PL diagnostics, and cross-compound AUC comparison."""

    curves_updated = Signal(list)

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.workspace: Optional[ProjectWorkspace] = None
        self._profiles: list[dict[str, Any]] = []
        self.fitted_curves: list[dict[str, Any]] = []

        root = QVBoxLayout(self)

        # Curve builder controls
        box = QGroupBox("Pharmacology Curve Builder (Wells as Default Unit; Positive Doses on Log Scale)")
        bv = QVBoxLayout(box)

        r1 = QHBoxLayout()
        r1.addWidget(QLabel("Endpoint:"))
        self.ep_combo = QComboBox()
        self.ep_combo.setMinimumWidth(190)
        r1.addWidget(self.ep_combo)

        r1.addWidget(QLabel("Compound:"))
        self.comp_combo = QComboBox()
        self.comp_combo.setMinimumWidth(130)
        r1.addWidget(self.comp_combo)

        r1.addWidget(QLabel("Cell Model:"))
        self.model_combo = QComboBox()
        r1.addWidget(self.model_combo)

        r1.addWidget(QLabel("Time Point:"))
        self.tp_combo = QComboBox()
        r1.addWidget(self.tp_combo)

        r1.addWidget(QLabel("Unit:"))
        self.unit_combo = QComboBox()
        self.unit_combo.addItems(["uM", "nM", "mM", "M"])
        r1.addWidget(self.unit_combo)
        bv.addLayout(r1)

        r2 = QHBoxLayout()
        r2.addWidget(QLabel("Direction:"))
        self.dir_combo = QComboBox()
        self.dir_combo.addItems(["decreasing", "increasing"])
        r2.addWidget(self.dir_combo)

        r2.addWidget(QLabel("Response Norm:"))
        self.norm_combo = QComboBox()
        self.norm_combo.addItems(["percent_of_control", "percent_inhibition", "none"])
        r2.addWidget(self.norm_combo)

        r2.addWidget(QLabel("Bootstrap N:"))
        self.boot_spin = QSpinBox()
        self.boot_spin.setRange(0, 1000)
        self.boot_spin.setValue(100)
        r2.addWidget(self.boot_spin)

        self.fit_btn = QPushButton("Fit Curve")
        self.fit_btn.setProperty("primary", True)
        self.fit_btn.clicked.connect(self.fit_selected_curve)
        r2.addWidget(self.fit_btn)

        self.fit_all_btn = QPushButton("Fit All Compounds & Compare Common-Range AUC")
        self.fit_all_btn.clicked.connect(self.fit_all_compounds)
        r2.addWidget(self.fit_all_btn)
        r2.addStretch(1)
        bv.addLayout(r2)
        root.addWidget(box)

        # Plot + Metrics/Formulas
        split = QSplitter(Qt.Orientation.Horizontal)
        self.curve_canvas = PlotCanvas(figsize=(6.8, 4.4))
        split.addWidget(self.curve_canvas)

        right = QWidget()
        rv = QVBoxLayout(right)
        rv.setContentsMargins(0, 0, 0, 0)

        self.metrics_table = QTableWidget()
        self.metrics_table.cellClicked.connect(self._on_curve_row_clicked)
        rv.addWidget(QLabel("Fitted Curves (Potency, pIC50/pEC50, Abs 50%, AUC, CI, GI50/GR50 & Flags):"))
        rv.addWidget(self.metrics_table, stretch=2)

        rv.addWidget(QLabel("Formulas, Denominators & Sign Conventions:"))
        self.formulas_text = QTextEdit()
        self.formulas_text.setReadOnly(True)
        self.formulas_text.setMaximumHeight(160)
        self.formulas_text.setPlainText("\n\n".join(f"[{k}] {v}" for k, v in FORMULAS_DOCUMENTATION.items()))
        rv.addWidget(self.formulas_text, stretch=1)

        split.addWidget(right)
        split.setSizes([640, 560])
        root.addWidget(split, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        self.refresh_options()
        state = workspace.load_analysis_state()
        if state.get("curves"):
            self.fitted_curves = state["curves"]
            self._populate_metrics_table()
            if self.fitted_curves:
                self._plot_curve(self.fitted_curves[-1])

    def refresh_options(self) -> None:
        if self.workspace is None:
            return
        self._profiles = load_well_profiles(self.workspace)
        meta = self.workspace.load_analysis_state().get("well_profiles", {})
        endpoints = meta.get("available_endpoints", ["cell_count"])

        self.ep_combo.clear()
        self.ep_combo.addItems(endpoints)

        comps = sorted({str(r.get("compound", "")) for r in self._profiles if r.get("compound") and r.get("control_type") == "treatment"})
        self.comp_combo.clear()
        self.comp_combo.addItems(comps)

        models = sorted({str(r.get("cell_model", "")) for r in self._profiles if r.get("cell_model")})
        self.model_combo.clear()
        self.model_combo.addItem("All", "")
        for m in models:
            self.model_combo.addItem(m, m)

        tps = sorted({str(r.get("time_point", "")) for r in self._profiles if r.get("time_point")})
        self.tp_combo.clear()
        self.tp_combo.addItem("All", "")
        for tp in tps:
            self.tp_combo.addItem(tp, tp)

    def _build_request(self, compound: str) -> CurveRequest:
        seed = self.workspace.config.random_seed if self.workspace else 42
        return CurveRequest(
            endpoint=self.ep_combo.currentText(),
            compound=compound,
            cell_model=self.model_combo.currentData() or None,
            time_point=self.tp_combo.currentData() or None,
            concentration_unit=self.unit_combo.currentText(),
            direction=self.dir_combo.currentText(),
            normalization=self.norm_combo.currentText(),
            bootstrap_n=int(self.boot_spin.value()),
            random_seed=seed,
        )

    def fit_selected_curve(self) -> Optional[dict[str, Any]]:
        if not self._profiles:
            self.refresh_options()
        if not self._profiles:
            QMessageBox.warning(self, "No Profiles", "Build Well Profiles before fitting dose-response curves.")
            return None
        comp = self.comp_combo.currentText()
        if not comp:
            return None
        curve = fit_dose_response_curve(self._profiles, self._build_request(comp))
        self.fitted_curves.append(curve)
        if self.workspace:
            self.workspace.update_analysis_state("curves", self.fitted_curves)
        self._populate_metrics_table()
        self._plot_curve(curve)
        self.curves_updated.emit(self.fitted_curves)
        return curve

    def fit_all_compounds(self) -> None:
        if not self._profiles:
            self.refresh_options()
        if not self._profiles:
            QMessageBox.warning(self, "No Profiles", "Build Well Profiles first.")
            return
        comps = [self.comp_combo.itemText(i) for i in range(self.comp_combo.count())]
        if not comps:
            return
        new_curves = [fit_dose_response_curve(self._profiles, self._build_request(c)) for c in comps]
        auc_cmp = compare_compounds_auc(new_curves, self._profiles)
        # Attach common-range AUC label to each curve
        for c, a in zip(new_curves, auc_cmp):
            c["common_auc_comparison"] = a
        self.fitted_curves = new_curves
        if self.workspace:
            self.workspace.update_analysis_state("curves", self.fitted_curves)
        self._populate_metrics_table()
        if self.fitted_curves:
            self._plot_curve(self.fitted_curves[0])
        self.curves_updated.emit(self.fitted_curves)

    def _populate_metrics_table(self) -> None:
        cols = [
            "Compound",
            "Endpoint",
            "Status",
            "Rel IC50/EC50",
            "pIC50/pEC50",
            "Abs 50%",
            "Hill",
            "R²",
            "AUC (norm)",
            "95% CI (unit)",
            "GI50 / GR50",
            "Flags",
        ]
        self.metrics_table.clear()
        self.metrics_table.setColumnCount(len(cols))
        self.metrics_table.setRowCount(len(self.fitted_curves))
        self.metrics_table.setHorizontalHeaderLabels(cols)

        for ri, c in enumerate(self.fitted_curves):
            req = c["request"]
            unit = req["concentration_unit"]
            fp = c["fit_parameters"]
            auc = c["auc"]
            boot = c["bootstrap"]
            gm = c["growth_metrics"]

            rel_txt = f"{fp['relative_potency_display']:.4g} {unit}" if fp.get("relative_potency_display") is not None else "N/A"
            p_txt = f"{fp['p_metric']:.2f}" if fp.get("p_metric") is not None else "N/A"
            abs_txt = f"{fp['absolute_50_display']:.4g} {unit}" if fp.get("absolute_50_display") is not None else "N/A"
            hill_txt = f"{fp['hill_slope']:.2f}" if fp.get("hill_slope") is not None else "N/A"
            r2_txt = f"{fp['r_squared']:.3f}" if fp.get("r_squared") is not None else "N/A"
            auc_txt = f"{auc['auc_normalized_by_range']:.3g}" if auc.get("auc_normalized_by_range") is not None else "N/A"
            if boot.get("ci_estimable") and boot.get("potency_display_ci95"):
                lo, hi = boot["potency_display_ci95"]
                ci_txt = f"[{lo:.3g}, {hi:.3g}] ({boot['experimental_unit']} n={boot['n_independent_units']})"
            else:
                ci_txt = f"Not estimable ({boot.get('experimental_unit', 'n/a')} n={boot.get('n_independent_units', 0)})"

            if gm.get("enabled"):
                gi_s = f"{gm['gi50_display']:.3g}" if gm.get("gi50_display") is not None else "N/A"
                gr_s = f"{gm['gr50_display']:.3g}" if gm.get("gr50_display") is not None else "N/A"
                growth_txt = f"GI50={gi_s} / GR50={gr_s} {unit}"
            else:
                growth_txt = "Requires T0+veh"

            vals = [
                req["compound"],
                req["endpoint"],
                c["potency_status"],
                rel_txt,
                p_txt,
                abs_txt,
                hill_txt,
                r2_txt,
                auc_txt,
                ci_txt,
                growth_txt,
                ", ".join(c.get("flags", [])) or "OK",
            ]
            for ci, v in enumerate(vals):
                self.metrics_table.setItem(ri, ci, QTableWidgetItem(str(v)))

    def _on_curve_row_clicked(self, row: int, _col: int) -> None:
        if 0 <= row < len(self.fitted_curves):
            self._plot_curve(self.fitted_curves[row])

    def _plot_curve(self, curve: dict[str, Any]) -> None:
        self.curve_canvas.clear()
        req = curve["request"]
        unit = req["concentration_unit"]
        well_inputs = [w for w in curve.get("well_inputs", []) if w.get("log10_molar") is not None]
        veh_inputs = curve.get("vehicle_inputs", [])
        rep_sums = curve.get("replicate_summaries", [])
        pred_grid = curve.get("prediction_grid", [])

        gs = self.curve_canvas.figure.add_gridspec(1, 2, width_ratios=[1.0, 4.5], wspace=0.08)
        ax_veh = self.curve_canvas.figure.add_subplot(gs[0, 0])
        ax_dose = self.curve_canvas.figure.add_subplot(gs[0, 1], sharey=ax_veh)

        if veh_inputs:
            rng = np.random.default_rng(0)
            vy = np.array([float(v["response"]) for v in veh_inputs], dtype=np.float64)
            vx = rng.uniform(-0.14, 0.14, size=len(vy))
            ax_veh.scatter(vx, vy, color="#4B5563", alpha=0.75, s=24)
            ax_veh.hlines(float(np.median(vy)), -0.25, 0.25, colors="#111827", linewidths=2.0)
        ax_veh.set_xlim(-0.5, 0.5)
        ax_veh.set_xticks([0])
        ax_veh.set_xticklabels(["Vehicle\n(0)"])
        ax_veh.set_ylabel(f"{req['endpoint']} ({req['normalization']})")
        ax_veh.grid(axis="y", linestyle=":", alpha=0.5)

        if well_inputs:
            ax_dose.scatter(
                [w["concentration_display"] for w in well_inputs],
                [w["response"] for w in well_inputs],
                color="#2563EB",
                alpha=0.5,
                s=22,
                label="Individual wells",
            )
        if rep_sums:
            ax_dose.errorbar(
                [r["concentration_display"] for r in rep_sums],
                [r["mean"] for r in rep_sums],
                yerr=[r["sd"] or 0.0 for r in rep_sums],
                fmt="o",
                color="#1E3A8A",
                ecolor="#60A5FA",
                capsize=3,
                markersize=5,
                label="Mean ± SD",
            )
        if pred_grid:
            px = [p["concentration_display"] for p in pred_grid]
            py = [p["predicted"] for p in pred_grid]
            ax_dose.plot(px, py, color="#DC2626", linewidth=2.0, label="4PL fit")
            if pred_grid[0].get("ci95_low") is not None:
                ax_dose.fill_between(
                    px,
                    [p["ci95_low"] for p in pred_grid],
                    [p["ci95_high"] for p in pred_grid],
                    color="#FCA5A5",
                    alpha=0.35,
                    label="95% CI",
                )

        ax_dose.set_xscale("log")
        ax_dose.set_xlabel(f"Concentration ({unit}, log scale)")
        ax_dose.grid(True, which="major", linestyle=":", alpha=0.5)
        ax_dose.legend(frameon=False, fontsize=8)

        fp = curve["fit_parameters"]
        status = curve["potency_status"]
        if status == "estimable" and fp.get("relative_potency_display") is not None:
            sub = f"{curve['potency_label']} = {fp['relative_potency_display']:.4g} {unit} ({curve['p_metric_label']} = {fp['p_metric']:.2f})"
        else:
            sub = f"{curve['potency_label']}: {status}"
        self.curve_canvas.figure.suptitle(f"{req['compound']} — {req['endpoint']} ({sub})", fontsize=10, fontweight="bold")
        self.curve_canvas.figure.subplots_adjust(top=0.86, bottom=0.14, left=0.12, right=0.97)
        self.curve_canvas.draw()
