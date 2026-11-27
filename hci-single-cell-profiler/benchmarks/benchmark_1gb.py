"""Benchmark HCI Single-Cell Profiler on a generated >1 GB single-cell CSV.

Measures and records:
- Actual CSV file size, row count, feature count
- Hardware specs (CPU, RAM)
- Streaming Parquet import time, peak process tree RAM (RSS), and cache size
- Disk-backed DuckDB query latency (well pagination, QC aggregation, well count)
- Responsiveness of CSV preview browsing DURING an isolated background import job
- Safe cancellation of a background re-import leaving the existing project intact and reopenable
"""

from __future__ import annotations

import json
import os
import platform
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
import psutil

from hci_profiler.core.csv_preview import preview_csv_page
from hci_profiler.core.ingest import ingest_measurement_csvs
from hci_profiler.core.jobs import IsolatedBackgroundJob, job_ingest_measurement_csvs
from hci_profiler.core.models import CsvSettings, MeasurementFileEntry
from hci_profiler.core.presets import suggest_mapping_for_headers
from hci_profiler.core.units import row_index_to_letter
from hci_profiler.core.workspace import ProjectWorkspace


def generate_large_csv(target_path: Path, target_size_gb: float = 1.05, n_features: int = 32, seed: int = 42) -> dict[str, Any]:
    """Stream-generate a realistic single-cell CSV larger than target_size_gb without high memory use."""
    target_bytes = int(target_size_gb * (1024 ** 3))
    headers = ["Plate Name", "Well Name", "FOV", "Object ID"] + [f"Feature_{i:02d} [AU]" for i in range(1, n_features + 1)]
    rng = np.random.default_rng(seed)

    wells_384 = [f"{row_index_to_letter(r)}{c:02d}" for r in range(16) for c in range(1, 25)]
    chunk_rows = 25_000
    total_rows = 0
    t0 = time.perf_counter()

    with target_path.open("w", encoding="utf-8", newline="") as fh:
        fh.write(",".join(headers) + "\n")
        while fh.tell() < target_bytes:
            # Generate numeric matrix chunk and format quickly
            vals = rng.normal(100.0, 25.0, size=(chunk_rows, n_features))
            well_idx = rng.integers(0, len(wells_384), size=chunk_rows)
            fovs = rng.integers(1, 10, size=chunk_rows)
            lines = []
            for i in range(chunk_rows):
                oid = total_rows + i + 1
                num_str = ",".join(f"{v:.3f}" for v in vals[i])
                lines.append(f"PLATE_BIG_1,{wells_384[well_idx[i]]},FOV_{fovs[i]},{oid},{num_str}\n")
            fh.writelines(lines)
            total_rows += chunk_rows

    size_bytes = target_path.stat().st_size
    return {
        "path": str(target_path),
        "size_bytes": size_bytes,
        "size_gb": round(size_bytes / (1024 ** 3), 4),
        "rows": total_rows,
        "features": n_features,
        "generation_seconds": round(time.perf_counter() - t0, 2),
    }


def _sample_tree_rss_mb(pid: int) -> float:
    try:
        proc = psutil.Process(pid)
        total = proc.memory_info().rss
        for child in proc.children(recursive=True):
            try:
                total += child.memory_info().rss
            except psutil.Error:
                pass
        return total / (1024 * 1024)
    except psutil.Error:
        return 0.0


