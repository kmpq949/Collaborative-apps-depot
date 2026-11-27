"""Streaming, bounded-memory CSV-to-Parquet ingestion with source provenance and atomic publishing."""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

import numpy as np
import pyarrow as pa
import pyarrow.csv as pacsv
import pyarrow.parquet as pq

from hci_profiler.core.csv_preview import file_fast_fingerprint
from hci_profiler.core.models import ColumnMapping, FeatureMetadata, MeasurementFileEntry
from hci_profiler.core.presets import extract_feature_metadata
from hci_profiler.core.units import normalize_well, well_from_row_col
from hci_profiler.core.workspace import ProjectWorkspace, atomic_publish_file, utc_now_iso


class IngestCancelledError(RuntimeError):
    """Raised when ingestion is cooperatively cancelled before publishing."""


class IngestValidationError(ValueError):
    """Raised when required mapping or plate assignment rules are violated."""


@dataclass
class IngestResult:
    parquet_path: str
    total_rows: int
    feature_count: int
    file_count: int
    plates: list[str]
    elapsed_seconds: float
    from_cache: bool
    feature_metadata: list[FeatureMetadata]


def _array_to_str_list(arr: pa.Array) -> list[Optional[str]]:
    out: list[Optional[str]] = []
    for v in arr.to_pylist():
        if v is None:
            out.append(None)
        else:
            s = str(v).strip()
            out.append(s if s else None)
    return out


def _array_to_float64(arr: pa.Array) -> pa.Array:
    """Safely cast any Arrow numeric or string column to float64 with non-parseable entries becoming null."""
    if pa.types.is_floating(arr.type) or pa.types.is_integer(arr.type):
        return arr.cast(pa.float64(), safe=False)
    # String / dictionary fallback
    py_vals = arr.to_pylist()
    out = np.full(len(py_vals), np.nan, dtype=np.float64)
    for i, v in enumerate(py_vals):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            out[i] = float(v)
            continue
        s = str(v).strip()
        if not s or s.lower() in {"nan", "na", "n/a", "null", "none", "inf", "-inf"}:
            continue
        try:
            out[i] = float(s)
        except ValueError:
            pass
    mask = np.isnan(out)
    return pa.array(out, mask=mask, type=pa.float64())


def _inspect_csv_headers(entry: MeasurementFileEntry) -> list[str]:
    import csv

    p = Path(entry.path)
    with p.open("r", encoding=entry.csv_settings.encoding, errors="replace", newline="") as fh:
        for _ in range(max(0, entry.csv_settings.header_row)):
            fh.readline()
        reader = csv.reader(
            fh,
            delimiter=entry.csv_settings.delimiter,
            quotechar=entry.csv_settings.quotechar,
        )
        headers = next(reader, [])
    if headers and headers[0].startswith("\ufeff"):
        headers[0] = headers[0].lstrip("\ufeff")
    return headers


def validate_ingest_inputs(
    entries: list[MeasurementFileEntry],
    mapping: ColumnMapping,
) -> tuple[list[str], list[FeatureMetadata]]:
    """Validate file existence, well columns, and explicit plate assignment before streaming starts."""
    if not entries:
        raise IngestValidationError("At least one measurement CSV file must be selected.")

    has_well_spec = bool(mapping.well) or (bool(mapping.row) and bool(mapping.column))
    if not has_well_spec:
        raise IngestValidationError(
            "Column mapping must specify either a Well column or both Row and Column columns."
        )

    union_feature_headers: list[str] = []
    seen_features: set[str] = set()

    for entry in entries:
        p = Path(entry.path)
        if not p.exists():
            raise IngestValidationError(f"Measurement file does not exist: {entry.path}")
        headers = _inspect_csv_headers(entry)
        header_set = set(headers)

        if mapping.well and mapping.well not in header_set:
            raise IngestValidationError(
                f"Mapped well column {mapping.well!r} not found in {p.name}."
            )
        if not mapping.well:
            if mapping.row not in header_set or mapping.column not in header_set:
                raise IngestValidationError(
                    f"Mapped row/column ({mapping.row!r}, {mapping.column!r}) not found in {p.name}."
                )

        # Require explicit plate assignment if measurement file has no plate_id column
        has_plate_col = bool(mapping.plate_id and mapping.plate_id in header_set)
        if not has_plate_col:
            if not entry.assigned_plate_id or not entry.assigned_plate_id.strip():
                raise IngestValidationError(
                    f"Measurement file {p.name!r} has no mapped plate ID column; "
                    "an explicit plate ID assignment is required before import."
                )

        if mapping.feature_columns:
            for col in mapping.feature_columns:
                if col in header_set and col not in seen_features:
                    seen_features.add(col)
                    union_feature_headers.append(col)
        else:
            reserved = {
                c
                for c in [
                    mapping.plate_id,
                    mapping.well,
                    mapping.row,
                    mapping.column,
                    mapping.field_id,
                    mapping.object_id,
                    mapping.time_point,
                    mapping.population,
                    mapping.parent_organoid_id,
                    *mapping.metadata_columns,
                ]
                if c
            }
            for h in headers:
                if h not in reserved and h not in seen_features:
                    seen_features.add(h)
                    union_feature_headers.append(h)

    if not union_feature_headers:
        raise IngestValidationError("No numeric feature columns were mapped or detected.")

    feat_meta = extract_feature_metadata(union_feature_headers)
    return union_feature_headers, feat_meta


