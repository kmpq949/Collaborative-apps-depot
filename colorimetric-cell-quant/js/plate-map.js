/**
 * ChromaQuant — 96-Well Interactive Plate Map Designer Model
 *
 * Manages well annotations (role, group/condition, nominal concentration, dilution factor),
 * serial dilution filling, built-in Sirius Red & screening templates, and CSV import/export.
 */
(function (root) {
  'use strict';

  const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  const ALL_WELL_IDS = [];
  for (const r of ROWS) {
    for (const c of COLS) {
      ALL_WELL_IDS.push(`${r}${String(c).padStart(2, '0')}`);
    }
  }

  const ROLES = {
    standard: { id: 'standard', label: 'Standard', short: 'STD', color: '#1d4ed8', bg: '#dbeafe', border: '#93c5fd' },
    sample: { id: 'sample', label: 'Sample', short: 'SMP', color: '#9f1239', bg: '#ffe4e6', border: '#fda4af' },
    positive: { id: 'positive', label: 'Pos Control', short: 'POS', color: '#b45309', bg: '#fef3c7', border: '#fcd34d' },
    negative: { id: 'negative', label: 'Neg Control', short: 'NEG', color: '#0f766e', bg: '#ccfbf1', border: '#5eead4' },
    blank: { id: 'blank', label: 'Blank', short: 'BLK', color: '#475569', bg: '#e2e8f0', border: '#cbd5e1' },
    empty: { id: 'empty', label: 'Empty', short: '—', color: '#94a3b8', bg: '#f8fafc', border: '#e2e8f0' },
  };

  function createEmptyWellMeta(wellId) {
    return {
      wellId,
      role: 'sample',
      group: 'Sample',
      conc: null,
      dilution: 1,
      notes: '',
    };
  }

  function createEmptyPlateMap() {
    const map = {};
    for (const wellId of ALL_WELL_IDS) {
      map[wellId] = {
        wellId,
        role: 'empty',
        group: '',
        conc: null,
        dilution: 1,
        notes: '',
      };
    }
    return map;
  }

  /**
   * Builds the default realistic 96-well Sirius Red Collagen Fibrosis plate layout:
   *  - Col 1–2 (A01–G02): 7-point Type I Collagen Standard Curve in duplicate (200 -> 3.125 ug/mL, 2-fold)
   *  - H01–H02: Dye Blank (0 ug/mL unstained blank wells)
   *  - Col 3 (A03–D03): Negative Control — Vehicle (0.1% DMSO)
   *  - Col 3 (E03–H03): Positive Control — TGF-b1 (10 ng/mL)
   *  - Col 4–12: Antifibrotic dose-responses (Pirfenidone, Nintedanib, SB-431542) + Donor Fibroblast samples
   */
  function createSiriusRedDemoTemplate() {
    const map = createEmptyPlateMap();

    // Duplicate 7-pt collagen standard curve in A01:G02 + Blank in H01:H02
    const stdConcs = [200, 100, 50, 25, 12.5, 6.25, 3.125];
    for (let r = 0; r < 7; r++) {
      for (const c of [1, 2]) {
        const wellId = `${ROWS[r]}${String(c).padStart(2, '0')}`;
        map[wellId] = {
          wellId,
          role: 'standard',
          group: `Collagen Std ${stdConcs[r]}`,
          conc: stdConcs[r],
          dilution: 1,
          notes: 'Type I Collagen standard',
        };
      }
    }
    for (const c of [1, 2]) {
      const wellId = `H${String(c).padStart(2, '0')}`;
      map[wellId] = {
        wellId,
        role: 'blank',
        group: 'Blank (Unstained)',
        conc: 0,
        dilution: 1,
        notes: 'Plate background blank',
      };
    }

    // Column 3: Controls
    for (let r = 0; r < 4; r++) {
      const wellId = `${ROWS[r]}03`;
      map[wellId] = {
        wellId,
        role: 'negative',
        group: 'Vehicle (DMSO)',
        conc: null,
        dilution: 1,
        notes: 'Unstimulated basal control',
      };
    }
    for (let r = 4; r < 8; r++) {
      const wellId = `${ROWS[r]}03`;
      map[wellId] = {
        wellId,
        role: 'positive',
        group: 'TGF-β1 (10 ng/mL)',
        conc: null,
        dilution: 1,
        notes: 'Maximal fibrotic induction',
      };
    }

    // Columns 4–12: 18 sample groups x 4 replicates (each column split A-D and E-H)
    const sampleColumnLayout = [
      { col: 4, top: 'Pirfenidone 0.1 mM', bot: 'Pirfenidone 0.5 mM' },
      { col: 5, top: 'Pirfenidone 1.5 mM', bot: 'Pirfenidone 3.0 mM' },
      { col: 6, top: 'Nintedanib 10 nM', bot: 'Nintedanib 50 nM' },
      { col: 7, top: 'Nintedanib 200 nM', bot: 'Nintedanib 1000 nM' },
      { col: 8, top: 'ALK5i 0.05 µM', bot: 'ALK5i 0.25 µM' },
      { col: 9, top: 'ALK5i 1.0 µM', bot: 'ALK5i 5.0 µM' },
      { col: 10, top: 'Donor Healthy-1', bot: 'Donor IPF-1' },
      { col: 11, top: 'Donor IPF-2', bot: 'IPF-2 + Lead Cmpd A' },
      { col: 12, top: 'IPF-2 + Lead Cmpd B', bot: 'IPF-2 + Combo' },
    ];

    for (const def of sampleColumnLayout) {
      const colStr = String(def.col).padStart(2, '0');
      for (let r = 0; r < 4; r++) {
        const wellId = `${ROWS[r]}${colStr}`;
        map[wellId] = {
          wellId,
          role: 'sample',
          group: def.top,
          conc: null,
          dilution: 1,
          notes: '',
        };
      }
      for (let r = 4; r < 8; r++) {
        const wellId = `${ROWS[r]}${colStr}`;
        map[wellId] = {
          wellId,
          role: 'sample',
          group: def.bot,
          conc: null,
          dilution: 1,
          notes: '',
        };
      }
    }

    return map;
  }

  /**
   * Alternative template: Triplicate Standards in Col 1–3, Samples across Rows A–H in Col 4–12 (triplicate blocks).
   */
  function createTriplicateStandardsTemplate() {
    const map = createEmptyPlateMap();
    const stdConcs = [250, 125, 62.5, 31.25, 15.625, 7.8125, 3.906];
    for (let r = 0; r < 7; r++) {
      for (const c of [1, 2, 3]) {
        const wellId = `${ROWS[r]}${String(c).padStart(2, '0')}`;
        map[wellId] = {
          wellId,
          role: 'standard',
          group: `Std ${stdConcs[r]}`,
          conc: stdConcs[r],
          dilution: 1,
          notes: '',
        };
      }
    }
    for (const c of [1, 2, 3]) {
      const wellId = `H${String(c).padStart(2, '0')}`;
      map[wellId] = { wellId, role: 'blank', group: 'Blank', conc: 0, dilution: 1, notes: '' };
    }
    let idx = 1;
    for (let r = 0; r < 8; r++) {
      for (let block = 0; block < 3; block++) {
        const role = r === 0 && block === 0 ? 'negative' : r === 0 && block === 1 ? 'positive' : 'sample';
        const group =
          role === 'negative' ? 'Vehicle Control' : role === 'positive' ? 'Positive Control' : `Sample ${idx++}`;
        for (let k = 0; k < 3; k++) {
          const c = 4 + block * 3 + k;
          const wellId = `${ROWS[r]}${String(c).padStart(2, '0')}`;
          map[wellId] = { wellId, role, group, conc: null, dilution: 1, notes: '' };
        }
      }
    }
    return map;
  }

  /**
   * Applies a serial dilution across a list of selected well IDs, grouped by row or column.
   * Example: selecting A01:G02 with direction='down', topConc=200, factor=2 fills rows A..G with 200, 100, 50...
   */
  function applySerialDilution(plateMap, selectedWellIds, options) {
    const { topConc = 200, factor = 2, direction = 'down', includeZeroLast = false, groupPrefix = 'Std' } = options || {};
    if (!selectedWellIds || selectedWellIds.length === 0) return plateMap;
    const validFactor = Number(factor) > 1 ? Number(factor) : 2;
    const validTop = Number(topConc) > 0 ? Number(topConc) : 100;

    const coords = selectedWellIds
      .map((id) => ({
        id,
        row: ROWS.indexOf(id[0]),
        col: parseInt(id.slice(1), 10) - 1,
      }))
      .filter((c) => c.row >= 0 && c.col >= 0);

    if (coords.length === 0) return plateMap;

    if (direction === 'across') {
      const uniqueCols = [...new Set(coords.map((c) => c.col))].sort((a, b) => a - b);
      uniqueCols.forEach((colIdx, stepIdx) => {
        const isLast = includeZeroLast && stepIdx === uniqueCols.length - 1;
        const conc = isLast ? 0 : Number((validTop / Math.pow(validFactor, stepIdx)).toPrecision(5));
        for (const pt of coords) {
          if (pt.col !== colIdx) continue;
          plateMap[pt.id] = {
            ...plateMap[pt.id],
            wellId: pt.id,
            role: isLast ? 'blank' : 'standard',
            group: isLast ? 'Blank' : `${groupPrefix} ${conc}`,
            conc,
            dilution: 1,
          };
        }
      });
    } else {
      const uniqueRows = [...new Set(coords.map((c) => c.row))].sort((a, b) => a - b);
      uniqueRows.forEach((rowIdx, stepIdx) => {
        const isLast = includeZeroLast && stepIdx === uniqueRows.length - 1;
        const conc = isLast ? 0 : Number((validTop / Math.pow(validFactor, stepIdx)).toPrecision(5));
        for (const pt of coords) {
          if (pt.row !== rowIdx) continue;
          plateMap[pt.id] = {
            ...plateMap[pt.id],
            wellId: pt.id,
            role: isLast ? 'blank' : 'standard',
            group: isLast ? 'Blank' : `${groupPrefix} ${conc}`,
            conc,
            dilution: 1,
          };
        }
      });
    }

    return plateMap;
  }

  /**
   * Serializes a 96-well plate map to standard CSV.
   */
  function exportPlateMapCSV(plateMap) {
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = ['Well,Role,Group,Concentration,Dilution,Notes'];
    for (const wellId of ALL_WELL_IDS) {
      const m = plateMap[wellId] || createEmptyWellMeta(wellId);
      lines.push(
        [
          wellId,
          m.role || 'empty',
          m.group || '',
          m.conc === null || m.conc === undefined ? '' : m.conc,
          m.dilution ?? 1,
          m.notes || '',
        ]
          .map(esc)
          .join(',')
      );
    }
    return lines.join('\r\n');
  }

  /**
   * Parses a CSV plate map (with header Well,Role,Group,Concentration,Dilution,Notes).
   */
  function parsePlateMapCSV(csvText) {
    const map = createEmptyPlateMap();
    const lines = String(csvText || '')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    if (lines.length < 2) return { plateMap: map, importedCount: 0 };

    const splitCSVLine = (line) => {
      const out = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            cur += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };

    const headers = splitCSVLine(lines[0]).map((h) => h.toLowerCase());
    const wellIdx = headers.findIndex((h) => h.includes('well'));
    const roleIdx = headers.findIndex((h) => h.includes('role') || h.includes('type'));
    const groupIdx = headers.findIndex((h) => h.includes('group') || h.includes('sample') || h.includes('cond'));
    const concIdx = headers.findIndex((h) => h.includes('conc') || h.includes('std'));
    const dilIdx = headers.findIndex((h) => h.includes('dil'));
    const notesIdx = headers.findIndex((h) => h.includes('note'));

    let importedCount = 0;
    for (let i = 1; i < lines.length; i++) {
      const cols = splitCSVLine(lines[i]);
      const rawWell = cols[wellIdx >= 0 ? wellIdx : 0] || '';
      const m = rawWell.match(/^([A-Ha-h])0?([1-9]|1[0-2])$/);
      if (!m) continue;
      const wellId = `${m[1].toUpperCase()}${String(parseInt(m[2], 10)).padStart(2, '0')}`;
      const rawRole = (roleIdx >= 0 ? cols[roleIdx] : 'sample').toLowerCase();
      const role = ROLES[rawRole]
        ? rawRole
        : rawRole.startsWith('std')
          ? 'standard'
          : rawRole.startsWith('pos')
            ? 'positive'
            : rawRole.startsWith('neg')
              ? 'negative'
              : rawRole.startsWith('blk') || rawRole.startsWith('blank')
                ? 'blank'
                : rawRole === 'empty'
                  ? 'empty'
                  : 'sample';
      const concStr = concIdx >= 0 ? cols[concIdx] : '';
      const conc = concStr !== '' && Number.isFinite(Number(concStr)) ? Number(concStr) : null;
      const dilStr = dilIdx >= 0 ? cols[dilIdx] : '';
      const dilution = dilStr !== '' && Number(dilStr) > 0 ? Number(dilStr) : 1;

      map[wellId] = {
        wellId,
        role,
        group: groupIdx >= 0 ? cols[groupIdx] || '' : '',
        conc,
        dilution,
        notes: notesIdx >= 0 ? cols[notesIdx] || '' : '',
      };
      importedCount++;
    }

    return { plateMap: map, importedCount };
  }

  const api = {
    ROWS,
    COLS,
    ALL_WELL_IDS,
    ROLES,
    createEmptyWellMeta,
    createEmptyPlateMap,
    createSiriusRedDemoTemplate,
    createTriplicateStandardsTemplate,
    applySerialDilution,
    exportPlateMapCSV,
    parsePlateMapCSV,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChromaQuant = root.ChromaQuant || {};
    root.ChromaQuant.PlateMap = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
