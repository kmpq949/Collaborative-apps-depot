"""Well name normalization, plate layout geometry, and concentration unit conversion."""

from __future__ import annotations

import math
import re
from typing import Optional, Tuple

# Supported molar concentration units -> multiplier to Molar (M)
CONCENTRATION_UNIT_TO_MOLAR: dict[str, float] = {
    "M": 1.0,
    "mM": 1e-3,
    "uM": 1e-6,
    "µM": 1e-6,
    "μM": 1e-6,
    "nM": 1e-9,
    "pM": 1e-12,
    "fM": 1e-15,
}

CANONICAL_UNIT_MAP: dict[str, str] = {
    "m": "M",
    "mol/l": "M",
    "molar": "M",
    "mm": "mM",
    "mmol/l": "mM",
    "um": "uM",
    "µm": "uM",
    "μm": "uM",
    "umol/l": "uM",
    "µmol/l": "uM",
    "micromolar": "uM",
    "nm": "nM",
    "nmol/l": "nM",
    "nanomolar": "nM",
    "pm": "pM",
    "pmol/l": "pM",
    "picomolar": "pM",
    "fm": "fM",
    "fmol/l": "fM",
    "femtomolar": "fM",
}

WELL_REGEX = re.compile(r"^\s*([A-Pa-p])\s*[-_]?\s*0*([1-9]|1[0-9]|2[0-4])\s*$")
ROW_COL_WELL_REGEX = re.compile(r"^\s*R0*([1-9]|1[0-6])\s*C0*([1-9]|1[0-9]|2[0-4])\s*$", re.IGNORECASE)
PLATE_DIMS = {
    96: (8, 12),
    384: (16, 24),
}


def row_index_to_letter(row_idx: int) -> str:
    """Convert 0-based row index (0..15) to plate row letter (A..P)."""
    if not 0 <= row_idx < 16:
        raise ValueError(f"Row index out of 384-well range (0..15): {row_idx}")
    return chr(ord("A") + row_idx)


def row_letter_to_index(letter: str) -> int:
    """Convert plate row letter (A..P) to 0-based index."""
    ch = letter.strip().upper()
    if len(ch) != 1 or not ("A" <= ch <= "P"):
        raise ValueError(f"Invalid plate row letter: {letter!r}")
    return ord(ch) - ord("A")


def normalize_well(raw_well: object) -> Optional[str]:
    """Normalize well identifiers like 'A1', 'a01', 'A-1', 'R01C02' to canonical 'A01' form.

    Returns None if the input is empty or not a valid 96/384-well coordinate.
    """
    if raw_well is None:
        return None
    text = str(raw_well).strip()
    if not text or text.lower() in {"nan", "none", "null", "na", "n/a"}:
        return None
    m = WELL_REGEX.match(text)
    if m:
        row_letter = m.group(1).upper()
        col_num = int(m.group(2))
        if 1 <= col_num <= 24:
            return f"{row_letter}{col_num:02d}"
        return None
    m_rc = ROW_COL_WELL_REGEX.match(text)
    if m_rc:
        row_num = int(m_rc.group(1))
        col_num = int(m_rc.group(2))
        if 1 <= row_num <= 16 and 1 <= col_num <= 24:
            return f"{row_index_to_letter(row_num - 1)}{col_num:02d}"
    return None


def well_from_row_col(row: object, col: object) -> Optional[str]:
    """Build canonical well name (e.g. 'A01') from row (letter or 1-based int) and 1-based col."""
    if row is None or col is None:
        return None
    r_str = str(row).strip()
    c_str = str(col).strip()
    if not r_str or not c_str:
        return None
    try:
        col_num = int(float(c_str))
    except ValueError:
        return None
    if not (1 <= col_num <= 24):
        return None
    if len(r_str) == 1 and r_str.isalpha():
        row_letter = r_str.upper()
        if not ("A" <= row_letter <= "P"):
            return None
        return f"{row_letter}{col_num:02d}"
    try:
        row_num = int(float(r_str))
    except ValueError:
        return None
    if 1 <= row_num <= 16:
        return f"{row_index_to_letter(row_num - 1)}{col_num:02d}"
    return None


def parse_well_coords(well: str) -> Tuple[int, int]:
    """Return 0-based (row_idx, col_idx) for a canonical or raw well string."""
    norm = normalize_well(well)
    if norm is None:
        raise ValueError(f"Invalid well identifier: {well!r}")
    return row_letter_to_index(norm[0]), int(norm[1:]) - 1


