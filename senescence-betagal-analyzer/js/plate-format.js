/**
 * SeneQuant — 96-Well & 384-Well Plate Format, Filename Parser, and Plate Map Manager
 *
 * Supports:
 *  - 96-well plates (8 rows A–H × 12 columns 1–12)
 *  - 384-well plates (16 rows A–P × 24 columns 1–24)
 *  - Multi-FOV (field of view) grouping per well across major microscopes:
 *      EVOS M7000 (Scan_p00_0_A01f00d4.tif), ImageXpress (Plate_C02_s1_w1.tif),
 *      Operetta/Harmony (r03c14f02p01-ch1.tiff), Incucyte/Cytation (C2_1.jpg, P24_BF.png),
 *      and direct well filenames (C2.jpg -> C02, A1.png -> A01, P24.tif -> P24).
 */
(function (root) {
  'use strict';

  const FORMATS = {
    96: {
      id: 96,
      label: '96-Well (8 × 12)',
      rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
      cols: Array.from({ length: 12 }, (_, i) => i + 1),
      numRows: 8,
      numCols: 12,
    },
    384: {
      id: 384,
      label: '384-Well (16 × 24)',
      rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P'],
      cols: Array.from({ length: 24 }, (_, i) => i + 1),
      numRows: 16,
      numCols: 24,
    },
  };

  const ALL_ROWS_384 = FORMATS[384].rows;

  function getFormatSpec(plateFormat) {
    return Number(plateFormat) === 384 ? FORMATS[384] : FORMATS[96];
  }

  function getAllWellIds(plateFormat) {
    const spec = getFormatSpec(plateFormat);
    const ids = [];
    for (const r of spec.rows) {
      for (const c of spec.cols) {
        ids.push(`${r}${String(c).padStart(2, '0')}`);
      }
    }
    return ids;
  }

  function formatWellId(rowChar, colNum, plateFormat) {
    const spec = getFormatSpec(plateFormat || 384);
    const r = String(rowChar || '').toUpperCase();
    const c = parseInt(colNum, 10);
    if (!spec.rows.includes(r) || Number.isNaN(c) || c < 1 || c > spec.numCols) {
      return null;
    }
    return `${r}${String(c).padStart(2, '0')}`;
  }

  function wellIdToRowCol(wellId, plateFormat) {
    if (!wellId || wellId.length < 2) return null;
    const spec = getFormatSpec(plateFormat || 384);
    const row = spec.rows.indexOf(wellId[0].toUpperCase());
    const col = parseInt(wellId.slice(1), 10) - 1;
    if (row < 0 || Number.isNaN(col) || col < 0 || col >= spec.numCols) return null;
    return { row, col };
  }

  function stripPathAndExt(filename) {
    const base = String(filename || '').split(/[\\/]/).pop();
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
  }

  /**
   * Parses a canonical well ID (e.g. "C02", "P24") and optional field index from a microscopy filename.
   * Always parses against 384-well bounds first so we can auto-detect 384-well plates, then checks
   * whether the well fits within 96-well bounds (`fits96`).
   */
  function parseWellFromFilename(filename) {
    const stem = stripPathAndExt(filename);
    if (!stem) return null;

    // 1. EVOS M7000 / FL Auto: ..._A01f00d4 or ..._P24f02d3
    const evosMatch = stem.match(/(?:^|[_\-\s.])([A-Pa-p])(0?[1-9]|1\d|2[0-4])f(\d+)d(\d+)(?:$|[_\-\s.])/);
    if (evosMatch) {
      const wellId = formatWellId(evosMatch[1], evosMatch[2], 384);
      const rc = wellIdToRowCol(wellId, 384);
      return {
        wellId,
        row: rc.row,
        col: rc.col,
        fits96: rc.row < 8 && rc.col < 12,
        confidence: 'high',
        matchedPattern: 'evos-m7000',
        field: parseInt(evosMatch[3], 10),
        channel: `d${evosMatch[4]}`,
      };
    }

    // 2. Operetta / Harmony / Yokogawa numeric row-col: r03c14f02p01-ch1, R16C24_BF
    const rcMatch = stem.match(/(?:^|[_\-\s.])r(0?[1-9]|1[0-6])[_\-]?c(0?[1-9]|1\d|2[0-4])(?:f(\d+))?(?=$|[_\-\s.pP])/i);
    if (rcMatch) {
      const rowIdx = parseInt(rcMatch[1], 10) - 1;
      const wellId = formatWellId(ALL_ROWS_384[rowIdx], rcMatch[2], 384);
      const rc = wellIdToRowCol(wellId, 384);
      return {
        wellId,
        row: rc.row,
        col: rc.col,
        fits96: rc.row < 8 && rc.col < 12,
        confidence: 'high',
        matchedPattern: 'row-col',
        field: rcMatch[3] ? parseInt(rcMatch[3], 10) : 0,
        channel: null,
      };
    }

    // 3. Extract optional field/FOV suffix (e.g. _f01, _fov2, _s1, _site03) and strip it from the search stem
    //    when an earlier token exists so lowercase field tokens like "_f01" are never mistaken for 384-well "F01".
    const fovMatch = stem.match(/(?:^|[_\-\s.])(?:fov|site|pos|f|s)(\d+)(?=$|[_\-\s.])/i);
    const cleanedStem = stem.replace(/(?:[_\-\s.])(?:fov|site|pos|f|s)\d+(?=$|[_\-\s.])/gi, '');
    const searchStem = cleanedStem.length >= 2 ? cleanedStem : stem;

    // 4. Explicit well token: C2, C02, Well_P24, Plate1_B12_s2, H12_BF, A1_1
    const tokenRegex = /(?:^|[_\-\s.(])(?:well[_\-\s]?)?([A-Pa-p])(0?[1-9]|1\d|2[0-4])(?=$|[_\-\s.)])/gi;
    let tokenMatches = [...searchStem.matchAll(tokenRegex)];
    if (tokenMatches.length === 0 && searchStem !== stem) {
      tokenMatches = [...stem.matchAll(tokenRegex)];
    }
    if (tokenMatches.length > 0) {
      // Prefer uppercase row letter + zero-padded 2-digit column, then uppercase, then zero-padded
      const upperZero = tokenMatches.filter((m) => m[1] === m[1].toUpperCase() && m[2].length === 2);
      const upperOnly = tokenMatches.filter((m) => m[1] === m[1].toUpperCase());
      const zeroPadded = tokenMatches.filter((m) => m[2].length === 2);
      const pool = upperZero.length ? upperZero : upperOnly.length ? upperOnly : zeroPadded.length ? zeroPadded : tokenMatches;
      const chosen = pool[pool.length - 1];
      const wellId = formatWellId(chosen[1], chosen[2], 384);
      const rc = wellIdToRowCol(wellId, 384);
      return {
        wellId,
        row: rc.row,
        col: rc.col,
        fits96: rc.row < 8 && rc.col < 12,
        confidence: 'high',
        matchedPattern: 'well-token',
        field: fovMatch ? parseInt(fovMatch[1], 10) : 0,
        channel: null,
      };
    }

    return null;
  }

  /**
   * Maps an array of File-like objects (having `.name`) onto either 96-well or 384-well format.
   * Automatically detects if any file requires 384-well coordinates (`suggestedFormat`).
   */
  function mapFilesToPlate(files, requestedFormat) {
    const sortedFiles = [...(files || [])].sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' })
    );

    const parsedItems = sortedFiles.map((file) => ({
      file,
      parsed: parseWellFromFilename(file.name),
    }));

    const needs384 = parsedItems.some((item) => item.parsed && !item.parsed.fits96);
    const effectiveFormat = needs384 ? 384 : Number(requestedFormat) === 384 ? 384 : 96;
    const spec = getFormatSpec(effectiveFormat);

    const fieldsByWell = new Map();
    const mapped = new Map();
    const unmatched = [];

    for (const { file, parsed } of parsedItems) {
      if (!parsed || !parsed.wellId || parsed.row >= spec.numRows || parsed.col >= spec.numCols) {
        unmatched.push(file);
        continue;
      }
      if (!fieldsByWell.has(parsed.wellId)) {
        fieldsByWell.set(parsed.wellId, []);
        mapped.set(parsed.wellId, file);
      }
      fieldsByWell.get(parsed.wellId).push({
        file,
        field: parsed.field ?? 0,
        channel: parsed.channel || null,
      });
    }

    let multiFieldWells = 0;
    for (const arr of fieldsByWell.values()) {
      if (arr.length > 1) multiFieldWells++;
    }

    return {
      effectiveFormat,
      autoSwitchedTo384: needs384 && Number(requestedFormat) !== 384,
      mapped,
      fieldsByWell,
      multiFieldWells,
      unmatched,
    };
  }

  /**
   * Creates an empty plate map metadata object for 96-well or 384-well format.
   * Each well stores: { wellId, group, role, dose, doseUnit, excluded, notes }
   */
  function createPlateMap(plateFormat) {
    const ids = getAllWellIds(plateFormat);
    const wells = {};
    for (const id of ids) {
      wells[id] = {
        wellId: id,
        group: '',
        role: 'sample', // 'sample' | 'neg_ctrl' | 'pos_ctrl' | 'blank'
        dose: null,
        doseUnit: 'nM',
        excluded: false,
        notes: '',
      };
    }
    return {
      format: getFormatSpec(plateFormat).id,
      wells,
    };
  }

  /**
   * Migrates an existing plate map when switching between 96-well and 384-well formats,
   * preserving annotations for any overlapping well IDs (A01..H12).
   */
  function resizePlateMap(existingMap, newFormat) {
    const next = createPlateMap(newFormat);
    if (existingMap && existingMap.wells) {
      for (const [id, meta] of Object.entries(existingMap.wells)) {
        if (next.wells[id]) {
          next.wells[id] = { ...next.wells[id], ...meta, wellId: id };
        }
      }
    }
    return next;
  }

  const GROUP_PALETTE = [
    '#0284c7',
    '#0f766e',
    '#d97706',
    '#dc2626',
    '#2563eb',
    '#059669',
    '#b45309',
    '#be123c',
    '#0e7490',
    '#4f46e5',
    '#65a30d',
    '#c2410c',
  ];

  function getGroupColor(groupName, allGroups) {
    if (!groupName) return '#64748b';
    const idx = Math.max(0, (allGroups || []).indexOf(groupName));
    return GROUP_PALETTE[idx % GROUP_PALETTE.length];
  }

  const api = {
    FORMATS,
    GROUP_PALETTE,
    getFormatSpec,
    getAllWellIds,
    formatWellId,
    wellIdToRowCol,
    parseWellFromFilename,
    mapFilesToPlate,
    createPlateMap,
    resizePlateMap,
    getGroupColor,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SeneQuant = root.SeneQuant || {};
    root.SeneQuant.PlateFormat = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
