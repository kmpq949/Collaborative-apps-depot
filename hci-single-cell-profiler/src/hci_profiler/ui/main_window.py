"""Main PySide6 window organizing the 7 ordered workflow screens and project lifecycle."""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Optional

from PySide6.QtGui import QAction
from PySide6.QtWidgets import (
    QFileDialog,
    QHBoxLayout,
    QListWidget,
    QMainWindow,
    QMessageBox,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from hci_profiler import APP_NAME, __version__
from hci_profiler.core.example_data import generate_synthetic_384_project
from hci_profiler.core.workspace import ProjectWorkspace
from hci_profiler.ui.screens.dose_response_screen import DoseResponseScreen
from hci_profiler.ui.screens.explorer_screen import ExplorerScreen
from hci_profiler.ui.screens.export_screen import ExportScreen
from hci_profiler.ui.screens.import_screen import ImportScreen
from hci_profiler.ui.screens.plate_map_screen import PlateMapScreen
from hci_profiler.ui.screens.profiles_screen import ProfilesScreen
from hci_profiler.ui.screens.qc_screen import QCScreen
from hci_profiler.ui.theme import APP_STYLESHEET
from hci_profiler.ui.widgets.job_banner import JobBanner

WORKFLOW_STEPS = [
    "1. Import",
    "2. Plate Map",
    "3. QC",
    "4. Single-Cell Explorer",
    "5. Well Profiles",
    "6. Dose Response",
    "7. Export",
]


class MainWindow(QMainWindow):
    """Desktop application window for HCI Single-Cell Profiler."""

    def __init__(self, workspace_dir: Optional[str | Path] = None):
        super().__init__()
        self.setWindowTitle(f"{APP_NAME} v{__version__}")
        self.resize(1380, 860)
        self.setStyleSheet(APP_STYLESHEET)

        default_ws = Path(workspace_dir) if workspace_dir else (Path.home() / "hci_profiler_workspace")
        self.workspace = ProjectWorkspace(default_ws)

        self._build_menu()

        central = QWidget()
        self.setCentralWidget(central)
        outer = QVBoxLayout(central)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)

        body = QHBoxLayout()
        body.setContentsMargins(0, 0, 0, 0)
        body.setSpacing(0)

        # Ordered 7-step workflow navigation sidebar
        self.nav_list = QListWidget()
        self.nav_list.setObjectName("workflowNav")
        self.nav_list.setFixedWidth(210)
        self.nav_list.addItems(WORKFLOW_STEPS)
        self.nav_list.setCurrentRow(0)
        body.addWidget(self.nav_list)

        self.job_banner = JobBanner()

        # Ordered 7 screens
        self.stack = QStackedWidget()
        self.import_screen = ImportScreen(self.job_banner)
        self.plate_map_screen = PlateMapScreen()
        self.qc_screen = QCScreen(self.job_banner)
        self.explorer_screen = ExplorerScreen(self.job_banner)
        self.profiles_screen = ProfilesScreen(self.job_banner)
        self.dose_response_screen = DoseResponseScreen()
        self.export_screen = ExportScreen()

        for scr in (
            self.import_screen,
            self.plate_map_screen,
            self.qc_screen,
            self.explorer_screen,
            self.profiles_screen,
            self.dose_response_screen,
            self.export_screen,
        ):
            self.stack.addWidget(scr)

        body.addWidget(self.stack, stretch=1)
        outer.addLayout(body, stretch=1)
        outer.addWidget(self.job_banner)

        # Wire navigation & cross-screen refreshes (without reimporting unchanged source CSVs)
        self.nav_list.currentRowChanged.connect(self._on_step_changed)
        self.import_screen.workspace_changed.connect(self.open_workspace)
        self.import_screen.ingest_completed.connect(self._on_ingest_completed)
        self.plate_map_screen.join_validated.connect(self._on_join_validated)
        self.qc_screen.qc_norm_completed.connect(self._on_qc_norm_completed)
        self.explorer_screen.gates_updated.connect(lambda: self.profiles_screen.bind_workspace(self.workspace))
        self.profiles_screen.profiles_built.connect(lambda _m: self.dose_response_screen.bind_workspace(self.workspace))

        self.bind_all_screens()

    def _build_menu(self) -> None:
        bar = self.menuBar()
        file_menu = bar.addMenu("&Project")

        act_open = QAction("Open Workspace Folder...", self)
        act_open.triggered.connect(self._open_workspace_dialog)
        file_menu.addAction(act_open)

        act_save = QAction("Save Project Settings", self)
        act_save.triggered.connect(lambda: self.workspace.save_config())
        file_menu.addAction(act_save)

        file_menu.addSeparator()
        act_example = QAction("Generate && Load Synthetic 384-Well Example...", self)
        act_example.triggered.connect(self._load_example_project_dialog)
        file_menu.addAction(act_example)

        file_menu.addSeparator()
        act_exit = QAction("Exit", self)
        act_exit.triggered.connect(self.close)
        file_menu.addAction(act_exit)

    def bind_all_screens(self) -> None:
        self.setWindowTitle(f"{APP_NAME} v{__version__} — {self.workspace.config.project_name} [{self.workspace.root}]")
        self.import_screen.bind_workspace(self.workspace)
        self.plate_map_screen.bind_workspace(self.workspace)
        self.qc_screen.bind_workspace(self.workspace)
        self.explorer_screen.bind_workspace(self.workspace)
        self.profiles_screen.bind_workspace(self.workspace)
        self.dose_response_screen.bind_workspace(self.workspace)
        self.export_screen.bind_workspace(self.workspace)

    def open_workspace(self, folder: str) -> None:
        self.workspace = ProjectWorkspace(folder)
        self.bind_all_screens()

    def _open_workspace_dialog(self) -> None:
        folder = QFileDialog.getExistingDirectory(self, "Open Project Workspace Folder", str(self.workspace.root))
        if folder:
            self.open_workspace(folder)

    def _load_example_project_dialog(self) -> None:
        default_dir = str(Path(tempfile.gettempdir()) / "hci_profiler_example_384")
        folder = QFileDialog.getExistingDirectory(
            self,
            "Choose Folder to Generate Synthetic 384-Well Example Project",
            default_dir,
        )
        if not folder:
            return
        info = generate_synthetic_384_project(folder, seed=42, n_plates=3, base_cells_per_well=80)
        self.open_workspace(info["workspace_dir"])
        self.nav_list.setCurrentRow(0)
        QMessageBox.information(
            self,
            "Synthetic 384-Well Example Ready",
            f"Generated {info['total_objects']:,} synthetic single-cell rows across 3 biological runs.\n"
            f"Click 'Stream Import to Parquet Cache' to run the workflow from Import through Export.",
        )

    def _on_step_changed(self, row: int) -> None:
        if 0 <= row < self.stack.count():
            self.stack.setCurrentIndex(row)
            if row == 1:
                self.plate_map_screen.bind_workspace(self.workspace)
            elif row == 2:
                self.qc_screen.bind_workspace(self.workspace)
            elif row == 3:
                self.explorer_screen.bind_workspace(self.workspace)
            elif row == 4:
                self.profiles_screen.bind_workspace(self.workspace)
            elif row == 5:
                self.dose_response_screen.bind_workspace(self.workspace)
            elif row == 6:
                self.export_screen.bind_workspace(self.workspace)

    def _on_ingest_completed(self, result: dict) -> None:
        self.plate_map_screen.bind_workspace(self.workspace)
        elapsed_txt = "from cache" if result.get("from_cache") else f"{result.get('elapsed_seconds', 0):.2f}s"
        self.job_banner.status_label.setText(
            f"Import complete: {result.get('total_rows', 0):,} objects across "
            f"{len(result.get('plates', []))} plate(s) ({elapsed_txt})."
        )

    def _on_join_validated(self, report: dict) -> None:
        self.qc_screen.bind_workspace(self.workspace)

    def _on_qc_norm_completed(self, _payload: dict) -> None:
        self.plate_map_screen.bind_workspace(self.workspace)
        self.explorer_screen.bind_workspace(self.workspace)
        self.profiles_screen.bind_workspace(self.workspace)
