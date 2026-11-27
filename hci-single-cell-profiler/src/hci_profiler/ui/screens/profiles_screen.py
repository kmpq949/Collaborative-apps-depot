"""Screen 5: Well Profiles — feature heatmap, reference control similarity, replicate concordance & multivariate distance."""

from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
from PySide6.QtCore import Signal
from PySide6.QtWidgets import (
    QComboBox,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QMessageBox,
    QPushButton,
    QTableWidget,
    QTableWidgetItem,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.jobs import job_build_well_profiles
from hci_profiler.core.profiles import compare_features_across_conditions, load_well_profiles
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.widgets.job_banner import JobBanner
from hci_profiler.ui.widgets.plot_canvas import PlotCanvas


class ProfilesScreen(QWidget):
    """Screen 5: Well-level phenotypic profiles, heatmaps, reference similarity, concordance & FDR comparisons."""

    profiles_built = Signal(dict)

    def __init__(self, job_banner: JobBanner, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.job_banner = job_banner
        self.workspace: Optional[ProjectWorkspace] = None
        self._profiles: list[dict[str, Any]] = []
        self._meta: dict[str, Any] = {}

        root = QVBoxLayout(self)

        top = QGroupBox("Well-Level Phenotypic Profiles & Multivariate Distance-from-Vehicle Endpoint")
        top_v = QVBoxLayout(top)
        row = QHBoxLayout()
        self.build_btn = QPushButton("Build Well Profiles & Multivariate Endpoints")
        self.build_btn.setProperty("primary", True)
        self.build_btn.clicked.connect(self.build_profiles)
        row.addWidget(self.build_btn)
        self.summary_lbl = QLabel("Build well profiles to compute feature heatmaps, control similarities, replicate concordance, and multivariate distance.")
        self.summary_lbl.setWordWrap(True)
        row.addWidget(self.summary_lbl, stretch=1)
        top_v.addLayout(row)
        root.addWidget(top)

        self.tabs = QTabWidget()

        # Tab 1: Feature Heatmap
        t_hm = QWidget()
        thm_v = QVBoxLayout(t_hm)
        self.heatmap_canvas = PlotCanvas(figsize=(8.0, 4.8))
        thm_v.addWidget(self.heatmap_canvas)
        self.tabs.addTab(t_hm, "Feature Heatmap")

        # Tab 2: Well Profiles Table
        t_tbl = QWidget()
        tt_v = QVBoxLayout(t_tbl)
        self.wells_table = QTableWidget()
        tt_v.addWidget(self.wells_table)
        self.tabs.addTab(t_tbl, "Well Summaries & Similarity")

        # Tab 3: Multi-Feature Comparison (FDR)
        t_fdr = QWidget()
        tf_v = QVBoxLayout(t_fdr)
        fdr_row = QHBoxLayout()
        fdr_row.addWidget(QLabel("Compound vs Vehicle:"))
        self.fdr_comp_combo = QComboBox()
        fdr_row.addWidget(self.fdr_comp_combo)
        fdr_btn = QPushButton("Run Design-Aware Multi-Feature Comparison (Benjamini-Hochberg FDR)")
        fdr_btn.clicked.connect(self._run_fdr)
        fdr_row.addWidget(fdr_btn)
        fdr_row.addStretch(1)
        tf_v.addLayout(fdr_row)
        self.fdr_info_lbl = QLabel("")
        tf_v.addWidget(self.fdr_info_lbl)
        self.fdr_table = QTableWidget()
        tf_v.addWidget(self.fdr_table)
        self.tabs.addTab(t_fdr, "Multi-Feature FDR Stats")

        root.addWidget(self.tabs, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        state = workspace.load_analysis_state()
        if state.get("well_profiles"):
            self._render(state["well_profiles"])

    def build_profiles(self) -> None:
        if self.workspace is None:
            return
        if not self.workspace.normalized_objects_parquet.exists():
            QMessageBox.warning(self, "Run QC First", "Run QC & Normalization before building well profiles.")
            return
        self.job_banner.start_job(
            target=job_build_well_profiles,
            args=(str(self.workspace.root),),
            initial_message="Aggregating well-level phenotypic profiles and reference similarities...",
            on_done=self._on_done,
            on_error=lambda err: QMessageBox.critical(self, "Well Profile Error", err),
        )

    def _on_done(self, meta: dict) -> None:
        self._render(meta)
        self.profiles_built.emit(meta)

    def _render(self, meta: dict) -> None:
        self._meta = meta
        if self.workspace is None:
            return
        self._profiles = load_well_profiles(self.workspace)
        conc = meta.get("replicate_concordance", {})
        med_r = conc.get("median_within_condition_pearson")
        null_r = conc.get("median_null_between_condition_pearson")
        med_txt = f"{med_r:.3f}" if med_r is not None else "N/A"
        null_txt = f"{null_r:.3f}" if null_r is not None else "N/A"
        org_txt = f" | 3D Organoids: {meta.get('organoid_weighting')}" if meta.get("has_3d_organoids") else ""
        self.summary_lbl.setText(
            f"{meta.get('n_wells', 0)} wells | Multivariate space: normalized feature medians (UMAP coords NOT used) | "
            f"Replicate concordance median r={med_txt} vs null r={null_txt}{org_txt}"
        )

        # Populate compound dropdown
        comps = sorted({str(r.get("compound", "")) for r in self._profiles if r.get("compound") and r.get("control_type") == "treatment"})
        self.fdr_comp_combo.clear()
        self.fdr_comp_combo.addItems(comps)

        # Populate well summary table
        if self._profiles:
            cols = [
                "plate_id",
                "well",
                "compound",
                "concentration",
                "unit",
                "control_type",
                "cell_model",
                "cell_count",
                "multivariate_distance_from_vehicle",
                "similarity_to_vehicle_cosine",
                "similarity_to_positive_cosine",
            ]
            gate_cols = [k for k in self._profiles[0].keys() if k.startswith("gate__")]
            cols = [c for c in cols if c in self._profiles[0]] + gate_cols
            self.wells_table.clear()
            self.wells_table.setColumnCount(len(cols))
            self.wells_table.setRowCount(len(self._profiles))
            self.wells_table.setHorizontalHeaderLabels(cols)
            for ri, r in enumerate(self._profiles):
                for ci, c in enumerate(cols):
                    v = r.get(c)
                    txt = f"{v:.4g}" if isinstance(v, float) else ("" if v is None else str(v))
                    self.wells_table.setItem(ri, ci, QTableWidgetItem(txt))

        self._draw_heatmap(meta.get("heatmap_features", []))

    def _draw_heatmap(self, hm_feats: list[str]) -> None:
        self.heatmap_canvas.clear()
        if not self._profiles or not hm_feats:
            return
        groups: dict[str, list[dict[str, Any]]] = {}
        for w in self._profiles:
            if w.get("control_type") == "blank":
                continue
            cm = w.get("concentration_molar")
            if w.get("control_type") == "vehicle":
                lbl = f"Vehicle ({w.get('compound', 'DMSO')})"
            elif cm is not None and cm > 0:
                lbl = f"{w.get('compound', '')} ({cm * 1e6:.3g} uM)"
            else:
                lbl = f"{w.get('compound', '')} ({w.get('control_type', '')})"
            groups.setdefault(lbl, []).append(w)

        labels = sorted(groups.keys())[:30]
        feats = hm_feats[:18]
        mat = np.zeros((len(labels), len(feats)), dtype=np.float64)
        for i, lbl in enumerate(labels):
            for j, f in enumerate(feats):
                vals = [float(r[f]) for r in groups[lbl] if r.get(f) is not None and math.isfinite(float(r[f]))]
                mat[i, j] = float(np.median(vals)) if vals else 0.0

        ax = self.heatmap_canvas.figure.add_subplot(111)
        im = ax.imshow(np.clip(mat, -5.0, 5.0), aspect="auto", cmap="RdBu_r", vmin=-5.0, vmax=5.0)
        ax.set_yticks(np.arange(len(labels)))
        ax.set_yticklabels(labels, fontsize=7)
        ax.set_xticks(np.arange(len(feats)))
        ax.set_xticklabels([f.removeprefix("med__norm__") for f in feats], rotation=40, ha="right", fontsize=7)
        ax.set_title("Condition-Level Phenotypic Feature Heatmap (Median Normalized Z-Score)")
        self.heatmap_canvas.figure.colorbar(im, ax=ax, label="Robust Z-score")
        self.heatmap_canvas.figure.tight_layout()
        self.heatmap_canvas.draw()

    def _run_fdr(self) -> None:
        comp = self.fdr_comp_combo.currentText()
        if not comp or not self._profiles:
            return
        res = compare_features_across_conditions(self._profiles, compound=comp)
        self.fdr_info_lbl.setText(
            f"Comparison: {comp} vs vehicle | Experimental unit: {res['experimental_unit']} | "
            f"Multiple-testing method: {res['multiple_testing_method']}"
        )
        rows = res.get("results", [])
        cols = ["feature", "effect_size_mean_diff", "t_statistic", "p_value", "fdr_q_value", "significant_fdr_0_05", "n_treatment_units", "n_control_units"]
        self.fdr_table.clear()
        self.fdr_table.setColumnCount(len(cols))
        self.fdr_table.setRowCount(len(rows))
        self.fdr_table.setHorizontalHeaderLabels(cols)
        for ri, r in enumerate(rows):
            for ci, c in enumerate(cols):
                v = r.get(c)
                txt = f"{v:.4g}" if isinstance(v, float) else ("" if v is None else str(v))
                self.fdr_table.setItem(ri, ci, QTableWidgetItem(txt))
