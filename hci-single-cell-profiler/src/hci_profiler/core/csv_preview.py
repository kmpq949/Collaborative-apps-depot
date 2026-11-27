"""Streaming/bounded CSV preview with pagination, column search, row filtering, and cancellation."""

from __future__ import annotations

import csv
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

from hci_profiler.core.models import CsvSettings


@dataclass
class CsvPreviewPage:
    path: str
    headers: list[str]
    visible_columns: list[str]
    rows: list[list[str]]
    page: int
    page_size: int
    has_more: bool
    scanned_rows: int
    estimated_total_rows: Optional[int]
    numeric_columns: set[str]
    cancelled: bool = False


def estimate_csv_row_count(path: str | Path, sample_bytes: int = 262144) -> Optional[int]:
    """Quickly estimate total row count from file size and average line length in a 256 KB head sample."""
    p = Path(path)
    if not p.exists():
        return None
    size = p.stat().st_size
    if size == 0:
        return 0
    with p.open("rb") as fh:
        chunk = fh.read(sample_bytes)
    newlines = chunk.count(b"\n")
    if newlines == 0:
        return 1
    if len(chunk) < sample_bytes:
        return max(0, newlines - 1)
    avg_line_len = len(chunk) / newlines
    return max(1, int(size / avg_line_len) - 1)


def detect_csv_settings(path: str | Path, encoding: str = "utf-8") -> CsvSettings:
    """Detect likely delimiter (comma, tab, semicolon) from the first few lines without reading the whole file."""
    p = Path(path)
    with p.open("r", encoding=encoding, errors="replace", newline="") as fh:
        sample_lines = []
        for _ in range(10):
            line = fh.readline()
            if not line:
                break
            sample_lines.append(line)
    sample = "".join(sample_lines)
    if not sample.strip():
        return CsvSettings(delimiter=",", encoding=encoding, header_row=0)
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",\t;|")
        delim = dialect.delimiter
    except csv.Error:
        counts = {d: sample.count(d) for d in [",", "\t", ";", "|"]}
        delim = max(counts, key=counts.get)
        if counts[delim] == 0:
            delim = ","
    return CsvSettings(delimiter=delim, encoding=encoding, header_row=0)


def _is_numeric_str(val: str) -> bool:
    s = val.strip()
    if not s or s.lower() in {"nan", "na", "n/a", "null", "none", ""}:
        return True  # Missing values don't disqualify a numeric column
    try:
        float(s)
        return True
    except ValueError:
        return False


def preview_csv_page(
    path: str | Path,
    settings: CsvSettings,
    page: int = 0,
    page_size: int = 100,
    column_search: str = "",
    row_filter: str = "",
    max_scan_rows: int = 100_000,
    cancel_check: Optional[Callable[[], bool]] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> CsvPreviewPage:
    """Read a bounded paginated slice of a CSV file without loading the file into memory.

    Supports custom delimiter, encoding, header_row offset, column search, case-insensitive row filter,
    and cooperative cancellation.
    """
    p = Path(path)
    est_rows = estimate_csv_row_count(p)
    col_q = column_search.strip().lower()
    row_q = row_filter.strip().lower()

    target_start = max(0, page) * max(1, page_size)
    target_end = target_start + max(1, page_size)

    headers: list[str] = []
    visible_indices: list[int] = []
    visible_columns: list[str] = []
    matched_rows: list[list[str]] = []
    matched_count = 0
    scanned_rows = 0
    has_more = False
    cancelled = False

    # Track numeric column inference on the first 200 non-header rows
    col_non_empty: list[int] = []
    col_numeric_ok: list[bool] = []

    with p.open("r", encoding=settings.encoding, errors="replace", newline="") as fh:
        # Skip lines before header_row
        for _ in range(max(0, settings.header_row)):
            if not fh.readline():
                break
        reader = csv.reader(fh, delimiter=settings.delimiter, quotechar=settings.quotechar)
        try:
            headers = next(reader)
        except StopIteration:
            return CsvPreviewPage(
                path=str(p),
                headers=[],
                visible_columns=[],
                rows=[],
                page=page,
                page_size=page_size,
                has_more=False,
                scanned_rows=0,
                estimated_total_rows=0,
                numeric_columns=set(),
            )

        # Strip UTF-8 BOM if present on first header
        if headers and headers[0].startswith("\ufeff"):
            headers[0] = headers[0].lstrip("\ufeff")

        col_non_empty = [0] * len(headers)
        col_numeric_ok = [True] * len(headers)

        if col_q:
            visible_indices = [i for i, h in enumerate(headers) if col_q in h.lower()]
        else:
            visible_indices = list(range(len(headers)))
        visible_columns = [headers[i] for i in visible_indices]

        for row in reader:
            scanned_rows += 1
            if cancel_check and scanned_rows % 2000 == 0 and cancel_check():
                cancelled = True
                break
            if progress_cb and scanned_rows % 5000 == 0:
                progress_cb(scanned_rows, f"Scanned {scanned_rows:,} rows...")

            # Pad or truncate ragged rows safely
            if len(row) < len(headers):
                row = row + [""] * (len(headers) - len(row))

            if scanned_rows <= 200:
                for idx in range(len(headers)):
                    val = row[idx].strip()
                    if val and val.lower() not in {"nan", "na", "n/a", "null", "none"}:
                        col_non_empty[idx] += 1
                        if col_numeric_ok[idx] and not _is_numeric_str(val):
                            col_numeric_ok[idx] = False

            if row_q:
                if not any(row_q in row[i].lower() for i in visible_indices):
                    if scanned_rows >= max_scan_rows:
                        has_more = True
                        break
                    continue

            if target_start <= matched_count < target_end:
                matched_rows.append([row[i] for i in visible_indices])
            matched_count += 1

            if matched_count > target_end:
                has_more = True
                break
            if scanned_rows >= max_scan_rows:
                has_more = True
                break

    numeric_cols = {
        headers[i] for i in range(len(headers)) if col_non_empty[i] > 0 and col_numeric_ok[i]
    }

    return CsvPreviewPage(
        path=str(p),
        headers=headers,
        visible_columns=visible_columns,
        rows=matched_rows,
        page=page,
        page_size=page_size,
        has_more=has_more,
        scanned_rows=scanned_rows,
        estimated_total_rows=est_rows,
        numeric_columns=numeric_cols,
        cancelled=cancelled,
    )


def file_fast_fingerprint(path: str | Path) -> tuple[int, int, str]:
    """Compute (file_size_bytes, mtime_ns, fast_sha256) from file size + first/last 1 MB without hashing multi-GB files."""
    import hashlib

    p = Path(path)
    st = os.stat(p)
    size = st.st_size
    mtime_ns = st.st_mtime_ns
    h = hashlib.sha256()
    h.update(str(size).encode("ascii"))
    chunk_size = 1024 * 1024
    with p.open("rb") as fh:
        h.update(fh.read(chunk_size))
        if size > chunk_size:
            fh.seek(max(0, size - chunk_size))
            h.update(fh.read(chunk_size))
    return size, mtime_ns, h.hexdigest()[:24]
