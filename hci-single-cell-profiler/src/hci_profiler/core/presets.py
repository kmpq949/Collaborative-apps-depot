"""Provisional vendor import presets (IN Carta & Operetta Harmony), preset I/O, and header metadata parsing."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Iterable, Optional

from hci_profiler.core.models import ColumnMapping, CsvSettings, FeatureMetadata

# Clearly labeled provisional vendor presets until verified against real instrument exports.
BUILTIN_PRESETS: dict[str, dict] = {
    "ImageXpress IN Carta (Provisional)": {
        "description": (
            "Provisional column mapping for Molecular Devices ImageXpress IN Carta object-level CSV exports. "
            "Tested with synthetic fixtures only until validated with real vendor exports."
        ),
        "provisional": True,
        "csv_settings": CsvSettings(delimiter=",", encoding="utf-8", header_row=0).to_dict(),
        "candidates": {
            "plate_id": ["Plate Name", "PlateName", "Plate ID", "Plate", "Barcode", "PlateBarcode"],
            "well": ["Well Name", "WellName", "Well", "Well ID", "WellID"],
            "row": ["Row", "Well Row"],
            "column": ["Column", "Col", "Well Column"],
            "field_id": ["FOV", "Field", "Site", "Site ID", "Field ID", "FieldIndex"],
            "object_id": ["Object ID", "ObjectID", "Cell ID", "CellID", "Target ID", "Nucleus ID"],
            "time_point": ["Time Point", "TimePoint", "Timepoint", "Time", "Time (h)"],
            "population": ["Population", "Class", "Classification", "Phenotype", "Subpopulation"],
            "parent_organoid_id": [
                "Parent Organoid ID",
                "Organoid ID",
                "Parent ID",
                "ParentObjectID",
                "Spheroid ID",
            ],
        },
    },
    "Operetta Harmony (Provisional)": {
        "description": (
            "Provisional column mapping for Revvity/PerkinElmer Operetta Harmony single-cell text/CSV exports "
            "(tab- or comma-delimited). Tested with synthetic fixtures only until validated with real vendor exports."
        ),
        "provisional": True,
        "csv_settings": CsvSettings(delimiter="\t", encoding="utf-8", header_row=0).to_dict(),
        "candidates": {
            "plate_id": ["PlateName", "Plate Name", "Plate", "Plate ID", "Measurement"],
            "well": ["WellName", "Well Name", "Well"],
            "row": ["Row"],
            "column": ["Column"],
            "field_id": ["Field", "FieldIndex", "Plane", "Site"],
            "object_id": ["Object No", "Object Number", "ObjectNo", "Object ID", "Cell ID"],
            "time_point": ["Timepoint", "Time Point", "Time [s]", "Time [h]"],
            "population": ["Population", "Selected Population", "Class"],
            "parent_organoid_id": [
                "Parent Organoid ID",
                "Organoid Object No",
                "Parent Object No",
                "Parent ID",
            ],
        },
    },
    "Generic / Custom": {
        "description": "Generic auto-detected mapping for custom single-cell CSV exports.",
        "provisional": True,
        "csv_settings": CsvSettings(delimiter=",", encoding="utf-8", header_row=0).to_dict(),
        "candidates": {
            "plate_id": ["plate_id", "plate", "Plate_ID", "Plate", "PlateName", "Plate Name"],
            "well": ["well", "well_id", "Well", "WellName", "Well Name"],
            "row": ["row", "Row"],
            "column": ["column", "col", "Column"],
            "field_id": ["field_id", "field", "site", "fov", "Field", "FOV", "Site"],
            "object_id": ["object_id", "cell_id", "Object_ID", "Object ID", "Object No"],
            "time_point": ["time_point", "timepoint", "time", "TimePoint", "Time"],
            "population": ["population", "class", "Population"],
            "parent_organoid_id": ["parent_organoid_id", "organoid_id", "parent_id", "Organoid ID"],
        },
    },
}

UNIT_BRACKET_RE = re.compile(r"[\[\(]([^\]\)]+)[\]\)]\s*$")
CHANNEL_PATTERNS = [
    (re.compile(r"\b(DAPI|Hoechst|Nuclei|DNA)\b", re.I), "DAPI/Hoechst"),
    (re.compile(r"\b(EdU)\b", re.I), "EdU"),
    (re.compile(r"\b(Ki[-_ ]?67)\b", re.I), "Ki67"),
    (re.compile(r"\b(pH3|phospho[-_ ]?H3)\b", re.I), "pH3"),
    (re.compile(r"(γH2AX|gH2AX|gamma[-_ ]?H2AX|pH2AX)", re.I), "γH2AX"),
    (re.compile(r"\b(53BP1)\b", re.I), "53BP1"),
    (re.compile(r"\b(Alexa\s*\d{3}|FITC|TRITC|Cy[35]|GFP|RFP|mCherry|CFP|YFP|TexasRed|Ch\d+|W\d+)\b", re.I), None),
]
COMPARTMENT_PATTERNS = [
    (re.compile(r"\b(Nucleus|Nuclear|Nuc)\b", re.I), "Nucleus"),
    (re.compile(r"\b(Cytoplasm|Cyto)\b", re.I), "Cytoplasm"),
    (re.compile(r"\b(Membrane|Mem)\b", re.I), "Membrane"),
    (re.compile(r"\b(Cell|WholeCell)\b", re.I), "Cell"),
    (re.compile(r"\b(Organoid|Spheroid)\b", re.I), "Organoid"),
    (re.compile(r"\b(Spot|Puncta|Foci)\b", re.I), "Puncta"),
]
BIOLOGICAL_ROLE_PATTERNS = [
    ("edu", re.compile(r"\bEdU\b", re.I)),
    ("ki67", re.compile(r"\bKi[-_ ]?67\b", re.I)),
    ("ph3", re.compile(r"\b(pH3|phospho[-_ ]?H3)\b", re.I)),
    ("yh2ax", re.compile(r"(γH2AX|gH2AX|gamma[-_ ]?H2AX|pH2AX)", re.I)),
    ("53bp1", re.compile(r"\b53BP1\b", re.I)),
]


def sanitize_column_name(header: str, used: Optional[set[str]] = None) -> str:
    """Create a deterministic, SQL-safe internal column identifier while preserving original header in metadata."""
    clean = re.sub(r"[^0-9A-Za-z_]+", "_", header.strip()).strip("_").lower()
    if not clean:
        clean = "col"
    if clean[0].isdigit():
        clean = f"f_{clean}"
    if clean.startswith("__"):
        clean = f"f{clean}"
    candidate = clean
    if used is not None:
        idx = 2
        while candidate in used:
            candidate = f"{clean}_{idx}"
            idx += 1
        used.add(candidate)
    return candidate


def extract_feature_metadata(headers: Iterable[str], dtypes: Optional[dict[str, str]] = None) -> list[FeatureMetadata]:
    """Parse original CSV headers to preserve exact header names, inferred channels, compartments, units, and biology tags."""
    used: set[str] = set()
    result: list[FeatureMetadata] = []
    for h in headers:
        unit = None
        m_unit = UNIT_BRACKET_RE.search(h)
        if m_unit:
            unit = m_unit.group(1).strip()

        channel = None
        for pat, fixed_name in CHANNEL_PATTERNS:
            m_ch = pat.search(h)
            if m_ch:
                channel = fixed_name or m_ch.group(1)
                break

        compartment = None
        for pat, comp_name in COMPARTMENT_PATTERNS:
            if pat.search(h):
                compartment = comp_name
                break

        bio_role = None
        for role, pat in BIOLOGICAL_ROLE_PATTERNS:
            if pat.search(h):
                bio_role = role
                break

        sanitized = sanitize_column_name(h, used=used)
        result.append(
            FeatureMetadata(
                original_header=h,
                sanitized_name=sanitized,
                channel=channel,
                unit=unit,
                compartment=compartment,
                biological_role=bio_role,
                dtype=(dtypes or {}).get(h, "DOUBLE"),
            )
        )
    return result


def _match_candidate(headers: list[str], candidates: list[str]) -> Optional[str]:
    lower_map = {h.strip().lower(): h for h in headers}
    for cand in candidates:
        if cand in headers:
            return cand
        if cand.lower() in lower_map:
            return lower_map[cand.lower()]
    return None


def suggest_mapping_for_headers(
    headers: list[str],
    preset_name: str = "Generic / Custom",
    numeric_columns: Optional[set[str]] = None,
) -> ColumnMapping:
    """Apply a named built-in preset to a CSV's headers, separating identifiers/metadata from numeric features."""
    preset = BUILTIN_PRESETS.get(preset_name, BUILTIN_PRESETS["Generic / Custom"])
    cands = preset["candidates"]

    mapping = ColumnMapping(
        preset_name=preset_name,
        provisional=bool(preset.get("provisional", True)),
        plate_id=_match_candidate(headers, cands["plate_id"]),
        well=_match_candidate(headers, cands["well"]),
        row=_match_candidate(headers, cands["row"]),
        column=_match_candidate(headers, cands["column"]),
        field_id=_match_candidate(headers, cands["field_id"]),
        object_id=_match_candidate(headers, cands["object_id"]),
        time_point=_match_candidate(headers, cands["time_point"]),
        population=_match_candidate(headers, cands["population"]),
        parent_organoid_id=_match_candidate(headers, cands["parent_organoid_id"]),
    )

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
        ]
        if c is not None
    }

    metadata_cols: list[str] = []
    feature_cols: list[str] = []
    for h in headers:
        if h in reserved:
            continue
        if numeric_columns is not None:
            if h in numeric_columns:
                feature_cols.append(h)
            else:
                metadata_cols.append(h)
        else:
            # Heuristic if dtype inspection wasn't passed
            low = h.lower()
            if any(tok in low for tok in ("name", "barcode", "path", "file", "label", "comment", "notes", "url", "id")):
                metadata_cols.append(h)
            else:
                feature_cols.append(h)

    mapping.metadata_columns = metadata_cols
    mapping.feature_columns = feature_cols
    return mapping


def detect_best_preset(headers: list[str]) -> str:
    """Heuristically choose between IN Carta, Harmony, or Generic presets based on header names."""
    header_set = {h.strip().lower() for h in headers}
    if {"row", "column", "object no"} <= header_set or "object no" in header_set or "fieldindex" in header_set:
        return "Operetta Harmony (Provisional)"
    if "fov" in header_set or "well name" in header_set or "plate name" in header_set:
        return "ImageXpress IN Carta (Provisional)"
    return "Generic / Custom"


def save_mapping_preset(path: str | Path, name: str, mapping: ColumnMapping, csv_settings: CsvSettings) -> Path:
    """Save a reusable column-mapping preset to disk as JSON."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "name": name,
        "provisional": mapping.provisional,
        "csv_settings": csv_settings.to_dict(),
        "column_mapping": mapping.to_dict(),
    }
    out.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return out


def load_mapping_preset(path: str | Path) -> tuple[str, ColumnMapping, CsvSettings]:
    """Load a previously saved column-mapping preset JSON file."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    name = data.get("name", Path(path).stem)
    mapping = ColumnMapping.from_dict(data.get("column_mapping", {}))
    csv_settings = CsvSettings.from_dict(data.get("csv_settings", {}))
    return name, mapping, csv_settings