def infer_plate_format(wells: list[str]) -> int:
    """Infer 96 vs 384 well format from observed well names."""
    for w in wells:
        norm = normalize_well(w)
        if norm is None:
            continue
        r, c = parse_well_coords(norm)
        if r >= 8 or c >= 12:
            return 384
    return 96


def canonicalize_unit(unit: object) -> Optional[str]:
    """Normalize concentration unit strings (e.g., 'µM', 'uM', 'nM', 'mM', 'M')."""
    if unit is None:
        return None
    text = str(unit).strip()
    if not text or text.lower() in {"nan", "none", "null", "na", "n/a", "-"}:
        return None
    if text in CONCENTRATION_UNIT_TO_MOLAR:
        return "uM" if text in {"µM", "μM"} else text
    return CANONICAL_UNIT_MAP.get(text.lower())


def parse_concentration_value(val: object) -> Tuple[Optional[float], Optional[str], Optional[str]]:
    """Parse a concentration cell which may be numeric or include an inline unit (e.g., '10 uM').

    Returns (numeric_value, inline_unit, error_message).
    Blank / empty values return (None, None, None).
    """
    if val is None:
        return None, None, None
    if isinstance(val, (int, float)):
        if math.isnan(val) or math.isinf(val):
            return None, None, f"Non-finite concentration: {val}"
        if val < 0:
            return None, None, f"Negative concentration: {val}"
        return float(val), None, None

    text = str(val).strip()
    if not text or text.lower() in {"nan", "none", "null", "na", "n/a", "-"}:
        return None, None, None

    # Try plain float first
    try:
        num = float(text)
        if math.isnan(num) or math.isinf(num):
            return None, None, f"Non-finite concentration: {text!r}"
        if num < 0:
            return None, None, f"Negative concentration: {text!r}"
        return num, None, None
    except ValueError:
        pass

    # Try number + unit like "10 uM" or "1.5nM"
    m = re.match(r"^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-zµμ/]+)\s*$", text)
    if m:
        num = float(m.group(1))
        unit = canonicalize_unit(m.group(2))
        if num < 0:
            return None, None, f"Negative concentration: {text!r}"
        if unit is None:
            return None, None, f"Unrecognized concentration unit in {text!r}"
        return num, unit, None

    return None, None, f"Invalid concentration value: {text!r}"


def to_molar(value: Optional[float], unit: Optional[str]) -> Tuple[Optional[float], Optional[str]]:
    """Convert a concentration value and unit to Molar (M).

    Zero concentration returns 0.0 M even if unit is absent.
    Positive concentrations require a valid molar unit.
    """
    if value is None:
        return None, None
    if math.isnan(value) or math.isinf(value) or value < 0:
        return None, f"Invalid numeric concentration: {value}"
    if value == 0.0:
        return 0.0, None
    canon = canonicalize_unit(unit)
    if canon is None:
        return None, f"Missing or unsupported concentration unit: {unit!r}"
    return value * CONCENTRATION_UNIT_TO_MOLAR[canon], None


def from_molar(molar_value: float, target_unit: str = "uM") -> float:
    """Convert a molar (M) concentration into the requested display unit (e.g. 'uM', 'nM')."""
    canon = canonicalize_unit(target_unit)
    if canon is None:
        raise ValueError(f"Unsupported target unit: {target_unit!r}")
    return molar_value / CONCENTRATION_UNIT_TO_MOLAR[canon]


def molar_to_p_metric(molar_value: Optional[float]) -> Optional[float]:
    """Compute pEC50/pIC50 = -log10(Molar)."""
    if molar_value is None or molar_value <= 0 or not math.isfinite(molar_value):
        return None
    return -math.log10(molar_value)


def normalize_control_type(raw: object) -> str:
    """Standardize common control type labels while preserving custom labels."""
    if raw is None:
        return "treatment"
    text = str(raw).strip()
    if not text or text.lower() in {"nan", "none", "null", "na", "n/a", ""}:
        return "treatment"
    low = text.lower()
    if low in {"vehicle", "dmso", "neg", "negative", "negative_control", "neg_ctrl", "neutral", "untreated", "ctrl", "control"}:
        return "vehicle"
    if low in {"positive", "pos", "positive_control", "pos_ctrl", "high_ctrl", "kill", "staurosporine", "cytotoxic"}:
        return "positive"
    if low in {"blank", "empty", "media", "background", "no_cells"}:
        return "blank"
    if low in {"t0", "time0", "time_zero", "day0", "baseline"}:
        return "time_zero"
    if low in {"treatment", "compound", "test", "sample", "drug"}:
        return "treatment"
    return low
