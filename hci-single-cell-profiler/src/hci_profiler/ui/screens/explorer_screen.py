"""Screen 4: Single-Cell Explorer — batched PCA, stratified sampling, UMAP/PHATE, clustering, gates & cell-to-source tracing."""

from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
import pyarrow.parquet as pq
from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDoubleSpinBox,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QSplitter,
    QTableWidget,
    QTableWidgetItem,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.jobs import job_run_phenotyping
from hci_profiler.core.models import GateRule
from hci_profiler.core.phenotyping import detect_biology_gates
from hci_profiler.core.workspace import ProjectWorkspace, estimate_matrix_memory_mb
from hci_profiler.ui.widgets.job_banner import JobBanner
from hci_profiler.ui.widgets.plot_canvas import PlotCanvas


def _fill_dict_table(table: QTableWidget, rows: list[dict[str, Any]], cols: list[str]) -> None:
    table.clear()
    table.setColumnCount(len(cols))
    table.setRowCount(len(rows))
    table.setHorizontalHeaderLabels(cols)
    for ri, row in enumerate(rows):
        for ci, c in enumerate(cols):
            v = row.get(c)
            if isinstance(v, float):
                txt = f"{v:.4g}"
            elif v is None:
                txt = ""
            else:
                txt = str(v)
            table.setItem(ri, ci, QTableWidgetItem(txt))


