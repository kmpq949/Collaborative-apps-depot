/**
 * SpotSight — EVOS M7000 & 96-Well Plate Filename Parser
 *
 * Maps EVOS M7000 brightfield export filenames (and generic well filenames) to canonical
 * 96-well identifiers (A01..H12).
 *
 * Supported patterns:
 *  - EVOS M7000 Scan:   Scan_Plate_R_p00_0_A01f00d4.TIF, Plate1_p00_0_B12f00d3.tif
 *  - EVOS Stitched:     Plate1_A01_Stitched.tif, Well_C04_BF.png, H12_TRANS.jpg
 *  - Standard Well ID:  A01.tif, a1.png, plate_D7_color.jpeg
 *  - Row/Col numeric:   r02c05.tif, R8C12_BF.png
 */
(function (root) {
  'use strict';

  const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  const ALL_WELL_IDS = [];
  for (const r of ROWS) {
    for (const c of COLS) {
      ALL_WELL_IDS.push(formatWellId(r, c));
    }
  }

  function formatWellId(rowChar, colNum) {
    const r = String(rowChar).toUpperCase();
    const c = parseInt(colNum, 10);
    if (!ROWS.includes(r) || Number.isNaN(c) || c < 1 || c > 12) return null;
    return `${r}${String(c).padStart(2, '0')}`;
  }

  function wellIdToRowCol(wellId) {
    if (!wellId || wellId.length < 2) return null;
    const row = ROWS.indexOf(wellId[0].toUpperCase());
    const col = parseInt(wellId.slice(1), 10) - 1;
    if (row < 0 || col < 0 || col > 11) return null;
    return { row, col };
  }

  function stripPathAndExt(filename) {
    const base = String(filename || '').split(/[\\/]/).pop();
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
  }

  /**
   * Attempts to extract a canonical 96-well ID (e.g. "A01", "H12") from a filename.
   * Returns { wellId, row, col, confidence, matchedPattern, evosChannel } or null.
   */
  function parseWellFromFilename(filename) {
    const stem = stripPathAndExt(filename);
    if (!stem) return null;

    // 1. EVOS M7000 / FL Auto native scan convention: ..._A01f00d4 or ..._B12f00d3
    const evosMatch = stem.match(/(?:^|[_\-\s.])([A-Ha-h])(0?[1-9]|1[0-2])f(\d+)d(\d+)(?:$|[_\-\s.])/);
    if (evosMatch) {
      const wellId = formatWellId(evosMatch[1], evosMatch[2]);
      return {
        wellId,
        ...wellIdToRowCol(wellId),
        confidence: 'high',
        matchedPattern: 'evos-m7000',
        field: parseInt(evosMatch[3], 10),
        channel: `d${evosMatch[4]}`,
      };
    }

    // 2. Explicit "Well" prefix or delimited well token: Well_A01, Plate_B12_Stitched, A01_BF, H12
    const tokenMatches = [...stem.matchAll(/(?:^|[_\-\s.(])(?:well[_\-\s]?)?([A-Ha-h])(0?[1-9]|1[0-2])(?=$|[_\-\s.)])/gi)];
    if (tokenMatches.length > 0) {
      // Prefer the last well-like token (filenames often start with plate/project codes like "A1_Exp_B03")
      // unless there is only one match; also prioritize zero-padded matches like B03 over A1.
      const zeroPadded = tokenMatches.filter((m) => m[2].length === 2);
      const chosen = zeroPadded.length > 0 ? zeroPadded[zeroPadded.length - 1] : tokenMatches[tokenMatches.length - 1];
      const wellId = formatWellId(chosen[1], chosen[2]);
      return {
        wellId,
        ...wellIdToRowCol(wellId),
        confidence: 'high',
        matchedPattern: 'well-token',
      };
    }

    // 3. Row/Column numeric format: r01c02, R8C12, r2_c11
    const rcMatch = stem.match(/(?:^|[_\-\s.])r0?([1-8])[_\-]?c(0?[1-9]|1[0-2])(?=$|[_\-\s.])/i);
    if (rcMatch) {
      const rowIdx = parseInt(rcMatch[1], 10) - 1;
      const wellId = formatWellId(ROWS[rowIdx], rcMatch[2]);
      return {
        wellId,
        ...wellIdToRowCol(wellId),
        confidence: 'medium',
        matchedPattern: 'row-col',
      };
    }

    return null;
  }

  /**
   * Maps an array of File-like objects (with .name) to 96 wells.
   * Returns { mapped: Map<wellId, file>, duplicates: Array, unmatched: Array }.
   */
  function mapFilesToPlate(files) {
    const mapped = new Map();
    const duplicates = [];
    const unmatched = [];

    const sortedFiles = [...files].sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' })
    );

    for (const file of sortedFiles) {
      const parsed = parseWellFromFilename(file.name);
      if (!parsed || !parsed.wellId) {
        unmatched.push(file);
        continue;
      }
      if (mapped.has(parsed.wellId)) {
        duplicates.push({ wellId: parsed.wellId, existing: mapped.get(parsed.wellId), duplicate: file });
      } else {
        mapped.set(parsed.wellId, file);
      }
    }

    return { mapped, duplicates, unmatched };
  }

  const api = {
    ROWS,
    COLS,
    ALL_WELL_IDS,
    formatWellId,
    wellIdToRowCol,
    parseWellFromFilename,
    mapFilesToPlate,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SpotSight = root.SpotSight || {};
    root.SpotSight.FilenameParser = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
