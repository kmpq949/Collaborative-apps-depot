"""Background job status banner with progress bar, cancellation button, and non-blocking QTimer polling."""

from __future__ import annotations

from typing import Any, Callable, Optional

from PySide6.QtCore import QTimer, Signal
from PySide6.QtWidgets import QHBoxLayout, QLabel, QProgressBar, QPushButton, QWidget

from hci_profiler.core.jobs import IsolatedBackgroundJob


class JobBanner(QWidget):
    """Manages an IsolatedBackgroundJob with live progress, status message, and safe cancellation."""

    job_succeeded = Signal(object)
    job_failed = Signal(str)
    job_cancelled = Signal(str)

    def __init__(self, parent: Optional[QWidget] = None):
        super().__init__(parent)
        layout = QHBoxLayout(self)
        layout.setContentsMargins(6, 4, 6, 4)

        self.status_label = QLabel("Idle — 100% local processing (no telemetry or uploads)")
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 100)
        self.progress_bar.setValue(0)
        self.progress_bar.setFixedWidth(220)
        self.progress_bar.setVisible(False)

        self.cancel_btn = QPushButton("Cancel Job")
        self.cancel_btn.setProperty("danger", True)
        self.cancel_btn.setVisible(False)
        self.cancel_btn.clicked.connect(self.cancel_current_job)

        layout.addWidget(self.status_label, stretch=1)
        layout.addWidget(self.progress_bar)
        layout.addWidget(self.cancel_btn)

        self._job: Optional[IsolatedBackgroundJob] = None
        self._on_done: Optional[Callable[[Any], None]] = None
        self._on_error: Optional[Callable[[str], None]] = None
        self._timer = QTimer(self)
        self._timer.setInterval(60)
        self._timer.timeout.connect(self._poll)

    def is_running(self) -> bool:
        return self._job is not None and self._job.is_alive()

    def start_job(
        self,
        target: Callable[..., Any],
        args: tuple[Any, ...] = (),
        kwargs: Optional[dict[str, Any]] = None,
        initial_message: str = "Starting background job...",
        on_done: Optional[Callable[[Any], None]] = None,
        on_error: Optional[Callable[[str], None]] = None,
    ) -> bool:
        if self.is_running():
            self.status_label.setText("Another background job is already running; cancel or wait for completion.")
            return False

        self._on_done = on_done
        self._on_error = on_error
        self._job = IsolatedBackgroundJob(target=target, args=args, kwargs=kwargs)
        self._job.start()
        self.status_label.setText(initial_message)
        self.progress_bar.setValue(0)
        self.progress_bar.setVisible(True)
        self.cancel_btn.setVisible(True)
        self._timer.start()
        return True

    def cancel_current_job(self) -> None:
        if self._job is not None:
            self.status_label.setText("Cancelling job cleanly...")
            self._job.request_cancel()

    def _poll(self) -> None:
        if self._job is None:
            self._timer.stop()
            return
        events = self._job.poll_events()
        for ev in events:
            if ev.kind == "progress":
                self.progress_bar.setValue(int(max(0.0, min(1.0, ev.progress)) * 100))
                self.status_label.setText(ev.message)
            elif ev.kind == "result":
                self._finish_ui(ev.message or "Job completed.")
                cb = self._on_done
                self._on_done = None
                self._on_error = None
                self.job_succeeded.emit(ev.payload)
                if cb:
                    cb(ev.payload)
            elif ev.kind == "cancelled":
                self._finish_ui(f"Cancelled: {ev.message}")
                self._on_done = None
                self._on_error = None
                self.job_cancelled.emit(ev.message)
            elif ev.kind == "error":
                self._finish_ui(f"Error: {ev.message}")
                err_cb = self._on_error
                self._on_done = None
                self._on_error = None
                self.job_failed.emit(ev.message)
                if err_cb:
                    err_cb(ev.message)

    def _finish_ui(self, text: str) -> None:
        self._timer.stop()
        if self._job is not None:
            self._job.join(timeout=1.0)
            self._job = None
        self.status_label.setText(text)
        self.progress_bar.setVisible(False)
        self.cancel_btn.setVisible(False)