class ExplorerScreen(QWidget):
    """Screen 4: Interactive single-cell phenotyping, PCA/UMAP/PHATE visualization, cell tracing & custom gates."""

    phenotyping_completed = Signal(dict)
    gates_updated = Signal()

    def __init__(self, job_banner: JobBanner, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.job_banner = job_banner
        self.workspace: Optional[ProjectWorkspace] = None
        self._emb_data: dict[str, np.ndarray] = {}
        self._last_pheno: dict[str, Any] = {}
        self._plot_x: np.ndarray = np.array([])
        self._plot_y: np.ndarray = np.array([])
        self._plot_indices: np.ndarray = np.array([], dtype=np.int64)

        root = QVBoxLayout(self)

        # Config bar
        cfg_box = QGroupBox("Batched PCA, Reproducible Sampling, UMAP / PHATE & Clustering Controls")
        cfg_v = QVBoxLayout(cfg_box)

        r1 = QHBoxLayout()
        r1.addWidget(QLabel("PCA PCs:"))
        self.pca_spin = QSpinBox()
        self.pca_spin.setRange(2, 50)
        self.pca_spin.setValue(15)
        r1.addWidget(self.pca_spin)

        r1.addWidget(QLabel("Max Features:"))
        self.max_feat_spin = QSpinBox()
        self.max_feat_spin.setRange(2, 1000)
        self.max_feat_spin.setValue(200)
        r1.addWidget(self.max_feat_spin)

        r1.addWidget(QLabel("Sampling:"))
        self.sample_combo = QComboBox()
        self.sample_combo.addItems(["stratified_well", "stratified_condition", "uniform_random"])
        r1.addWidget(self.sample_combo)

        r1.addWidget(QLabel("Max Sample:"))
        self.max_samp_spin = QSpinBox()
        self.max_samp_spin.setRange(100, 100000)
        self.max_samp_spin.setSingleStep(1000)
        self.max_samp_spin.setValue(10000)
        self.max_samp_spin.valueChanged.connect(self._update_mem_estimate)
        r1.addWidget(self.max_samp_spin)

        r1.addWidget(QLabel("Seed:"))
        self.seed_spin = QSpinBox()
        self.seed_spin.setRange(0, 999999)
        self.seed_spin.setValue(42)
        r1.addWidget(self.seed_spin)
        cfg_v.addLayout(r1)

        r2 = QHBoxLayout()
        r2.addWidget(QLabel("Clustering:"))
        self.cl_method_combo = QComboBox()
        self.cl_method_combo.addItems(["kmeans", "agglomerative", "none"])
        r2.addWidget(self.cl_method_combo)

        r2.addWidget(QLabel("Space:"))
        self.cl_space_combo = QComboBox()
        self.cl_space_combo.addItems(["pca", "features"])
        r2.addWidget(self.cl_space_combo)

        r2.addWidget(QLabel("k:"))
        self.k_spin = QSpinBox()
        self.k_spin.setRange(2, 30)
        self.k_spin.setValue(6)
        r2.addWidget(self.k_spin)

        self.full_proj_chk = QCheckBox("Assign all eligible objects")
        self.full_proj_chk.setChecked(True)
        r2.addWidget(self.full_proj_chk)

        self.phate_chk = QCheckBox("Run optional PHATE")
        r2.addWidget(self.phate_chk)

        self.mem_lbl = QLabel("Est. sample RAM: ~15 MB")
        r2.addWidget(self.mem_lbl)

        self.run_btn = QPushButton("Run PCA, UMAP & Clustering")
        self.run_btn.setProperty("primary", True)
        self.run_btn.clicked.connect(self.run_phenotyping)
        r2.addWidget(self.run_btn)
        cfg_v.addLayout(r2)
        root.addWidget(cfg_box)

        # Tabs
        self.tabs = QTabWidget()

        # Tab 1: Interactive Embedding + Drag-to-Trace Source Rows
        t_emb = QWidget()
        te_v = QVBoxLayout(t_emb)
        plot_ctrl = QHBoxLayout()
        plot_ctrl.addWidget(QLabel("View:"))
        self.view_combo = QComboBox()
        self.view_combo.addItems(["UMAP (exploratory)", "PCA (PC1 vs PC2)", "PHATE (optional)"])
        self.view_combo.currentTextChanged.connect(self.redraw_scatter)
        plot_ctrl.addWidget(self.view_combo)

        plot_ctrl.addWidget(QLabel("Color by:"))
        self.color_combo = QComboBox()
        self.color_combo.addItems(["cluster_id", "__compound", "__concentration_molar", "__well", "__cell_model", "__resolved_time_point", "__batch", "__control_type"])
        self.color_combo.currentTextChanged.connect(self.redraw_scatter)
        plot_ctrl.addWidget(self.color_combo)

        plot_ctrl.addWidget(QLabel("Filter Compound:"))
        self.filter_comp_combo = QComboBox()
        self.filter_comp_combo.addItem("All")
        self.filter_comp_combo.currentTextChanged.connect(self.redraw_scatter)
        plot_ctrl.addWidget(self.filter_comp_combo)
        plot_ctrl.addStretch(1)
        te_v.addLayout(plot_ctrl)

        split = QSplitter(Qt.Orientation.Horizontal)
        self.scatter_canvas = PlotCanvas(figsize=(6.2, 4.5), enable_selector=True)
        self.scatter_canvas.box_selected.connect(self._on_box_selected)
        split.addWidget(self.scatter_canvas)

        trace_box = QGroupBox("Selected Cells — Traced to Exact Source CSV Rows (Drag Box on Plot)")
        trace_v = QVBoxLayout(trace_box)
        self.trace_lbl = QLabel("Drag a rectangle on the scatter plot to select objects and inspect source provenance.")
        self.trace_lbl.setWordWrap(True)
        trace_v.addWidget(self.trace_lbl)
        self.trace_table = QTableWidget()
        trace_v.addWidget(self.trace_table)
        split.addWidget(trace_box)
        split.setSizes([640, 480])
        te_v.addWidget(split, stretch=1)
        self.tabs.addTab(t_emb, "Embedding & Source Tracing")

        # Tab 2: PCA Variance & Top Loadings
        t_pca = QWidget()
        tp_v = QVBoxLayout(t_pca)
        self.pca_canvas = PlotCanvas(figsize=(6.0, 3.0))
        tp_v.addWidget(self.pca_canvas)
        self.loadings_table = QTableWidget()
        tp_v.addWidget(QLabel("Top PCA Feature Loadings:"))
        tp_v.addWidget(self.loadings_table)
        self.tabs.addTab(t_pca, "PCA Variance & Loadings")

        # Tab 3: Sampling Coverage & Cluster Proportions
        t_cl = QWidget()
        tc_v = QVBoxLayout(t_cl)
        self.cl_policy_lbl = QLabel("")
        self.cl_policy_lbl.setWordWrap(True)
        tc_v.addWidget(self.cl_policy_lbl)
        self.cov_table = QTableWidget()
        self.cond_prop_table = QTableWidget()
        tc_v.addWidget(QLabel("Sampling Coverage by Group:"))
        tc_v.addWidget(self.cov_table)
        tc_v.addWidget(QLabel("Condition-Level Population Proportions:"))
        tc_v.addWidget(self.cond_prop_table)
        self.tabs.addTab(t_cl, "Sampling & Clusters")

        # Tab 4: Biology Gates & 3D Organoid Rollup
        t_gate = QWidget()
        tg_v = QVBoxLayout(t_gate)
        g_row = QHBoxLayout()
        self.gate_name_edit = QLineEdit()
        self.gate_name_edit.setPlaceholderText("Gate name (e.g. EdU_positive)")
        self.gate_feat_combo = QComboBox()
        self.gate_op_combo = QComboBox()
        self.gate_op_combo.addItems([">=", ">", "<=", "<"])
        self.gate_thr_spin = QDoubleSpinBox()
        self.gate_thr_spin.setRange(-1e9, 1e9)
        self.gate_thr_spin.setDecimals(4)
        self.gate_norm_chk = QCheckBox("Use normalized")
        add_g_btn = QPushButton("Add Gate")
        add_g_btn.clicked.connect(self._add_gate)
        auto_g_btn = QPushButton("Auto-Detect Biology Gates (EdU/Ki67/pH3/53BP1)")
        auto_g_btn.clicked.connect(self._auto_detect_gates)
        g_row.addWidget(self.gate_name_edit)
        g_row.addWidget(self.gate_feat_combo)
        g_row.addWidget(self.gate_op_combo)
        g_row.addWidget(self.gate_thr_spin)
        g_row.addWidget(self.gate_norm_chk)
        g_row.addWidget(add_g_btn)
        g_row.addWidget(auto_g_btn)
        tg_v.addLayout(g_row)

        org_row = QHBoxLayout()
        org_row.addWidget(QLabel("3D Organoid-to-Well Weighting (when Parent Organoid ID is present):"))
        self.org_weight_combo = QComboBox()
        self.org_weight_combo.addItems(["equal_organoid", "cell_weighted"])
        self.org_weight_combo.currentTextChanged.connect(self._save_org_weighting)
        org_row.addWidget(self.org_weight_combo)
        org_row.addStretch(1)
        tg_v.addLayout(org_row)

        self.gates_table = QTableWidget()
        tg_v.addWidget(self.gates_table)
        self.tabs.addTab(t_gate, "Biology Gates & 3D Organoids")

        root.addWidget(self.tabs, stretch=1)

    def bind_workspace(self, workspace: ProjectWorkspace) -> None:
        self.workspace = workspace
        cfg = workspace.config.embedding
        self.pca_spin.setValue(cfg.pca_components)
        self.max_feat_spin.setValue(cfg.max_features)
        self.sample_combo.setCurrentText(cfg.sampling_method)
        self.max_samp_spin.setValue(cfg.max_sample_objects)
        self.seed_spin.setValue(cfg.random_seed)
        self.cl_method_combo.setCurrentText(cfg.clustering_method)
        self.cl_space_combo.setCurrentText(cfg.clustering_space)
        self.k_spin.setValue(cfg.n_clusters)
        self.full_proj_chk.setChecked(cfg.assign_full_data)
        self.phate_chk.setChecked(cfg.run_phate)
        self.org_weight_combo.setCurrentText(workspace.config.organoid_weighting or "equal_organoid")

        feats = workspace.load_feature_metadata()
        self.gate_feat_combo.clear()
        for f in feats:
            self.gate_feat_combo.addItem(f"{f.original_header} ({f.sanitized_name})", f.sanitized_name)
        self._refresh_gates_table()
        self._update_mem_estimate()

        state = workspace.load_analysis_state()
        if state.get("phenotyping"):
            self._render_phenotyping(state["phenotyping"])

    def _update_mem_estimate(self) -> None:
        mb = estimate_matrix_memory_mb(self.max_samp_spin.value(), self.max_feat_spin.value())
        self.mem_lbl.setText(f"Est. sample RAM: ~{mb:.1f} MB")

    def run_phenotyping(self) -> None:
        if self.workspace is None:
            return
        if not self.workspace.normalized_objects_parquet.exists():
            QMessageBox.warning(self, "Run QC First", "Please run QC & Normalization before single-cell phenotyping.")
            return
        cfg = self.workspace.config.embedding
        cfg.pca_components = int(self.pca_spin.value())
        cfg.max_features = int(self.max_feat_spin.value())
        cfg.sampling_method = self.sample_combo.currentText()
        cfg.max_sample_objects = int(self.max_samp_spin.value())
        cfg.random_seed = int(self.seed_spin.value())
        cfg.clustering_method = self.cl_method_combo.currentText()
        cfg.clustering_space = self.cl_space_combo.currentText()
        cfg.n_clusters = int(self.k_spin.value())
        cfg.assign_full_data = self.full_proj_chk.isChecked()
        cfg.run_phate = self.phate_chk.isChecked()
        self.workspace.save_config()

        self.job_banner.start_job(
            target=job_run_phenotyping,
            args=(str(self.workspace.root),),
            initial_message="Running batched PCA, stratified sampling, UMAP, and clustering...",
            on_done=self._on_done,
            on_error=lambda err: QMessageBox.critical(self, "Phenotyping Error", err),
        )

    def _on_done(self, result: dict) -> None:
        self._render_phenotyping(result)
        self.phenotyping_completed.emit(result)

    def _render_phenotyping(self, result: dict) -> None:
        self._last_pheno = result
        if self.workspace and self.workspace.embedding_parquet.exists():
            tbl = pq.read_table(str(self.workspace.embedding_parquet))
            self._emb_data = {name: tbl.column(name).to_numpy(zero_copy_only=False) for name in tbl.schema.names}
            comps = sorted({str(c) for c in self._emb_data.get("__compound", []) if c})
            self.filter_comp_combo.blockSignals(True)
            self.filter_comp_combo.clear()
            self.filter_comp_combo.addItem("All")
            self.filter_comp_combo.addItems(comps)
            self.filter_comp_combo.blockSignals(False)

            # Add normalized features to color-by dropdown
            norm_cols = [c for c in tbl.schema.names if c.startswith("norm__")][:20]
            existing = {self.color_combo.itemText(i) for i in range(self.color_combo.count())}
            for nc in norm_cols:
                if nc not in existing:
                    self.color_combo.addItem(nc)

        self.redraw_scatter()
        self._render_pca_tab(result.get("pca", {}))
        self._render_cluster_tab(result)

    def redraw_scatter(self) -> None:
        if not self._emb_data:
            return
        view = self.view_combo.currentText()
        if view.startswith("PCA") and "PC1" in self._emb_data and "PC2" in self._emb_data:
            x = self._emb_data["PC1"].astype(np.float64)
            y = self._emb_data["PC2"].astype(np.float64)
            xl, yl = "PC1", "PC2"
        elif view.startswith("PHATE") and "PHATE1" in self._emb_data:
            x = self._emb_data["PHATE1"].astype(np.float64)
            y = self._emb_data["PHATE2"].astype(np.float64)
            xl, yl = "PHATE1", "PHATE2"
        else:
            x = self._emb_data.get("UMAP1", np.array([])).astype(np.float64)
            y = self._emb_data.get("UMAP2", np.array([])).astype(np.float64)
            xl, yl = "UMAP1 (exploratory only)", "UMAP2 (exploratory only)"

        mask = np.isfinite(x) & np.isfinite(y)
        comp_f = self.filter_comp_combo.currentText()
        if comp_f and comp_f != "All" and "__compound" in self._emb_data:
            mask &= np.asarray([str(v) == comp_f for v in self._emb_data["__compound"]])

        idx = np.where(mask)[0]
        self._plot_indices = idx
        self._plot_x = x[idx]
        self._plot_y = y[idx]

        self.scatter_canvas.clear()
        ax = self.scatter_canvas.figure.add_subplot(111)
        color_key = self.color_combo.currentText()
        if len(idx) > 0 and color_key in self._emb_data:
            vals = self._emb_data[color_key][idx]
            if color_key == "__concentration_molar":
                fvals = np.array([math.log10(float(v)) if (v is not None and float(v) > 0) else np.nan for v in vals])
                sc = ax.scatter(self._plot_x, self._plot_y, c=fvals, cmap="viridis", s=9, alpha=0.75)
                self.scatter_canvas.figure.colorbar(sc, ax=ax, label="log10(Molar)")
            elif np.issubdtype(vals.dtype, np.number) and color_key != "cluster_id":
                sc = ax.scatter(self._plot_x, self._plot_y, c=vals.astype(float), cmap="coolwarm", s=9, alpha=0.75)
                self.scatter_canvas.figure.colorbar(sc, ax=ax, label=color_key)
            else:
                labels = [str(v) for v in vals]
                uniq = sorted(set(labels))
                lmap = {u: i for i, u in enumerate(uniq)}
                c_idx = np.array([lmap[s] for s in labels])
                ax.scatter(self._plot_x, self._plot_y, c=c_idx, cmap="tab20", s=9, alpha=0.75)
                if len(uniq) <= 12:
                    for u, ci in lmap.items():
                        ax.scatter([], [], color=self.scatter_canvas.figure.axes[0].collections[0].cmap(ci / max(1, len(uniq) - 1)), label=u, s=24)
                    ax.legend(fontsize=7, frameon=False, loc="best")

        samp = self._last_pheno.get("sampling", {})
        tot_el = samp.get("total_eligible_objects", len(x))
        ax.set_xlabel(xl)
        ax.set_ylabel(yl)
        ax.set_title(
            f"Displayed objects: {len(idx):,} / {tot_el:,} eligible ({samp.get('sampling_method', 'sample')}, seed={samp.get('random_seed', '')})"
        )
        self.scatter_canvas.figure.tight_layout()
        self.scatter_canvas.attach_box_selector(ax)
        self.scatter_canvas.draw()

    def _on_box_selected(self, x0: float, x1: float, y0: float, y1: float) -> None:
        if self.workspace is None or len(self._plot_indices) == 0:
            return
        in_box = (self._plot_x >= x0) & (self._plot_x <= x1) & (self._plot_y >= y0) & (self._plot_y <= y1)
        chosen = self._plot_indices[in_box]
        if len(chosen) == 0:
            self.trace_lbl.setText("No objects fell inside the selected box.")
            return
        # Trace up to 200 selected objects back to raw source rows
        fids = self._emb_data["__source_file_id"][chosen[:200]]
        rnums = self._emb_data["__source_row_number"][chosen[:200]]
        keys = [(str(f), int(r)) for f, r in zip(fids, rnums)]
        cols, rows = self.workspace.trace_objects_by_row_keys(keys)
        self.trace_lbl.setText(f"Selected {len(chosen):,} objects in plot — traced {len(rows)} rows back to source CSVs.")
        show_cols = cols[:12]
        self.trace_table.clear()
        self.trace_table.setColumnCount(len(show_cols))
        self.trace_table.setRowCount(len(rows))
        self.trace_table.setHorizontalHeaderLabels(show_cols)
        for ri, row in enumerate(rows):
            for ci in range(len(show_cols)):
                self.trace_table.setItem(ri, ci, QTableWidgetItem("" if row[ci] is None else str(row[ci])))

    def _render_pca_tab(self, pca: dict) -> None:
        evr = pca.get("explained_variance_ratio", [])
        self.pca_canvas.clear()
        if evr:
            ax = self.pca_canvas.figure.add_subplot(111)
            pcs = np.arange(1, len(evr) + 1)
            ax.bar(pcs, [100.0 * v for v in evr], color="#2563EB", alpha=0.8, label="Individual PC")
            ax.plot(pcs, [100.0 * v for v in pca.get("cumulative_variance_ratio", [])], "o-", color="#DC2626", label="Cumulative")
            ax.set_xlabel("PC")
            ax.set_ylabel("Explained Variance (%)")
            ax.set_title(f"Batched IncrementalPCA (fitted n={pca.get('n_objects_fitted', 0):,}, batch RAM ~{pca.get('estimated_batch_memory_mb', 0)} MB)")
            ax.legend(frameon=False, fontsize=8)
            self.pca_canvas.figure.tight_layout()
            self.pca_canvas.draw()

        rows = []
        for pc_name, items in pca.get("top_loadings", {}).items():
            for it in items:
                rows.append({"component": pc_name, **it})
        _fill_dict_table(self.loadings_table, rows, ["component", "feature", "loading", "weight"])

    def _render_cluster_tab(self, result: dict) -> None:
        samp = result.get("sampling", {})
        cl = result.get("clustering", {})
        self.cl_policy_lbl.setText(
            f"Sampling: {samp.get('sampling_method')} ({samp.get('displayed_objects', 0):,} / {samp.get('total_eligible_objects', 0):,}) | "
            f"Clustering: {cl.get('method')} in {cl.get('space')} space | Assignment: {cl.get('assignment_method')} | "
            f"Full-data proportions: {cl.get('full_data_assigned')}"
        )
        _fill_dict_table(self.cov_table, samp.get("coverage", []), ["group", "eligible_objects", "sampled_objects", "coverage_fraction"])
        _fill_dict_table(
            self.cond_prop_table,
            cl.get("condition_proportions", []),
            ["compound", "concentration_molar", "control_type", "cluster_id", "object_count", "condition_total", "proportion", "basis"],
        )

    def _add_gate(self) -> None:
        if self.workspace is None:
            return
        name = self.gate_name_edit.text().strip()
        feat = self.gate_feat_combo.currentData()
        if not name or not feat:
            return
        self.workspace.config.gates.append(
            GateRule(
                name=name,
                feature=feat,
                operator=self.gate_op_combo.currentText(),
                threshold=float(self.gate_thr_spin.value()),
                use_normalized=self.gate_norm_chk.isChecked(),
                description="User-defined gate",
            )
        )
        self.workspace.save_config()
        self._refresh_gates_table()
        self.gates_updated.emit()

    def _auto_detect_gates(self) -> None:
        if self.workspace is None:
            return
        detected = detect_biology_gates(self.workspace)
        self.workspace.config.gates = detected
        self.workspace.save_config()
        self._refresh_gates_table()
        self.gates_updated.emit()

    def _save_org_weighting(self, text: str) -> None:
        if self.workspace is None:
            return
        self.workspace.config.organoid_weighting = text
        self.workspace.save_config()

    def _refresh_gates_table(self) -> None:
        if self.workspace is None:
            return
        rows = [g.to_dict() for g in self.workspace.config.gates]
        _fill_dict_table(self.gates_table, rows, ["name", "feature", "operator", "threshold", "use_normalized", "description"])