def ingest_measurement_csvs(
    workspace: ProjectWorkspace,
    force: bool = False,
    block_size_bytes: int = 16 * 1024 * 1024,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> IngestResult:
    """Stream one or more potentially >1 GB measurement CSVs into a single atomic Parquet cache.

    Source CSVs are opened strictly read-only. If cancelled or errored, staging files are deleted
    and any previously published cache remains intact so the project can still be reopened.
    """
    t0 = time.perf_counter()
    entries = workspace.config.measurement_files
    mapping = workspace.config.column_mapping

    # Refresh fast fingerprints on entries
    for entry in entries:
        size, mtime_ns, fp = file_fast_fingerprint(entry.path)
        entry.file_size_bytes = size
        entry.mtime_ns = mtime_ns
        entry.sha256_prefix = fp

    if not force and workspace.is_raw_cache_valid():
        state = workspace.load_cache_state()
        feat_meta = workspace.load_feature_metadata()
        if progress_cb:
            progress_cb(1.0, "Loaded unchanged raw Parquet cache.")
        return IngestResult(
            parquet_path=str(workspace.raw_objects_parquet),
            total_rows=int(state.get("total_rows", 0)),
            feature_count=len(feat_meta),
            file_count=len(entries),
            plates=list(state.get("plates", [])),
            elapsed_seconds=time.perf_counter() - t0,
            from_cache=True,
            feature_metadata=feat_meta,
        )

    feature_headers, feature_metadata = validate_ingest_inputs(entries, mapping)
    orig_to_sanitized = {fm.original_header: fm.sanitized_name for fm in feature_metadata}

    # Preserve extra metadata columns with deterministic prefix
    meta_cols_clean: list[tuple[str, str]] = []
    used_meta_names: set[str] = set()
    for mc in mapping.metadata_columns:
        san = "".join(ch if ch.isalnum() or ch == "_" else "_" for ch in mc.strip()).strip("_").lower() or "meta"
        cand = f"__meta_{san}"
        idx = 2
        while cand in used_meta_names:
            cand = f"__meta_{san}_{idx}"
            idx += 1
        used_meta_names.add(cand)
        meta_cols_clean.append((mc, cand))

    # Build target Arrow schema
    schema_fields: list[pa.Field] = [
        pa.field("__source_file_id", pa.string()),
        pa.field("__source_file", pa.string()),
        pa.field("__source_row_number", pa.int64()),
        pa.field("__plate_id", pa.string()),
        pa.field("__well_raw", pa.string()),
        pa.field("__well", pa.string()),
        pa.field("__field_id", pa.string()),
        pa.field("__object_id", pa.string()),
        pa.field("__time_point", pa.string()),
        pa.field("__population", pa.string()),
        pa.field("__parent_organoid_id", pa.string()),
    ]
    for _, clean_mc in meta_cols_clean:
        schema_fields.append(pa.field(clean_mc, pa.string()))
    for fm in feature_metadata:
        schema_fields.append(pa.field(fm.sanitized_name, pa.float64()))
    target_schema = pa.schema(schema_fields)

    staging_parquet = workspace.new_staging_path(".parquet")
    total_bytes = sum(max(1, e.file_size_bytes) for e in entries)
    processed_bytes_before_file = 0
    total_rows = 0
    observed_plates: set[str] = set()

    writer: Optional[pq.ParquetWriter] = None
    try:
        writer = pq.ParquetWriter(
            str(staging_parquet),
            schema=target_schema,
            compression="snappy",
            use_dictionary=True,
        )

        for file_idx, entry in enumerate(entries):
            if cancel_check and cancel_check():
                raise IngestCancelledError("Ingestion cancelled before starting next file.")

            file_path = Path(entry.path)
            csv_headers = _inspect_csv_headers(entry)
            csv_header_set = set(csv_headers)

            # Determine column subset to read from this CSV
            needed_cols: list[str] = []
            for c in [
                mapping.plate_id,
                mapping.well,
                mapping.row,
                mapping.column,
                mapping.field_id,
                mapping.object_id,
                mapping.time_point,
                mapping.population,
                mapping.parent_organoid_id,
            ]:
                if c and c in csv_header_set and c not in needed_cols:
                    needed_cols.append(c)
            for orig_mc, _ in meta_cols_clean:
                if orig_mc in csv_header_set and orig_mc not in needed_cols:
                    needed_cols.append(orig_mc)
            for fh in feature_headers:
                if fh in csv_header_set and fh not in needed_cols:
                    needed_cols.append(fh)

            # Read CSV in bounded streaming chunks via PyArrow
            # Keep identifier columns as string so values like '01' or 'A01' are never coerced
            id_cols = {
                c
                for c in [
                    mapping.plate_id,
                    mapping.well,
                    mapping.row,
                    mapping.column,
                    mapping.field_id,
                    mapping.object_id,
                    mapping.time_point,
                    mapping.population,
                    mapping.parent_organoid_id,
                    *(orig for orig, _ in meta_cols_clean),
                ]
                if c and c in csv_header_set
            }
            col_types = {c: pa.string() for c in id_cols}

            read_opts = pacsv.ReadOptions(
                block_size=block_size_bytes,
                skip_rows=max(0, entry.csv_settings.header_row),
                encoding=entry.csv_settings.encoding,
                autogenerate_column_names=False,
            )
            parse_opts = pacsv.ParseOptions(
                delimiter=entry.csv_settings.delimiter,
                quote_char=entry.csv_settings.quotechar if entry.csv_settings.quotechar else False,
            )
            convert_opts = pacsv.ConvertOptions(
                include_columns=needed_cols,
                column_types=col_types,
                null_values=["", "NA", "N/A", "NaN", "nan", "NULL", "null", "None", "none"],
                strings_can_be_null=True,
                quoted_strings_can_be_null=True,
            )

            # Handle UTF-8 BOM on first column name if PyArrow preserves it
            row_offset_in_file = 0
            approx_bytes_in_file = 0

            with open(file_path, "rb") as raw_fh:
                # Skip UTF-8 BOM if present at byte 0
                bom = raw_fh.read(3)
                if bom != b"\xef\xbb\xbf":
                    raw_fh.seek(0)

                stream_reader = pacsv.open_csv(
                    raw_fh,
                    read_options=read_opts,
                    parse_options=parse_opts,
                    convert_options=convert_opts,
                )

                for batch in stream_reader:
                    if cancel_check and cancel_check():
                        raise IngestCancelledError("Ingestion cancelled by user.")

                    n = batch.num_rows
                    if n == 0:
                        continue

                    col_map = {name: batch.column(i) for i, name in enumerate(batch.schema.names)}

                    # Source provenance
                    file_id_arr = pa.array([entry.file_id] * n, type=pa.string())
                    file_name_arr = pa.array([file_path.name] * n, type=pa.string())
                    row_nums = np.arange(row_offset_in_file + 1, row_offset_in_file + n + 1, dtype=np.int64)
                    row_num_arr = pa.array(row_nums, type=pa.int64())

                    # Plate ID
                    if mapping.plate_id and mapping.plate_id in col_map:
                        plates_list = _array_to_str_list(col_map[mapping.plate_id])
                        fallback_plate = entry.assigned_plate_id.strip() if entry.assigned_plate_id else None
                        plates_resolved = [p if p is not None else fallback_plate for p in plates_list]
                    else:
                        plates_resolved = [entry.assigned_plate_id.strip()] * n
                    for p_val in plates_resolved:
                        if p_val is not None:
                            observed_plates.add(p_val)
                    plate_arr = pa.array(plates_resolved, type=pa.string())

                    # Well normalization
                    if mapping.well and mapping.well in col_map:
                        raw_wells = _array_to_str_list(col_map[mapping.well])
                        norm_wells = [normalize_well(w) for w in raw_wells]
                    else:
                        rows_list = _array_to_str_list(col_map[mapping.row])
                        cols_list = _array_to_str_list(col_map[mapping.column])
                        raw_wells = [
                            f"R{r}C{c}" if (r is not None and c is not None) else None
                            for r, c in zip(rows_list, cols_list)
                        ]
                        norm_wells = [well_from_row_col(r, c) for r, c in zip(rows_list, cols_list)]

                    well_raw_arr = pa.array(raw_wells, type=pa.string())
                    well_arr = pa.array(norm_wells, type=pa.string())

                    def _opt_str_col(mapped_name: Optional[str], default_seq: bool = False) -> pa.Array:
                        if mapped_name and mapped_name in col_map:
                            return pa.array(_array_to_str_list(col_map[mapped_name]), type=pa.string())
                        if default_seq:
                            return pa.array([str(r) for r in row_nums], type=pa.string())
                        return pa.nulls(n, type=pa.string())

                    field_arr = _opt_str_col(mapping.field_id)
                    obj_arr = _opt_str_col(mapping.object_id, default_seq=True)
                    tp_arr = _opt_str_col(mapping.time_point)
                    pop_arr = _opt_str_col(mapping.population)
                    org_arr = _opt_str_col(mapping.parent_organoid_id)

                    arrays: list[pa.Array] = [
                        file_id_arr,
                        file_name_arr,
                        row_num_arr,
                        plate_arr,
                        well_raw_arr,
                        well_arr,
                        field_arr,
                        obj_arr,
                        tp_arr,
                        pop_arr,
                        org_arr,
                    ]

                    for orig_mc, _ in meta_cols_clean:
                        if orig_mc in col_map:
                            arrays.append(pa.array(_array_to_str_list(col_map[orig_mc]), type=pa.string()))
                        else:
                            arrays.append(pa.nulls(n, type=pa.string()))

                    for fm in feature_metadata:
                        orig = fm.original_header
                        if orig in col_map:
                            arrays.append(_array_to_float64(col_map[orig]))
                        else:
                            arrays.append(pa.nulls(n, type=pa.float64()))

                    out_batch = pa.RecordBatch.from_arrays(arrays, schema=target_schema)
                    writer.write_batch(out_batch)

                    row_offset_in_file += n
                    total_rows += n
                    approx_bytes_in_file = min(entry.file_size_bytes, raw_fh.tell())
                    frac = min(0.99, (processed_bytes_before_file + approx_bytes_in_file) / total_bytes)
                    if progress_cb:
                        progress_cb(
                            frac,
                            f"Importing {file_path.name} ({file_idx + 1}/{len(entries)}): {total_rows:,} objects...",
                        )

            processed_bytes_before_file += entry.file_size_bytes

        writer.close()
        writer = None

        if cancel_check and cancel_check():
            raise IngestCancelledError("Ingestion cancelled prior to atomic cache publish.")

        # Atomically publish Parquet cache and state only after complete success
        atomic_publish_file(staging_parquet, workspace.raw_objects_parquet)
        workspace.save_feature_metadata(feature_metadata)
        workspace.save_cache_state(
            {
                "ingest_signature": workspace.compute_ingest_signature(),
                "total_rows": total_rows,
                "feature_count": len(feature_metadata),
                "plates": sorted(observed_plates),
                "published_at": utc_now_iso(),
                "orig_to_sanitized": orig_to_sanitized,
                "meta_columns": meta_cols_clean,
            }
        )
        workspace.save_config()

        if progress_cb:
            progress_cb(1.0, f"Imported {total_rows:,} objects across {len(observed_plates)} plate(s).")

        return IngestResult(
            parquet_path=str(workspace.raw_objects_parquet),
            total_rows=total_rows,
            feature_count=len(feature_metadata),
            file_count=len(entries),
            plates=sorted(observed_plates),
            elapsed_seconds=time.perf_counter() - t0,
            from_cache=False,
            feature_metadata=feature_metadata,
        )
    except Exception:
        if writer is not None:
            try:
                writer.close()
            except Exception:
                pass
        if staging_parquet.exists():
            staging_parquet.unlink(missing_ok=True)
        raise
