"""Plate-map parsing (long & row-by-column grid), working-copy editing, corrected CSV export, and join validation."""

from __future__ import annotations

import csv
from pathlib import Path
from typing import Any, Optional

import pyarrow as pa
import pyarrow.parquet as pq

from hci_profiler.core.models import CsvSettings, JoinReport, PlateMapMapping
from hci_profiler.core.units import (
    canonicalize_unit,
    normalize_control_type,
    normalize_well,
    parse_concentration_value,
    to_molar,
    well_from_row_col,
)
from hci_profiler.core.workspace import ProjectWorkspace, atomic_publish_file

STANDARD_PLATEMAP_COLUMNS = [
    "plate_id",
    "well",
    "compound",
    "concentration",
    "unit",
    "concentration_molar",
    "control_type",
    "cell_model",
    "time_point",
    "replicate",
    "batch",
]


def _read_csv_rows(path: str | Path, settings: CsvSettings) -> tuple[list[str], list[list[str]]]:
    p = Path(path)
    with p.open("r", encoding=settings.encoding, errors="replace", newline="") as fh:
        for _ in range(max(0, settings.header_row)):
            fh.readline()
        reader = csv.reader(fh, delimiter=settings.delimiter, quotechar=settings.quotechar)
        headers = next(reader, [])
        if headers and headers[0].startswith("\ufeff"):
            headers[0] = headers[0].lstrip("\ufeff")
        rows = [r for r in reader if any(cell.strip() for cell in r)]
    return headers, rows


def suggest_plate_map_mapping(headers: list[str], rows: Optional[list[list[str]]] = None) -> PlateMapMapping:
    """Heuristically suggest long-format vs grid-format plate-map column mapping."""
    # Detect row-by-column grid: headers like ["", "1", "2", ..., "12"] or ["Row", "1", "2", ...]
    if len(headers) >= 13:
        numeric_cols = 0
        for h in headers[1:]:
            try:
                v = int(h.strip())
                if 1 <= v <= 24:
                    numeric_cols += 1
            except ValueError:
                pass
        if numeric_cols >= 12:
            return PlateMapMapping(format_type="grid", grid_field_name="compound")

    low = {h.strip().lower(): h for h in headers}

    def pick(cands: list[str]) -> Optional[str]:
        for c in cands:
            if c in headers:
                return c
            if c.lower() in low:
                return low[c.lower()]
        return None

    return PlateMapMapping(
        format_type="long",
        plate_id=pick(["plate_id", "Plate_ID", "Plate ID", "Plate", "PlateName", "Plate Name", "Barcode"]),
        well=pick(["well", "Well", "Well_ID", "Well ID", "WellName", "Well Name"]),
        row=pick(["row", "Row"]),
        column=pick(["column", "col", "Column", "Col"]),
        compound=pick(["compound", "Compound", "Drug", "Treatment", "Perturbation", "Agent", "Molecule"]),
        concentration=pick(["concentration", "Concentration", "Dose", "Conc", "Concentration_uM", "Dose_uM"]),
        unit=pick(["unit", "Unit", "Conc_Unit", "Concentration_Unit", "Dose_Unit", "Units"]),
        control_type=pick(["control_type", "Control_Type", "Control", "Well_Type", "Type", "Role"]),
        cell_model=pick(["cell_model", "Cell_Model", "Cell_Line", "CellLine", "Model", "Donor", "Organoid_Line"]),
        time_point=pick(["time_point", "Time_Point", "TimePoint", "Timepoint", "Time", "Time_h"]),
        replicate=pick(["replicate", "Replicate", "Bio_Rep", "Run", "Biological_Run", "Exp_ID"]),
        batch=pick(["batch", "Batch", "Run_Batch", "Plate_Batch", "Experiment"]),
    )


