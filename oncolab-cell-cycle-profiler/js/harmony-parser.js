/**
 * OncoLab Studio — Native Harmony TXT / TSV / CSV Parser, Marker Mapper & Plate Map Utilities
 * Dual browser (window.OncoLabProfiler.HarmonyParser) and Node.js CommonJS module.
 */
(function (root) {
  'use strict';

  const ROW_LETTERS = 'ABCDEFGHIJKLMNOP';

  function rowColToWellId(row, col, zeroBased) {
    const r = Number(row) + (zeroBased ? 1 : 0);
    const c = Number(col) + (zeroBased ? 1 : 0);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 1 || r > 16 || c < 1 || c > 24) {
      return null;
    }
    return ROW_LETTERS[r - 1] + String(c).padStart(2, '0');
  }

  function normalizeWellId(raw) {
    if (raw == null) return null;
    const s = String(raw).trim().toUpperCase();
    const m = /^([A-P])\s*0?(\d{1,2})$/.exec(s);
    if (!m) return null;
    const col = parseInt(m[2], 10);
    if (col < 1 || col > 24) return null;
    return m[1] + String(col).padStart(2, '0');
  }

  function wellIdToRowCol(wellId) {
    const norm = normalizeWellId(wellId);
    if (!norm) return null;
    return {
      row: ROW_LETTERS.indexOf(norm[0]) + 1,
      col: parseInt(norm.slice(1), 10),
    };
  }

  function detectDelimiter(sampleLines) {
    const candidates = ['\t', ',', ';'];
    let best = '\t';
    let bestScore = -1;
    for (const d of candidates) {
      const counts = sampleLines
        .filter((l) => l.trim().length > 0)
        .map((l) => l.split(d).length - 1);
      if (!counts.length) continue;
      const maxC = Math.max(...counts);
      const consistent = counts.filter((c) => c === maxC && c > 0).length;
      const score = maxC * consistent;
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return best;
  }

  function splitDelimitedLine(line, delimiter) {
    if (delimiter === '\t') {
      return line.split('\t').map((v) => v.trim());
    }
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  function detectDataLevel(columns) {
    const lower = columns.map((c) => c.toLowerCase().trim());
    const hasWellSummaryOnly = lower.some((c) =>
      /number of analyzed fields|objects per well|well summary|mean per well/.test(c)
    );
    const hasObjectId = lower.some(
      (c) =>
        !/number of analyzed fields/.test(c) &&
        (/\bobject\s*(no|id|number)\b/.test(c) || /\bfield\b/.test(c) || /\bcell\s*id\b/.test(c))
    );
    if (hasWellSummaryOnly && !hasObjectId) return 'well_summary';
    return hasObjectId ? 'object_level' : 'ambiguous';
  }

  function parseNumberSafe(raw) {
    if (raw == null) return { value: NaN, status: 'missing' };
    const s = String(raw).trim();
    if (s === '' || /^(na|nan|null|none|-|n\/a)$/i.test(s)) {
      return { value: NaN, status: 'missing' };
    }
    const num = Number(s);
    if (!Number.isFinite(num)) {
      return { value: NaN, status: 'invalid' };
    }
    return { value: num, status: 'ok' };
  }

  /**
   * Parse Harmony TXT, TSV, or CSV text while preserving metadata preamble,
   * tracking malformed numeric cells, detecting duplicates, and never silently dropping rows.
   */
  function parseHarmonyText(text, options) {
    const opts = options || {};
    const cleaned = String(text || '').replace(/^\uFEFF/, '');
    const lineEnding = cleaned.includes('\r\n') ? 'CRLF' : 'LF';
    const rawLines = cleaned.split(/\r?\n/);

    // Detect Harmony [Data] / [Object Results] section markers or metadata preamble
    const metadata = {};
    let headerIdx = typeof opts.headerRow === 'number' ? opts.headerRow : -1;

    if (headerIdx < 0) {
      for (let i = 0; i < Math.min(rawLines.length, 200); i++) {
        const trimmed = rawLines[i].trim();
        if (/^\[(data|object results|evaluation results)\]$/i.test(trimmed)) {
          let next = i + 1;
          while (next < rawLines.length && rawLines[next].trim() === '') next++;
          headerIdx = next;
          break;
        }
        if (trimmed.includes('\t') && trimmed.split('\t').length === 2 && !/^(row|well|plate)/i.test(trimmed)) {
          const [k, v] = trimmed.split('\t');
          if (k && k.trim()) metadata[k.trim()] = (v || '').trim();
        } else if (trimmed.includes(':') && !trimmed.includes('\t') && !trimmed.includes(',')) {
          const idx = trimmed.indexOf(':');
          metadata[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
        }
      }
    }

    if (headerIdx < 0) {
      // Find first line with >= 3 delimited tokens that looks like a header
      const probe = rawLines.slice(0, 80);
      const delimProbe = opts.delimiter || detectDelimiter(probe);
      for (let i = 0; i < probe.length; i++) {
        const parts = splitDelimitedLine(probe[i], delimProbe);
        if (parts.length >= 3 && parts.some((p) => /(row|col|well|dapi|hoechst|edu|intensity|object)/i.test(p))) {
          headerIdx = i;
          break;
        }
      }
      if (headerIdx < 0) headerIdx = 0;
    }

    const sampleForDelim = rawLines.slice(headerIdx, Math.min(rawLines.length, headerIdx + 20));
    const delimiter = opts.delimiter || detectDelimiter(sampleForDelim);
    const columns = splitDelimitedLine(rawLines[headerIdx] || '', delimiter).map((c, idx) => c || `Column_${idx + 1}`);
    const dataStartIdx = typeof opts.dataStartRow === 'number' ? opts.dataStartRow : headerIdx + 1;

    const warnings = [];
    const dataLevel = detectDataLevel(columns);
    if (dataLevel === 'well_summary') {
      warnings.push(
        'Detected well-level summary table rather than single-cell object-level export. Single-cell DNA calibration and gating require Harmony "Evaluation Results per Well and Object".'
      );
    }

    const rows = [];
    let incompleteRows = 0;
    let invalidNumericCells = 0;

    // Identify columns likely numeric based on first 100 rows
    const numericColMask = new Array(columns.length).fill(false);
    const sampleData = [];
    for (let i = dataStartIdx; i < rawLines.length && sampleData.length < 100; i++) {
      if (rawLines[i].trim() !== '') sampleData.push(splitDelimitedLine(rawLines[i], delimiter));
    }
    for (let c = 0; c < columns.length; c++) {
      let validNum = 0;
      let nonEmpty = 0;
      for (const r of sampleData) {
        const v = r[c];
        if (v != null && v.trim() !== '') {
          nonEmpty++;
          if (Number.isFinite(Number(v))) validNum++;
        }
      }
      if (nonEmpty > 0 && validNum / nonEmpty >= 0.6) {
        numericColMask[c] = true;
      }
    }

    for (let i = dataStartIdx; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (!line || line.trim() === '') continue;
      const parts = splitDelimitedLine(line, delimiter);
      if (parts.length < columns.length) incompleteRows++;
      const obj = {};
      for (let c = 0; c < columns.length; c++) {
        const raw = c < parts.length ? parts[c] : '';
        if (numericColMask[c]) {
          const parsed = parseNumberSafe(raw);
          if (parsed.status === 'invalid') invalidNumericCells++;
          obj[columns[c]] = parsed.value;
        } else {
          obj[columns[c]] = raw;
        }
      }
      rows.push(obj);
    }

    if (incompleteRows > 0) {
      warnings.push(`${incompleteRows} row(s) had fewer columns than the header; missing cells preserved as empty/NaN without dropping rows.`);
    }
    if (invalidNumericCells > 0) {
      warnings.push(`${invalidNumericCells} non-numeric token(s) found inside numeric columns; preserved as NaN for transparent QC flagging.`);
    }

    const mapping = suggestColumnMapping(columns);
    // Infer plate dimensions from coordinates
    let maxRow = 0;
    let maxCol = 0;
    let minCoord = Infinity;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (mapping.well && r[mapping.well]) {
        const rc = wellIdToRowCol(r[mapping.well]);
        if (rc) {
          if (rc.row > maxRow) maxRow = rc.row;
          if (rc.col > maxCol) maxCol = rc.col;
        }
      } else if (mapping.row && mapping.col) {
        const rv = Number(r[mapping.row]);
        const cv = Number(r[mapping.col]);
        if (Number.isFinite(rv) && Number.isFinite(cv)) {
          if (rv < minCoord) minCoord = rv;
          if (cv < minCoord) minCoord = cv;
          if (rv > maxRow) maxRow = rv;
          if (cv > maxCol) maxCol = cv;
        }
      }
    }
    const zeroBased = minCoord === 0;
    const adjMaxRow = maxRow + (zeroBased ? 1 : 0);
    const adjMaxCol = maxCol + (zeroBased ? 1 : 0);
    const inferredPlateFormat = adjMaxRow > 8 || adjMaxCol > 12 ? 384 : 96;

    // Duplicate cell ID detection
    const seenIds = new Set();
    let duplicateCount = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const well =
        (mapping.well && normalizeWellId(r[mapping.well])) ||
        (mapping.row && mapping.col ? rowColToWellId(r[mapping.row], r[mapping.col], zeroBased) : null) ||
        'UNK';
      r._wellId = well;
      const fld = mapping.field ? r[mapping.field] : '1';
      const oid = mapping.objectId ? r[mapping.objectId] : String(i + 1);
      const cid = `${well}_F${fld}_O${oid}`;
      if (seenIds.has(cid)) {
        duplicateCount++;
        r._cellId = `${cid}_dup${duplicateCount}`;
      } else {
        seenIds.add(cid);
        r._cellId = cid;
      }
    }
    if (duplicateCount > 0) {
      warnings.push(`Detected ${duplicateCount} duplicate Well+Field+Object ID records; unique suffixes assigned without deleting records.`);
    }

    return {
      columns,
      rows,
      metadata,
      delimiter,
      lineEnding,
      headerRow: headerIdx,
      dataStartRow: dataStartIdx,
      dataLevel,
      inferredPlateFormat,
      zeroBased,
      incompleteRows,
      invalidNumericCells,
      duplicateCount,
      suggestedMapping: mapping,
      warnings,
    };
  }

  function suggestColumnMapping(columns) {
    const scoreMatch = (patterns) => {
      let bestCol = '';
      let bestScore = 0;
      for (const col of columns) {
        const lc = col.toLowerCase();
        let sc = 0;
        for (const [regex, weight] of patterns) {
          if (regex.test(lc)) sc += weight;
        }
        if (sc > bestScore) {
          bestScore = sc;
          bestCol = col;
        }
      }
      return bestScore > 0 ? bestCol : '';
    };

    const areaCol = scoreMatch([
      [/nucle.*area|area.*nucle/, 10],
      [/\barea\b/, 5],
      [/cell.*area/, -4],
    ]);
    const areaUnit = /um|µm|micron/i.test(areaCol) ? 'um2' : 'px';

    return {
      plate: scoreMatch([[/plate\s*(name|id)?/, 8]]),
      row: scoreMatch([[/^row$/, 12], [/\brow\b/, 6]]),
      col: scoreMatch([[/^col(umn)?$/, 12], [/\bcolumn\b/, 6]]),
      well: scoreMatch([[/^well(\s*id|\s*name)?$/, 12], [/\bwell\b/, 6]]),
      field: scoreMatch([[/^field(\s*id|\s*no)?$/, 12], [/\bfield\b/, 5], [/analyzed\s*fields/, -10]]),
      objectId: scoreMatch([[/object\s*(no|id|number)/, 12], [/cell\s*id/, 8]]),
      dapiSum: scoreMatch([
        [/(dapi|hoechst).*(sum|int|total|integrated)/, 14],
        [/(sum|int|total|integrated).*(dapi|hoechst)/, 14],
        [/(dapi|hoechst)/, 2],
        [/mean|median|std|cv/, -8],
      ]),
      dapiMean: scoreMatch([
        [/(dapi|hoechst).*mean/, 12],
        [/mean.*(dapi|hoechst)/, 12],
      ]),
      edu: scoreMatch([
        [/\bedu\b.*(mean|median|int|sum)/, 12],
        [/\bedu\b/, 8],
      ]),
      ph3: scoreMatch([
        [/(ph3|phospho.*h3|p-h3|histone\s*h3).*(mean|int|sum)/, 12],
        [/(ph3|phospho.*h3|p-h3)/, 8],
      ]),
      cc3: scoreMatch([
        [/(cc3|caspase|cleaved.*casp).*(mean|int|sum)/, 12],
        [/(cc3|caspase|cleaved.*casp)/, 8],
      ]),
      area: areaCol,
      areaUnit,
      circularity: scoreMatch([[/roundness|circularity/, 10]]),
      compactness: scoreMatch([[/compactness|solidity/, 9]]),
      organoidId: scoreMatch([[/organoid|spheroid/, 12]]),
      xPos: scoreMatch([[/x[-_\s]*pos|centroid.*x|position\s*x/, 10]]),
      yPos: scoreMatch([[/y[-_\s]*pos|centroid.*y|position\s*y/, 10]]),
      zPos: scoreMatch([[/z[-_\s]*pos|z[-_\s]*depth|position\s*z|\bplane\b/, 10]]),
      allowMeanDapiFallback: false,
      reconstructFromPxArea: false,
      is3dProjection: false,
    };
  }

  function validateMapping(mapping) {
    const errors = [];
    const warnings = [];
    let dnaStrategy = 'integrated_dapi';

    if (!mapping.well && !(mapping.row && mapping.col)) {
      errors.push('Map either a Well identifier column or both Row and Column coordinates.');
    }

    if (mapping.dapiSum) {
      dnaStrategy = 'integrated_dapi';
    } else if (mapping.dapiMean && mapping.area && mapping.reconstructFromPxArea) {
      if (mapping.areaUnit !== 'px') {
        errors.push(
          'DNA Guardrail: Refusing to multiply mean DAPI intensity by nuclear area in µm² without pixel calibration. Map integrated DAPI sum or nuclear area in pixels.'
        );
        dnaStrategy = 'invalid_unit_reconstruction';
      } else {
        dnaStrategy = 'reconstructed_mean_x_px_area';
        warnings.push('Reconstructing integrated DNA content from Mean DAPI × Nuclear Area (px²). Prefer native Harmony integrated DAPI sum when available.');
      }
    } else if (mapping.dapiMean && mapping.allowMeanDapiFallback) {
      dnaStrategy = 'mean_dapi_fallback';
      warnings.push(
        'WARNING: DNA-content classification is using Mean DAPI intensity alone. Mean DAPI can conflate chromatin condensation with true 2C/4C DNA content.'
      );
    } else {
      errors.push(
        'Integrated nuclear DAPI/Hoechst intensity (Sum) is required for DNA content. Mean DAPI is never used alone by default unless explicitly opted in with warning acknowledgment.'
      );
      dnaStrategy = 'missing_dna';
    }

    if (!mapping.edu) warnings.push('EdU column is unmapped — S-phase separation from G0/G1 and G2 will be limited.');
    if (!mapping.ph3) warnings.push('Phospho-H3 column is unmapped — mitotic (M) cells will not be separated from G2.');
    if (!mapping.cc3) warnings.push('Cleaved Caspase-3 column is unmapped — independent apoptosis (CC3+) quantification is unavailable.');
    if (!mapping.area && !mapping.circularity) {
      warnings.push('Nuclear morphology columns are unmapped — doublet and fragmentation QC will be limited.');
    }
    if (mapping.is3dProjection) {
      warnings.push('3D maximum-intensity projection flagged — DNA-content accuracy requires true 3D voxel-integrated nuclear intensities.');
    }

    return { valid: errors.length === 0, dnaStrategy, errors, warnings };
  }

  function parsePlateMapCsv(csvText) {
    const lines = String(csvText || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length < 2) return { wells: {}, errors: ['Plate map CSV must have a header and at least one well row.'] };
    const delim = detectDelimiter(lines.slice(0, 10));
    const headers = splitDelimitedLine(lines[0], delim).map((h) => h.toLowerCase().trim());
    const idx = (names) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));
    const iWell = idx(['well_id', 'well']);
    const iCell = idx(['cell_line', 'model', 'organoid']);
    const iComp = idx(['compound', 'treatment', 'drug']);
    const iConc = idx(['concentration', 'dose']);
    const iUnit = idx(['concentration_unit', 'unit']);
    const iCtrl = idx(['control_type', 'role', 'control']);
    const iTime = idx(['time_point', 'duration', 'time']);
    const iRep = idx(['biological_replicate', 'bio_rep', 'replicate']);

    const wells = {};
    const errors = [];
    const seen = new Set();
    for (let i = 1; i < lines.length; i++) {
      const parts = splitDelimitedLine(lines[i], delim);
      const wid = iWell >= 0 ? normalizeWellId(parts[iWell]) : null;
      if (!wid) continue;
      if (seen.has(wid)) errors.push(`Duplicate well entry in plate map: ${wid}`);
      seen.add(wid);
      const rawConc = iConc >= 0 ? parts[iConc] : '';
      const conc = rawConc !== '' && Number.isFinite(Number(rawConc)) ? Number(rawConc) : null;
      if (conc !== null && conc < 0) errors.push(`Negative concentration in well ${wid}: ${conc}`);
      wells[wid] = {
        wellId: wid,
        cellLine: iCell >= 0 && parts[iCell] ? parts[iCell] : 'HCT116',
        compound: iComp >= 0 ? parts[iComp] || '' : '',
        concentration: conc,
        concentrationUnit: iUnit >= 0 && parts[iUnit] ? parts[iUnit] : 'uM',
        controlType: iCtrl >= 0 && parts[iCtrl] ? parts[iCtrl] : 'treatment',
        timePoint: iTime >= 0 && parts[iTime] ? parts[iTime] : '24h',
        bioRep: iRep >= 0 && parts[iRep] ? parts[iRep] : 'BR1',
      };
    }
    return { wells, errors };
  }

  function serializePlateMapCsv(wellsObj) {
    const header = 'well_id,cell_line,compound,concentration,concentration_unit,control_type,time_point,biological_replicate';
    const keys = Object.keys(wellsObj || {}).sort();
    const lines = [header];
    for (const k of keys) {
      const w = wellsObj[k];
      lines.push(
        [
          k,
          w.cellLine || '',
          w.compound || '',
          w.concentration == null ? '' : w.concentration,
          w.concentrationUnit || 'uM',
          w.controlType || 'treatment',
          w.timePoint || '24h',
          w.bioRep || 'BR1',
        ]
          .map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)))
          .join(',')
      );
    }
    return lines.join('\n');
  }

  const api = {
    ROW_LETTERS,
    rowColToWellId,
    normalizeWellId,
    wellIdToRowCol,
    detectDelimiter,
    parseHarmonyText,
    suggestColumnMapping,
    validateMapping,
    parsePlateMapCsv,
    serializePlateMapCsv,
  };

  root.OncoLabProfiler = root.OncoLabProfiler || {};
  root.OncoLabProfiler.HarmonyParser = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
