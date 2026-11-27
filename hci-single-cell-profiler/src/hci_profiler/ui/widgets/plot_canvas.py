"""Embedded Matplotlib plot canvas with toolbar and interactive rectangle selection for cell tracing."""

from __future__ import annotations

from typing import Optional

from matplotlib.backends.backend_qtagg import FigureCanvasQTAgg, NavigationToolbar2QT
from matplotlib.figure import Figure
from matplotlib.widgets import RectangleSelector
from PySide6.QtCore import Signal
from PySide6.QtWidgets import QVBoxLayout, QWidget


class PlotCanvas(QWidget):
    """Qt wrapper around a Matplotlib Figure with optional rectangular box selection."""

    box_selected = Signal(float, float, float, float)  # xmin, xmax, ymin, ymax

    def __init__(self, figsize: tuple[float, float] = (6.5, 4.5), enable_selector: bool = False, parent: Optional[QWidget] = None):
        super().__init__(parent)
        self.figure = Figure(figsize=figsize, dpi=100)
        self.canvas = FigureCanvasQTAgg(self.figure)
        self.toolbar = NavigationToolbar2QT(self.canvas, self)
        self._selector: Optional[RectangleSelector] = None
        self._enable_selector = enable_selector

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.toolbar)
        layout.addWidget(self.canvas, stretch=1)

    def clear(self) -> None:
        self._selector = None
        self.figure.clear()

    def attach_box_selector(self, ax) -> None:
        if not self._enable_selector:
            return

        def _on_select(eclick, erelease):
            if eclick.xdata is None or erelease.xdata is None or eclick.ydata is None or erelease.ydata is None:
                return
            x0, x1 = sorted([float(eclick.xdata), float(erelease.xdata)])
            y0, y1 = sorted([float(eclick.ydata), float(erelease.ydata)])
            self.box_selected.emit(x0, x1, y0, y1)

        self._selector = RectangleSelector(
            ax,
            _on_select,
            useblit=True,
            button=[1],
            minspanx=0.01,
            minspany=0.01,
            spancoords="data",
            interactive=True,
        )

    def draw(self) -> None:
        self.canvas.draw_idle()
