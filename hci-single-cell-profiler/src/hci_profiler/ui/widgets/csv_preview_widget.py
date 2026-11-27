"""Paginated, bounded CSV preview widget with column search, row filter, and delimiter/encoding/header controls."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from PySide6.QtCore import Signal
from PySide6.QtWidgets import (
    QComboBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QSpinBox,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from hci_profiler.core.csv_preview import CsvPreviewPage, detect_csv_settings, preview_csv_page
from hci_profiler.core.models import CsvSettings

DELIMITERS = [(", (Comma)", ","), ("\\t (Tab)", "\t"), ("; (Semicolon)", ";"), ("| (Pipe)", "|")]
ENCODINGS = ["utf-8", "utf-8-sig", "latin-1", "cp1252"]


class CsvPreviewWidget(QWidget):
    """Disk-bounded paginated CSV preview table with adjustable parsing settings."""

    settings_changed = Signal(object)  # emits CsvSettings
    preview_loaded = Signal(object)    # emits CsvPreviewPage

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self._path: Optional[str] = None
        self._page = 0
        self._page_size = 50
        self._last_page: Optional[CsvPreviewPage] = None

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)

        # Settings bar
        ctrl1 = QHBoxLayout()
        ctrl1.addWidget(QLabel("Delimiter:"))
        self.delim_combo = QComboBox()
        for lbl, val in DELIMITERS:
            self.delim_combo.addItem(lbl, val)
        self.delim_combo.currentIndexChanged.connect(self._on_settings_edited)
        ctrl1.addWidget(self.delim_combo)

        ctrl1.addWidget(QLabel("Encoding:"))
        self.enc_combo = QComboBox()
        for enc in ENCODINGS:
            self.enc_combo.addItem(enc, enc)
        self.enc_combo.currentIndexChanged.connect(self._on_settings_edited)
        ctrl1.addWidget(self.enc_combo)

        ctrl1.addWidget(QLabel("Header Row (0-based):"))
        self.header_spin = QSpinBox()
        self.header_spin.setRange(0, 100)
        self.header_spin.valueChanged.connect(self._on_settings_edited)
        ctrl1.addWidget(self.header_spin)

        ctrl1.addStretch(1)
        self.info_label = QLabel("No CSV loaded.")
        ctrl1.addWidget(self.info_label)
        layout.addLayout(ctrl1)

        # Search / filter + pagination bar
        ctrl2 = QHBoxLayout()
        self.col_search = QLineEdit()
        self.col_search.setPlaceholderText("Search columns...")
        self.col_search.returnPressed.connect(self.refresh_preview)
        ctrl2.addWidget(self.col_search)

        self.row_filter = QLineEdit()
        self.row_filter.setPlaceholderText("Filter rows (substring)...")
        self.row_filter.returnPressed.connect(self._reset_and_refresh)
        ctrl2.addWidget(self.row_filter)

        self.apply_btn = QPushButton("Apply Filter")
        self.apply_btn.clicked.connect(self._reset_and_refresh)
        ctrl2.addWidget(self.apply_btn)

        self.prev_btn = QPushButton("Prev")
        self.prev_btn.clicked.connect(self._prev_page)
        ctrl2.addWidget(self.prev_btn)

        self.page_label = QLabel("Page 1")
        ctrl2.addWidget(self.page_label)

        self.next_btn = QPushButton("Next")
        self.next_btn.clicked.connect(self._next_page)
        ctrl2.addWidget(self.next_btn)
        layout.addLayout(ctrl2)

        self.table = QTableWidget()
        self.table.setAlternatingRowColors(True)
        self.table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        layout.addWidget(self.table, stretch=1)

    def current_settings(self) -> CsvSettings:
        return CsvSettings(
            delimiter=str(self.delim_combo.currentData() or ","),
            encoding=str(self.enc_combo.currentData() or "utf-8"),
            header_row=int(self.header_spin.value()),
        )

    def set_settings(self, settings: CsvSettings) -> None:
        self.delim_combo.blockSignals(True)
        self.enc_combo.blockSignals(True)
        self.header_spin.blockSignals(True)
        for i in range(self.delim_combo.count()):
            if self.delim_combo.itemData(i) == settings.delimiter:
                self.delim_combo.setCurrentIndex(i)
                break
        for i in range(self.enc_combo.count()):
            if self.enc_combo.itemData(i) == settings.encoding:
                self.enc_combo.setCurrentIndex(i)
                break
        self.header_spin.setValue(int(settings.header_row))
        self.delim_combo.blockSignals(False)
        self.enc_combo.blockSignals(False)
        self.header_spin.blockSignals(False)

    def load_file(self, path: str, settings: Optional[CsvSettings] = None, auto_detect: bool = False) -> Optional[CsvPreviewPage]:
        self._path = path
        self._page = 0
        if auto_detect and settings is None:
            detected = detect_csv_settings(path)
            self.set_settings(detected)
        elif settings is not None:
            self.set_settings(settings)
        return self.refresh_preview()

    def _on_settings_edited(self) -> None:
        self._page = 0
        self.settings_changed.emit(self.current_settings())
        self.refresh_preview()

    def _reset_and_refresh(self) -> None:
        self._page = 0
        self.refresh_preview()

    def _prev_page(self) -> None:
        if self._page > 0:
            self._page -= 1
            self.refresh_preview()

    def _next_page(self) -> None:
        if self._last_page and self._last_page.has_more:
            self._page += 1
            self.refresh_preview()

    def refresh_preview(self) -> Optional[CsvPreviewPage]:
        if not self._path or not Path(self._path).exists():
            return None
        page_data = preview_csv_page(
            self._path,
            settings=self.current_settings(),
            page=self._page,
            page_size=self._page_size,
            column_search=self.col_search.text(),
            row_filter=self.row_filter.text(),
        )
        self._last_page = page_data

        cols = page_data.visible_columns
        rows = page_data.rows
        self.table.clear()
        self.table.setColumnCount(len(cols))
        self.table.setRowCount(len(rows))
        self.table.setHorizontalHeaderLabels(cols)
        for r_i, row in enumerate(rows):
            for c_i, val in enumerate(row):
                self.table.setItem(r_i, c_i, QTableWidgetItem(val))

        est = f"~{page_data.estimated_total_rows:,}" if page_data.estimated_total_rows is not None else "?"
        self.info_label.setText(
            f"{Path(self._path).name} | {len(page_data.headers)} cols ({len(cols)} shown) | Est. rows: {est}"
        )
        self.page_label.setText(f"Page {self._page + 1}")
        self.prev_btn.setEnabled(self._page > 0)
        self.next_btn.setEnabled(page_data.has_more)
        self.preview_loaded.emit(page_data)
        return page_data