def parse_plate_map_files(
    paths: list[str | Path],
    settings: CsvSettings,
    mapping: PlateMapMapping,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Parse one or more long-format or row-by-column grid plate-map CSVs into standardized records.

    Returns:
      records: list of standardized well-metadata dicts (working copy)
      invalid_wells: list of {source, row_number, raw_well, reason}
      invalid_concentrations: list of {source, row_number, plate_id, well, raw_value, raw_unit, reason}
    """
    records: list[dict[str, Any]] = []
    invalid_wells: list[dict[str, Any]] = []
    invalid_concentrations: list[dict[str, Any]] = []

    if mapping.format_type == "grid":
        return _parse_grid_plate_maps(paths, settings, mapping)

    for path in paths:
        p = Path(path)
        headers, rows = _read_csv_rows(p, settings)
        idx = {h: i for i, h in enumerate(headers)}

        def get_val(row: list[str], col: Optional[str]) -> Optional[str]:
            if not col or col not in idx:
                return None
            i = idx[col]
            if i >= len(row):
                return None
            s = row[i].strip()
            return s if s else None

        for r_i, row in enumerate(rows, start=1):
            plate_id = get_val(row, mapping.plate_id) or (mapping.default_plate_id.strip() if mapping.default_plate_id else None)

            if mapping.well:
                raw_well = get_val(row, mapping.well)
                norm_well = normalize_well(raw_well)
            else:
                r_v = get_val(row, mapping.row)
                c_v = get_val(row, mapping.column)
                raw_well = f"R{r_v}C{c_v}" if (r_v or c_v) else None
                norm_well = well_from_row_col(r_v, c_v)

            if norm_well is None:
                invalid_wells.append(
                    {
                        "source": p.name,
                        "row_number": r_i,
                        "raw_well": raw_well,
                        "reason": "Could not normalize to a valid 96/384-well coordinate",
                    }
                )
                continue

            control_type = normalize_control_type(get_val(row, mapping.control_type))
            compound = get_val(row, mapping.compound)
            raw_conc = get_val(row, mapping.concentration)
            raw_unit = get_val(row, mapping.unit)

            conc_num, inline_unit, parse_err = parse_concentration_value(raw_conc)
            unit_resolved = canonicalize_unit(inline_unit or raw_unit)
            if conc_num is not None and conc_num > 0 and unit_resolved is None and mapping.default_unit:
                unit_resolved = canonicalize_unit(mapping.default_unit)

            conc_molar: Optional[float] = None
            if parse_err is not None:
                invalid_concentrations.append(
                    {
                        "source": p.name,
                        "row_number": r_i,
                        "plate_id": plate_id,
                        "well": norm_well,
                        "raw_value": raw_conc,
                        "raw_unit": raw_unit,
                        "reason": parse_err,
                    }
                )
            elif conc_num is None:
                # Preserve valid vehicle/blank/time_zero control wells with no compound dose
                if control_type in {"vehicle", "blank", "time_zero"}:
                    conc_num = 0.0
                    conc_molar = 0.0
                    unit_resolved = unit_resolved or mapping.default_unit or "uM"
                elif compound and control_type == "treatment":
                    invalid_concentrations.append(
                        {
                            "source": p.name,
                            "row_number": r_i,
                            "plate_id": plate_id,
                            "well": norm_well,
                            "raw_value": raw_conc,
                            "raw_unit": raw_unit,
                            "reason": "Treatment well with compound has missing concentration",
                        }
                    )
            else:
                conc_molar, unit_err = to_molar(conc_num, unit_resolved)
                if unit_err is not None:
                    invalid_concentrations.append(
                        {
                            "source": p.name,
                            "row_number": r_i,
                            "plate_id": plate_id,
                            "well": norm_well,
                            "raw_value": raw_conc,
                            "raw_unit": raw_unit,
                            "reason": unit_err,
                        }
                    )

            # Treat compound-level vehicle indicators cleanly
            if compound and compound.strip().lower() in {"dmso", "vehicle", "untreated"} and control_type == "treatment":
                if conc_molar is None or conc_molar == 0.0:
                    control_type = "vehicle"
                    conc_num = 0.0
                    conc_molar = 0.0

            rec: dict[str, Any] = {
                "plate_id": plate_id or "",
                "well": norm_well,
                "compound": compound or ("DMSO" if control_type == "vehicle" else ""),
                "concentration": conc_num,
                "unit": unit_resolved or (mapping.default_unit if conc_num == 0.0 else ""),
                "concentration_molar": conc_molar,
                "control_type": control_type,
                "cell_model": get_val(row, mapping.cell_model) or "",
                "time_point": get_val(row, mapping.time_point) or "",
                "replicate": get_val(row, mapping.replicate) or "",
                "batch": get_val(row, mapping.batch) or "",
                "__source_map_file": p.name,
                "__source_map_row": r_i,
            }
            for opt_col in mapping.optional_fields:
                if opt_col in idx:
                    rec[opt_col] = get_val(row, opt_col) or ""
            for ek in mapping.extra_join_keys:
                if ek not in rec and ek in idx:
                    rec[ek] = get_val(row, ek) or ""
            records.append(rec)

    return records, invalid_wells, invalid_concentrations


def _parse_grid_plate_maps(
    paths: list[str | Path],
    settings: CsvSettings,
    mapping: PlateMapMapping,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Parse row-by-column plate grid CSVs (e.g., rows A..P, columns 1..24) with an explicit layout mapping.

    Supports either:
    - A single grid file populating `mapping.grid_field_name` (or `compound|concentration|control_type` encoded as `Compound @ 10 uM`)
    - Multiple labeled grid files merged by (plate_id, well) if the user supplies separate compound/dose/control grids.
    """
    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    invalid_wells: list[dict[str, Any]] = []
    invalid_concentrations: list[dict[str, Any]] = []

    for path in paths:
        p = Path(path)
        headers, rows = _read_csv_rows(p, settings)
        if len(headers) < 2:
            continue
        col_headers = headers[1:]
        plate_id = (mapping.grid_plate_id or mapping.default_plate_id or p.stem).strip()

        # Infer field from filename if multiple grid CSVs are supplied
        fname_low = p.stem.lower()
        target_field = mapping.grid_field_name or "compound"
        if len(paths) > 1:
            if any(k in fname_low for k in ("conc", "dose")):
                target_field = "concentration"
            elif any(k in fname_low for k in ("ctrl", "control", "type")):
                target_field = "control_type"
            elif "model" in fname_low:
                target_field = "cell_model"
            elif "unit" in fname_low:
                target_field = "unit"
            elif "compound" in fname_low or "drug" in fname_low:
                target_field = "compound"

        for r_i, row in enumerate(rows, start=1):
            if not row:
                continue
            row_label = row[0].strip()
            for c_idx, col_hdr in enumerate(col_headers, start=1):
                val = row[c_idx].strip() if c_idx < len(row) else ""
                norm_w = well_from_row_col(row_label, col_hdr)
                if norm_w is None:
                    if val:
                        invalid_wells.append(
                            {
                                "source": p.name,
                                "row_number": r_i,
                                "raw_well": f"{row_label}{col_hdr}",
                                "reason": "Invalid grid row/column label",
                            }
                        )
                    continue
                if not val:
                    continue
                key = (plate_id, norm_w)
                rec = by_key.setdefault(
                    key,
                    {
                        "plate_id": plate_id,
                        "well": norm_w,
                        "compound": "",
                        "concentration": None,
                        "unit": mapping.grid_unit or mapping.default_unit or "uM",
                        "concentration_molar": None,
                        "control_type": "treatment",
                        "cell_model": "",
                        "time_point": "",
                        "replicate": "",
                        "batch": "",
                        "__source_map_file": p.name,
                        "__source_map_row": r_i,
                    },
                )
                if target_field == "compound" and "@" in val:
                    # Support shorthand like "DrugA @ 10 uM"
                    comp_part, dose_part = [x.strip() for x in val.split("@", 1)]
                    rec["compound"] = comp_part
                    c_num, inl_u, err = parse_concentration_value(dose_part)
                    if err:
                        invalid_concentrations.append(
                            {
                                "source": p.name,
                                "row_number": r_i,
                                "plate_id": plate_id,
                                "well": norm_w,
                                "raw_value": dose_part,
                                "raw_unit": mapping.grid_unit,
                                "reason": err,
                            }
                        )
                    else:
                        u = canonicalize_unit(inl_u or mapping.grid_unit or "uM")
                        cm, uerr = to_molar(c_num, u)
                        if uerr:
                            invalid_concentrations.append(
                                {
                                    "source": p.name,
                                    "row_number": r_i,
                                    "plate_id": plate_id,
                                    "well": norm_w,
                                    "raw_value": dose_part,
                                    "raw_unit": u,
                                    "reason": uerr,
                                }
                            )
                        else:
                            rec["concentration"] = c_num
                            rec["unit"] = u or ""
                            rec["concentration_molar"] = cm
                elif target_field == "concentration":
                    c_num, inl_u, err = parse_concentration_value(val)
                    if err:
                        invalid_concentrations.append(
                            {
                                "source": p.name,
                                "row_number": r_i,
                                "plate_id": plate_id,
                                "well": norm_w,
                                "raw_value": val,
                                "raw_unit": rec["unit"],
                                "reason": err,
                            }
                        )
                    else:
                        u = canonicalize_unit(inl_u or rec["unit"] or mapping.grid_unit or "uM")
                        cm, uerr = to_molar(c_num, u)
                        if uerr:
                            invalid_concentrations.append(
                                {
                                    "source": p.name,
                                    "row_number": r_i,
                                    "plate_id": plate_id,
                                    "well": norm_w,
                                    "raw_value": val,
                                    "raw_unit": u,
                                    "reason": uerr,
                                }
                            )
                        else:
                            rec["concentration"] = c_num
                            rec["unit"] = u or ""
                            rec["concentration_molar"] = cm
                elif target_field == "control_type":
                    rec["control_type"] = normalize_control_type(val)
                else:
                    rec[target_field] = val

                if rec["compound"].strip().lower() in {"dmso", "vehicle", "untreated"} and rec["concentration"] in (None, 0.0):
                    rec["control_type"] = "vehicle"
                    rec["concentration"] = 0.0
                    rec["concentration_molar"] = 0.0

    return list(by_key.values()), invalid_wells, invalid_concentrations


def save_plate_map_working_copy(workspace: ProjectWorkspace, records: list[dict[str, Any]]) -> Path:
    """Persist the working copy of the plate map atomically to cache/plate_map.parquet."""
    if not records:
        raise ValueError("Cannot save empty plate map.")

    extra_cols = sorted(
        {k for rec in records for k in rec.keys()} - set(STANDARD_PLATEMAP_COLUMNS) - {"__source_map_file", "__source_map_row"}
    )
    cols = STANDARD_PLATEMAP_COLUMNS + extra_cols + ["__source_map_file", "__source_map_row"]

    data_cols: dict[str, pa.Array] = {}
    for c in cols:
        if c in ("concentration", "concentration_molar"):
            vals = [float(r[c]) if r.get(c) is not None and r.get(c) != "" else None for r in records]
            data_cols[c] = pa.array(vals, type=pa.float64())
        elif c == "__source_map_row":
            vals = [int(r.get(c, 0) or 0) for r in records]
            data_cols[c] = pa.array(vals, type=pa.int64())
        else:
            vals = [str(r.get(c, "") or "") for r in records]
            data_cols[c] = pa.array(vals, type=pa.string())

    table = pa.table(data_cols)
    staging = workspace.new_staging_path(".parquet")
    pq.write_table(table, str(staging), compression="snappy")
    return atomic_publish_file(staging, workspace.plate_map_parquet)


def load_plate_map_working_copy(workspace: ProjectWorkspace) -> list[dict[str, Any]]:
    """Load the saved working copy of the plate map from Parquet."""
    if not workspace.plate_map_parquet.exists():
        return []
    table = pq.read_table(str(workspace.plate_map_parquet))
    return table.to_pylist()


def export_corrected_plate_map_csv(records: list[dict[str, Any]], output_path: str | Path) -> Path:
    """Export the edited working copy of the plate map as a clean CSV."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    extra_cols = sorted(
        {k for rec in records for k in rec.keys()} - set(STANDARD_PLATEMAP_COLUMNS) - {"__source_map_file", "__source_map_row"}
    )
    fieldnames = STANDARD_PLATEMAP_COLUMNS + extra_cols
    with out.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for rec in records:
            row_out = {k: ("" if rec.get(k) is None else rec.get(k)) for k in fieldnames}
            writer.writerow(row_out)
    return out


def validate_plate_map_join(
    workspace: ProjectWorkspace,
    records: list[dict[str, Any]],
    invalid_wells: Optional[list[dict[str, Any]]] = None,
    invalid_concentrations: Optional[list[dict[str, Any]]] = None,
    extra_join_keys: Optional[list[str]] = None,
) -> JoinReport:
    """Validate plate-map integrity and check join against ingested single-cell Parquet data.

    BLOCKS analysis (`report.valid = False`) whenever:
    - Duplicate keys exist in the plate map (would silently multiply rows during join!)
    - Plate IDs are missing/ambiguous
    - Invalid concentrations exist on treatment wells
    - Zero measurement records match the plate map
    """
    invalid_wells = list(invalid_wells or [])
    invalid_concentrations = list(invalid_concentrations or [])
    join_keys = ["plate_id", "well"] + [k for k in (extra_join_keys or []) if k not in {"plate_id", "well"}]

    # Re-validate concentration values in working copy (in case user edited values)
    for idx, rec in enumerate(records, start=1):
        norm_w = normalize_well(rec.get("well"))
        if norm_w is None:
            invalid_wells.append(
                {
                    "source": rec.get("__source_map_file", "working_copy"),
                    "row_number": idx,
                    "raw_well": rec.get("well"),
                    "reason": "Invalid well coordinate in working copy",
                }
            )
        else:
            rec["well"] = norm_w

        ctrl = normalize_control_type(rec.get("control_type"))
        rec["control_type"] = ctrl
        conc_val = rec.get("concentration")
        unit_val = rec.get("unit")
        if conc_val is None or conc_val == "":
            if ctrl in {"vehicle", "blank", "time_zero"}:
                rec["concentration"] = 0.0
                rec["concentration_molar"] = 0.0
        else:
            c_num, inl_u, perr = parse_concentration_value(conc_val)
            if perr:
                invalid_concentrations.append(
                    {
                        "source": rec.get("__source_map_file", "working_copy"),
                        "row_number": idx,
                        "plate_id": rec.get("plate_id"),
                        "well": rec.get("well"),
                        "raw_value": conc_val,
                        "raw_unit": unit_val,
                        "reason": perr,
                    }
                )
            else:
                u = canonicalize_unit(inl_u or unit_val)
                cm, uerr = to_molar(c_num, u)
                if uerr:
                    invalid_concentrations.append(
                        {
                            "source": rec.get("__source_map_file", "working_copy"),
                            "row_number": idx,
                            "plate_id": rec.get("plate_id"),
                            "well": rec.get("well"),
                            "raw_value": conc_val,
                            "raw_unit": unit_val,
                            "reason": uerr,
                        }
                    )
                else:
                    rec["concentration"] = c_num
                    rec["unit"] = u or ""
                    rec["concentration_molar"] = cm

    # Check duplicate keys & missing plate IDs
    key_counts: dict[tuple[str, ...], int] = {}
    missing_plate_rows = 0
    vehicle_wells = 0
    map_plate_ids: set[str] = set()

    for rec in records:
        pid = str(rec.get("plate_id") or "").strip()
        if not pid:
            missing_plate_rows += 1
        else:
            map_plate_ids.add(pid)
        if rec.get("control_type") == "vehicle":
            vehicle_wells += 1
        key = tuple(str(rec.get(k) or "").strip() for k in join_keys)
        key_counts[key] = key_counts.get(key, 0) + 1

    duplicate_keys = [
        {**dict(zip(join_keys, k)), "count": cnt}
        for k, cnt in key_counts.items()
        if cnt > 1
    ]

    report = JoinReport(
        valid=True,
        join_keys=join_keys,
        total_map_rows=len(records),
        unique_map_keys=len(key_counts),
        duplicate_map_keys=duplicate_keys,
        invalid_wells=invalid_wells,
        invalid_concentrations=invalid_concentrations,
        vehicle_wells_preserved=vehicle_wells,
    )

    if missing_plate_rows > 0:
        report.ambiguous_plate_ids.append(
            f"{missing_plate_rows} plate-map row(s) are missing a plate_id."
        )

    # Compare against ingested measurement Parquet if available
    if workspace.raw_objects_parquet.exists():
        con = workspace.connect_duckdb()
        try:
            raw_sql = str(workspace.raw_objects_parquet).replace("'", "''")
            # Map join keys to measurement columns
            meas_key_cols = []
            for k in join_keys:
                if k == "plate_id":
                    meas_key_cols.append('"__plate_id"')
                elif k == "well":
                    meas_key_cols.append('"__well"')
                elif k == "time_point":
                    meas_key_cols.append('COALESCE("__time_point", \'\')')
                else:
                    meas_key_cols.append(f'COALESCE("__meta_{k}", \'\')')

            # Check for missing plate IDs in measurement rows
            null_plates = con.execute(
                f"SELECT COUNT(*) FROM read_parquet('{raw_sql}') WHERE \"__plate_id\" IS NULL OR TRIM(\"__plate_id\") = ''"
            ).fetchone()[0]
            if null_plates > 0:
                report.missing_plate_assignments.append(
                    f"{int(null_plates):,} measurement row(s) have missing plate_id."
                )

            # Measurement distinct plates
            meas_plates = {
                str(r[0])
                for r in con.execute(
                    f"SELECT DISTINCT \"__plate_id\" FROM read_parquet('{raw_sql}') WHERE \"__plate_id\" IS NOT NULL"
                ).fetchall()
            }

            # Ambiguous plate ID check: measurements have plates with zero overlap with map plates
            if meas_plates and map_plate_ids and not (meas_plates & map_plate_ids):
                report.ambiguous_plate_ids.append(
                    f"No overlap between measurement plates ({sorted(meas_plates)}) and plate-map plates ({sorted(map_plate_ids)})."
                )

            # Group measurement rows by join keys
            grp_expr = ", ".join(meas_key_cols)
            meas_groups = con.execute(
                f"SELECT {grp_expr}, COUNT(*) AS n_obj FROM read_parquet('{raw_sql}') GROUP BY {grp_expr}"
            ).fetchall()

            meas_key_counts: dict[tuple[str, ...], int] = {}
            for row in meas_groups:
                k = tuple("" if v is None else str(v).strip() for v in row[:-1])
                meas_key_counts[k] = int(row[-1])

            report.measurement_plate_wells = len(meas_key_counts)
            matched_keys = set(meas_key_counts.keys()) & set(key_counts.keys())
            report.matched_plate_wells = len(matched_keys)
            report.matched_object_count = sum(meas_key_counts[k] for k in matched_keys)

            unmatched_meas = set(meas_key_counts.keys()) - set(key_counts.keys())
            report.unmatched_object_count = sum(meas_key_counts[k] for k in unmatched_meas)
            report.unmatched_measurement_wells = [
                {**dict(zip(join_keys, k)), "object_count": meas_key_counts[k]}
                for k in sorted(unmatched_meas)[:500]
            ]

            missing_meas = set(key_counts.keys()) - set(meas_key_counts.keys())
            report.missing_measurement_wells = [
                dict(zip(join_keys, k)) for k in sorted(missing_meas)[:500]
            ]
        finally:
            con.close()

    # Determine blocking vs warning conditions
    block_reasons: list[str] = []
    if report.duplicate_map_keys:
        block_reasons.append(
            f"Duplicate plate-map keys detected ({len(report.duplicate_map_keys)} duplicate key(s)) "
            "which would silently multiply single-cell rows during join."
        )
    if report.missing_plate_assignments:
        block_reasons.append("Measurement records are missing explicit plate IDs.")
    if report.ambiguous_plate_ids:
        block_reasons.append("Ambiguous or missing plate IDs between measurements and plate map.")
    if report.invalid_concentrations:
        block_reasons.append(
            f"{len(report.invalid_concentrations)} invalid concentration value(s) detected in plate map."
        )
    if workspace.raw_objects_parquet.exists() and report.matched_object_count == 0:
        block_reasons.append("Zero measurement objects matched the plate map.")

    if report.invalid_wells:
        report.warnings.append(f"{len(report.invalid_wells)} plate-map row(s) had invalid well names and were skipped.")
    if report.unmatched_measurement_wells:
        report.warnings.append(
            f"{len(report.unmatched_measurement_wells)} measurement well(s) ({report.unmatched_object_count:,} objects) are unmatched in the plate map."
        )
    if report.missing_measurement_wells:
        report.warnings.append(
            f"{len(report.missing_measurement_wells)} plate-map well(s) have no objects in the measurement files (blank/empty wells)."
        )

    if block_reasons:
        report.valid = False
        report.blocked_reason = " | ".join(block_reasons)
    else:
        report.valid = True
        report.blocked_reason = None

    return report
