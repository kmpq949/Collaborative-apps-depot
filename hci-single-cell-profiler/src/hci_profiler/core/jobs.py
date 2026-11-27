"""Isolated background job runner using spawned subprocesses with progress reporting and safe cancellation."""

from __future__ import annotations

import multiprocessing as mp
import queue
import traceback
from dataclasses import dataclass
from typing import Any, Callable, Optional


@dataclass
class JobEvent:
    kind: str  # "progress", "result", "error", "cancelled"
    progress: float = 0.0
    message: str = ""
    payload: Any = None


def _worker_entry(
    fn: Callable[..., Any],
    args: tuple[Any, ...],
    kwargs: dict[str, Any],
    event_q: Any,
    cancel_evt: Any,
) -> None:
    def progress_cb(frac: float, msg: str) -> None:
        try:
            event_q.put(JobEvent(kind="progress", progress=float(frac), message=str(msg)))
        except Exception:
            pass

    def cancel_check() -> bool:
        return bool(cancel_evt.is_set())

    try:
        res = fn(*args, progress_cb=progress_cb, cancel_check=cancel_check, **kwargs)
        if cancel_evt.is_set():
            event_q.put(JobEvent(kind="cancelled", progress=0.0, message="Job cancelled."))
        else:
            event_q.put(JobEvent(kind="result", progress=1.0, message="Done.", payload=res))
    except Exception as exc:
        if cancel_evt.is_set() or "cancel" in str(exc).lower():
            event_q.put(JobEvent(kind="cancelled", progress=0.0, message=str(exc)))
        else:
            event_q.put(
                JobEvent(
                    kind="error",
                    progress=0.0,
                    message=f"{type(exc).__name__}: {exc}",
                    payload=traceback.format_exc(),
                )
            )


class IsolatedBackgroundJob:
    """Runs a compute-heavy function in an isolated spawned child process without blocking the UI thread."""

    def __init__(self, target: Callable[..., Any], args: tuple[Any, ...] = (), kwargs: Optional[dict[str, Any]] = None):
        self._ctx = mp.get_context("spawn")
        self._event_q = self._ctx.Queue()
        self._cancel_evt = self._ctx.Event()
        self._proc = self._ctx.Process(
            target=_worker_entry,
            args=(target, args, kwargs or {}, self._event_q, self._cancel_evt),
            daemon=True,
        )
        self._finished = False

    def start(self) -> None:
        self._proc.start()

    def request_cancel(self) -> None:
        """Cooperatively signal the isolated child process to cancel cleanly."""
        self._cancel_evt.set()

    def terminate(self) -> None:
        """Force terminate if cooperative cancellation does not exit promptly."""
        self._cancel_evt.set()
        if self._proc.is_alive():
            self._proc.terminate()
            self._proc.join(timeout=3.0)
        self._finished = True

    def is_alive(self) -> bool:
        return self._proc.is_alive()

    def poll_events(self) -> list[JobEvent]:
        """Drain all queued progress/completion events non-blockingly."""
        events: list[JobEvent] = []
        while True:
            try:
                ev = self._event_q.get_nowait()
                events.append(ev)
                if ev.kind in {"result", "error", "cancelled"}:
                    self._finished = True
            except queue.Empty:
                break
        if not self._finished and not self._proc.is_alive() and self._proc.exitcode is not None:
            self._finished = True
            if self._cancel_evt.is_set():
                events.append(JobEvent(kind="cancelled", message="Background job cancelled."))
            elif self._proc.exitcode != 0:
                events.append(JobEvent(kind="error", message=f"Background worker exited unexpectedly (code {self._proc.exitcode})."))
        return events

    def join(self, timeout: Optional[float] = None) -> None:
        self._proc.join(timeout=timeout)
        self._finished = True


# Top-level pickleable worker entrypoints for spawned child processes (Windows & Linux safe)
def job_ingest_measurement_csvs(
    workspace_dir: str,
    force: bool = False,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    from hci_profiler.core.ingest import ingest_measurement_csvs
    from hci_profiler.core.workspace import ProjectWorkspace

    ws = ProjectWorkspace(workspace_dir)
    res = ingest_measurement_csvs(ws, force=force, progress_cb=progress_cb, cancel_check=cancel_check)
    return {
        "parquet_path": res.parquet_path,
        "total_rows": res.total_rows,
        "feature_count": res.feature_count,
        "file_count": res.file_count,
        "plates": res.plates,
        "elapsed_seconds": res.elapsed_seconds,
        "from_cache": res.from_cache,
    }


def job_run_qc_and_normalization(
    workspace_dir: str,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    from hci_profiler.core.normalization import run_normalization
    from hci_profiler.core.qc import run_qc_report
    from hci_profiler.core.workspace import ProjectWorkspace

    ws = ProjectWorkspace(workspace_dir)
    if progress_cb:
        progress_cb(0.05, "Running disk-backed DuckDB QC queries...")
    qc_rep = run_qc_report(ws)
    if cancel_check and cancel_check():
        raise RuntimeError("Cancelled after QC.")
    norm_rep = run_normalization(
        ws,
        progress_cb=(lambda p, m: progress_cb(0.20 + 0.80 * p, m)) if progress_cb else None,
        cancel_check=cancel_check,
    )
    return {"qc_report": qc_rep, "normalization": norm_rep}


def job_run_phenotyping(
    workspace_dir: str,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    from hci_profiler.core.phenotyping import run_embedding_and_clustering
    from hci_profiler.core.workspace import ProjectWorkspace

    ws = ProjectWorkspace(workspace_dir)
    return run_embedding_and_clustering(ws, progress_cb=progress_cb, cancel_check=cancel_check)


def job_build_well_profiles(
    workspace_dir: str,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    from hci_profiler.core.profiles import build_well_profiles
    from hci_profiler.core.workspace import ProjectWorkspace

    ws = ProjectWorkspace(workspace_dir)
    if progress_cb:
        progress_cb(0.2, "Computing well-level phenotypic profiles and multivariate distances...")
    res = build_well_profiles(ws)
    if progress_cb:
        progress_cb(1.0, f"Built profiles for {res['n_wells']} wells.")
    return res