def run_benchmark(target_size_gb: float = 1.05, n_features: int = 32, keep_files: bool = False) -> dict[str, Any]:
    """Execute the full >1 GB benchmark and return structured metrics."""
    tmp_ctx = None if keep_files else tempfile.TemporaryDirectory(prefix="hci_bench_1gb_")
    base_dir = Path("benchmark_1gb_work").resolve() if keep_files else Path(tmp_ctx.name)
    base_dir.mkdir(parents=True, exist_ok=True)

    try:
        csv_path = base_dir / "synthetic_large_single_cell.csv"
        ws_dir = base_dir / "workspace"

        print(f"[1/5] Generating >{target_size_gb:.2f} GB single-cell CSV ({n_features} features)...")
        gen_info = generate_large_csv(csv_path, target_size_gb=target_size_gb, n_features=n_features)
        print(f"      Generated {gen_info['size_gb']:.3f} GB ({gen_info['rows']:,} rows) in {gen_info['generation_seconds']}s")

        ws = ProjectWorkspace(ws_dir)
        ws.config.project_name = "1GB Benchmark Project"
        ws.config.measurement_files = [
            MeasurementFileEntry(
                file_id="big_1",
                path=str(csv_path),
                csv_settings=CsvSettings(delimiter=",", encoding="utf-8", header_row=0),
            )
        ]
        page0 = preview_csv_page(csv_path, CsvSettings(), page=0, page_size=20)
        ws.config.column_mapping = suggest_mapping_for_headers(
            page0.headers,
            preset_name="ImageXpress IN Carta (Provisional)",
            numeric_columns=page0.numeric_columns,
        )
        ws.save_config()

        # 2. Run isolated background import while concurrently browsing CSV pages & measuring peak RSS
        print("[2/5] Running isolated background CSV -> Parquet import + concurrent CSV browsing test...")
        peak_rss_mb = _sample_tree_rss_mb(os.getpid())
        stop_mon = threading.Event()

        def _monitor_ram() -> None:
            nonlocal peak_rss_mb
            while not stop_mon.is_set():
                peak_rss_mb = max(peak_rss_mb, _sample_tree_rss_mb(os.getpid()))
                time.sleep(0.1)

        mon_thread = threading.Thread(target=_monitor_ram, daemon=True)
        mon_thread.start()

        t_imp = time.perf_counter()
        job = IsolatedBackgroundJob(target=job_ingest_measurement_csvs, args=(str(ws.root), True))
        job.start()

        browse_latencies_ms: list[float] = []
        import_result = None
        import_error = None
        progress_events = 0

        while job.is_alive() or import_result is None:
            events = job.poll_events()
            for ev in events:
                if ev.kind == "progress":
                    progress_events += 1
                elif ev.kind == "result":
                    import_result = ev.payload
                elif ev.kind == "error":
                    import_error = ev.message
            if import_result is not None or import_error is not None:
                break
            # Exercise foreground CSV preview responsiveness while background import runs!
            if len(browse_latencies_ms) < 5:
                tb = time.perf_counter()
                p = preview_csv_page(csv_path, CsvSettings(), page=len(browse_latencies_ms), page_size=50, column_search="Feature")
                browse_latencies_ms.append(round((time.perf_counter() - tb) * 1000.0, 2))
                assert len(p.rows) == 50
            time.sleep(0.1)

        job.join(timeout=5.0)
        import_elapsed = time.perf_counter() - t_imp
        stop_mon.set()
        mon_thread.join(timeout=1.0)

        if import_error:
            raise RuntimeError(f"Background import failed: {import_error}")

        cache_bytes = ws.cache_size_bytes()
        print(
            f"      Imported {import_result['total_rows']:,} rows in {import_elapsed:.2f}s | "
            f"Peak RSS: {peak_rss_mb:.1f} MB | Cache: {cache_bytes / (1024 ** 2):.1f} MB"
        )

        # 3. Query latency benchmarks directly on Parquet via DuckDB
        print("[3/5] Benchmarking disk-backed DuckDB query latency...")
        tq1 = time.perf_counter()
        cols, rows, well_total = ws.query_objects_page(plate_id="PLATE_BIG_1", well="A01", page=0, page_size=100)
        well_page_latency_ms = round((time.perf_counter() - tq1) * 1000.0, 2)

        tq2 = time.perf_counter()
        con = ws.connect_duckdb()
        pq_sql = str(ws.raw_objects_parquet).replace("'", "''")
        agg_rows = con.execute(
            f'SELECT "__well", COUNT(*) AS n, MEDIAN("feature_01_au") FROM read_parquet(\'{pq_sql}\') GROUP BY 1'
        ).fetchall()
        con.close()
        well_agg_latency_ms = round((time.perf_counter() - tq2) * 1000.0, 2)

        # 4. Verify cache reuse on reopen (no reparse!)
        print("[4/5] Verifying instant reopen from cache without reparsing...")
        t_reopen = time.perf_counter()
        ws2 = ProjectWorkspace(ws.root)
        reopen_res = ingest_measurement_csvs(ws2, force=False)
        reopen_ms = round((time.perf_counter() - t_reopen) * 1000.0, 2)
        assert reopen_res.from_cache is True

        # 5. Verify cancellation of a forced re-import leaves published cache intact & reopenable!
        print("[5/5] Verifying safe cancellation of background re-import leaves project reopenable...")
        cancel_job = IsolatedBackgroundJob(target=job_ingest_measurement_csvs, args=(str(ws.root), True))
        cancel_job.start()
        cancelled_ok = False
        t_wait = time.perf_counter()
        while time.perf_counter() - t_wait < 20.0:
            evs = cancel_job.poll_events()
            if any(e.kind == "progress" for e in evs):
                cancel_job.request_cancel()
            if any(e.kind == "cancelled" for e in evs):
                cancelled_ok = True
                break
            if not cancel_job.is_alive():
                break
            time.sleep(0.05)
        cancel_job.join(timeout=5.0)

        # Confirm project reopens cleanly with intact published Parquet cache and zero leftover staging files
        ws3 = ProjectWorkspace(ws.root)
        assert ws3.is_raw_cache_valid()
        _c, _r, intact_count = ws3.query_objects_page(plate_id="PLATE_BIG_1", well="A01", page=0, page_size=10)
        assert intact_count == well_total

        vm = psutil.virtual_memory()
        results = {
            "hardware": {
                "platform": platform.platform(),
                "processor": platform.processor() or platform.machine(),
                "cpu_count_logical": psutil.cpu_count(logical=True),
                "total_ram_gb": round(vm.total / (1024 ** 3), 2),
            },
            "dataset": gen_info,
            "import": {
                "elapsed_seconds": round(import_elapsed, 2),
                "peak_tree_rss_mb": round(peak_rss_mb, 1),
                "parquet_cache_mb": round(cache_bytes / (1024 ** 2), 2),
                "compression_ratio": round(gen_info["size_bytes"] / max(1, cache_bytes), 2),
                "progress_events_received": progress_events,
            },
            "responsiveness_and_queries": {
                "concurrent_csv_browse_latencies_ms": browse_latencies_ms,
                "max_concurrent_browse_ms": max(browse_latencies_ms) if browse_latencies_ms else None,
                "well_page_query_latency_ms": well_page_latency_ms,
                "well_a01_object_count": well_total,
                "all_384_wells_median_agg_latency_ms": well_agg_latency_ms,
                "n_wells_aggregated": len(agg_rows),
                "reopen_from_cache_latency_ms": reopen_ms,
            },
            "cancellation_safety": {
                "cancelled_cleanly": cancelled_ok,
                "cache_intact_after_cancel": ws3.is_raw_cache_valid() and intact_count == well_total,
                "staging_files_remaining": len(list(ws3.staging_dir.iterdir())),
            },
        }
        return results
    finally:
        if tmp_ctx is not None:
            tmp_ctx.cleanup()


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Benchmark HCI Single-Cell Profiler on a >1 GB CSV.")
    parser.add_argument("--size-gb", type=float, default=1.05, help="Target CSV size in GiB (default: 1.05)")
    parser.add_argument("--features", type=int, default=32, help="Number of numeric features (default: 32)")
    parser.add_argument("--keep", action="store_true", help="Keep generated CSV & workspace after run")
    parser.add_argument("--out-json", help="Optional path to write JSON benchmark report")
    args = parser.parse_args()

    res = run_benchmark(target_size_gb=args.size_gb, n_features=args.features, keep_files=args.keep)
    print("\n=== BENCHMARK SUMMARY ===")
    print(json.dumps(res, indent=2))
    if args.out_json:
        Path(args.out_json).write_text(json.dumps(res, indent=2), encoding="utf-8")
