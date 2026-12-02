/**
 * OncoLab Studio — Zero-Dependency Multi-Sheet Excel (.xlsx), CSV, GraphPad Prism & Session JSON Exporter
 * Generates standard Office Open XML (.xlsx) workbooks with IEEE 802.3 CRC-32 stored ZIP entries
 * so Excel, Google Sheets, and LibreOffice Calc open exported reports with zero external dependencies.
 */
(function (root) {
  'use strict';

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function utf8(str) {
    return new TextEncoder().encode(String(str));
  }

  function xmlEsc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function csvEsc(v) {
    if (v == null) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function colLetter(idx) {
    let s = '';
    let n = idx + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function buildZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const e of entries) {
      const nameB = utf8(e.name);
      const data = e.data instanceof Uint8Array ? e.data : utf8(e.data);
      const crc = crc32(data);
      const sz = data.length;

      const lh = new Uint8Array(30 + nameB.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(12, 0x5421, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, sz, true);
      lv.setUint32(22, sz, true);
      lv.setUint16(26, nameB.length, true);
      lh.set(nameB, 30);
      locals.push(lh, data);

      const cd = new Uint8Array(46 + nameB.length);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(14, 0x5421, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, sz, true);
      cv.setUint32(24, sz, true);
      cv.setUint16(28, nameB.length, true);
      cv.setUint32(42, offset, true);
      cd.set(nameB, 46);
      centrals.push(cd);
      offset += lh.length + sz;
    }

    const cdSz = centrals.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSz, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + cdSz + 22);
    let pos = 0;
    for (const p of locals) {
      out.set(p, pos);
      pos += p.length;
    }
    for (const p of centrals) {
      out.set(p, pos);
      pos += p.length;
    }
    out.set(eocd, pos);
    return out;
  }

  function sheetXml(rows) {
    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
    for (let r = 0; r < rows.length; r++) {
      xml += `<row r="${r + 1}">`;
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        const val = row[c];
        const ref = `${colLetter(c)}${r + 1}`;
        if (typeof val === 'number' && Number.isFinite(val)) {
          xml += `<c r="${ref}"><v>${val}</v></c>`;
        } else {
          xml += `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(val)}</t></is></c>`;
        }
      }
      xml += `</row>`;
    }
    xml += `</sheetData></worksheet>`;
    return xml;
  }

  function buildWorkbookXlsx(sheets) {
    const entries = [
      {
        name: '[Content_Types].xml',
        data:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
          sheets
            .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
            .join('') +
          `</Types>`,
      },
      {
        name: '_rels/.rels',
        data:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
          `</Relationships>`,
      },
      {
        name: 'xl/workbook.xml',
        data:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
          sheets.map((s, i) => `<sheet name="${xmlEsc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
          `</sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          sheets
            .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
            .join('') +
          `</Relationships>`,
      },
    ];
    sheets.forEach((s, i) => {
      entries.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows) });
    });
    return buildZip(entries);
  }

  function toCsv(rows) {
    return rows.map((r) => r.map(csvEsc).join(',')).join('\n');
  }

  function exportWellSummaryCsv(wells) {
    const header = [
      'well_id', 'cell_line', 'compound', 'concentration', 'unit', 'control_type', 'bio_rep',
      'total_cells', 'qc_passed_cells', 'qc_pass_rate_pct', 'denominator_count',
      'pct_g0_g1', 'pct_s', 'pct_g2', 'pct_m', 'pct_sub_g1', 'pct_polyploid', 'pct_apoptotic_cc3_pos',
      'count_g0_g1', 'count_s', 'count_g2', 'count_m', 'count_sub_g1', 'count_polyploid', 'count_apoptotic',
    ];
    const rows = [header];
    for (const w of wells || []) {
      rows.push([
        w.wellId, w.cellLine, w.compound, w.concentration ?? '', w.concentrationUnit, w.controlType, w.bioRep,
        w.totalCells, w.qcPassedCells, w.qcPassRatePct, w.denominatorCount,
        w.pctG0G1, w.pctS, w.pctG2, w.pctM, w.pctSubG1, w.pctPolyploid, w.pctApoptotic,
        w.countG0G1, w.countS, w.countG2, w.countM, w.countSubG1, w.countPolyploid, w.countApoptotic,
      ]);
    }
    return toCsv(rows);
  }

  function exportSingleCellCsv(cells) {
    const header = [
      'cell_id', 'well_id', 'field', 'qc_passed', 'qc_reason',
      'dna_raw', 'dna_norm', 'edu_raw', 'ph3_raw', 'cc3_raw',
      'cell_cycle_phase', 'apoptotic_cc3_pos', 'classification_reason',
    ];
    const rows = [header];
    for (const c of cells || []) {
      rows.push([
        c.cellId, c.wellId, c.field, c.qcPassed ? 'true' : 'false', c.qcReason,
        c.dnaRaw, Number.isFinite(c.dnaNorm) ? c.dnaNorm : '', c.eduRaw, c.ph3Raw, c.cc3Raw,
        c.phase, c.apoptotic ? 'true' : 'false', c.reason,
      ]);
    }
    return toCsv(rows);
  }

  function exportPrismCsv(wells, endpoint) {
    const ep = endpoint || 'pctS';
    const treated = (wells || []).filter((w) => w.concentration != null && w.concentration > 0 && w.controlType !== 'excluded');
    const concs = Array.from(new Set(treated.map((w) => w.concentration))).sort((a, b) => a - b);
    const comps = Array.from(new Set(treated.map((w) => w.compound))).sort();
    const maxReps = Math.max(
      1,
      ...comps.flatMap((c) => concs.map((d) => treated.filter((w) => w.compound === c && w.concentration === d).length))
    );
    const header = ['Concentration_uM'];
    for (const comp of comps) {
      for (let r = 1; r <= maxReps; r++) header.push(`${comp}_Rep${r}`);
    }
    const rows = [header];
    for (const d of concs) {
      const row = [d];
      for (const comp of comps) {
        const vals = treated.filter((w) => w.compound === comp && w.concentration === d).map((w) => w[ep]);
        for (let r = 0; r < maxReps; r++) row.push(vals[r] != null ? vals[r] : '');
      }
      rows.push(row);
    }
    return toCsv(rows);
  }

  function exportFullExcelWorkbook(state) {
    const wells = (state.summaries && state.summaries.wells) || [];
    const treatments = (state.summaries && state.summaries.treatments) || [];
    const fits = (state.pharmacology && state.pharmacology.fits) || [];
    const cells = (state.classification && state.classification.cells) || [];

    const wellRows = [
      ['Well', 'Model', 'Compound', 'Conc', 'Unit', 'Role', 'Total Cells', 'QC Passed', 'QC %', 'G0/G1 %', 'S %', 'G2 %', 'M %', 'Sub-G1 %', 'Polyploid %', 'Apoptotic CC3+ %'],
      ...wells.map((w) => [
        w.wellId, w.cellLine, w.compound, w.concentration ?? '', w.concentrationUnit, w.controlType,
        w.totalCells, w.qcPassedCells, w.qcPassRatePct, w.pctG0G1, w.pctS, w.pctG2, w.pctM, w.pctSubG1, w.pctPolyploid, w.pctApoptotic,
      ]),
    ];

    const trtRows = [
      ['Model', 'Compound', 'Conc', 'Unit', 'Role', 'Wells (n)', 'Mean QC Cells', 'Mean G0/G1 %', 'SD G0/G1', 'Mean S %', 'SD S', 'Mean G2 %', 'Mean M %', 'Mean CC3+ %', 'SD CC3+'],
      ...treatments.map((t) => [
        t.cellLine, t.compound, t.concentration ?? '', t.concentrationUnit, t.controlType, t.nWells,
        t.meanQcPassedCells, t.meanPctG0G1, t.sdPctG0G1, t.meanPctS, t.sdPctS, t.meanPctG2, t.meanPctM, t.meanPctApoptotic, t.sdPctApoptotic,
      ]),
    ];

    const pharmRows = [
      ['Model', 'Compound', 'Endpoint', 'Direction', 'Fit OK', 'Rel EC50 (nM)', '95% CI Low (µM)', '95% CI High (µM)', 'GI50 (µM)', 'GR50 (µM)', 'GRmax', 'Emax', 'Hill', 'R²', 'RMSE'],
      ...fits.map((f) => [
        f.cellLine, f.compound, f.endpoint, f.direction || '', f.fitSucceeded ? 'Yes' : 'No',
        f.relativeEc50nM ?? '', f.ec50Ci95LowuM ?? '', f.ec50Ci95HighuM ?? '',
        f.gi50uM ?? '', f.gr50uM ?? '', f.grmax ?? '', f.emaxFitted ?? '', f.hillSlope ?? '', f.rSquared ?? '', f.rmse ?? '',
      ]),
    ];

    const auditRows = [
      ['Parameter', 'Value'],
      ['Application', 'OncoLab Studio — Cell Cycle & Apoptosis Profiler (Browser Edition v1.0)'],
      ['Notice', 'Research Use Only (RUO). 100% client-side local browser computation.'],
      ['Dataset Name', state.datasetName || 'Untitled'],
      ['Timestamp (UTC)', new Date().toISOString()],
      ['Denominator', (state.summaries && state.summaries.denominator) || 'qc_passed'],
      ['Total Cells', (state.qc && state.qc.summary && state.qc.summary.totalCells) || 0],
      ['QC-Passed Cells', (state.qc && state.qc.summary && state.qc.summary.qcPassedCells) || 0],
      ['DNA Calibration G1 Peak (Raw)', (state.dnaCalibration && state.dnaCalibration.g1PeakRaw) || 'N/A'],
      ['DNA Calibration G2/G1 Ratio', (state.dnaCalibration && state.dnaCalibration.g2ToG1Ratio) || 'N/A'],
      ['DNA Calibration G1 CV (%)', (state.dnaCalibration && state.dnaCalibration.g1CvPct) || 'N/A'],
      ['Pharmacology GI50/GR50 Policy', (state.pharmacology && state.pharmacology.gi50Policy) || 'N/A'],
    ];

    const sampleCells = cells.slice(0, 5000);
    const cellRows = [
      ['Cell ID', 'Well', 'QC Passed', 'QC Reason', 'DNA Norm', 'Phase', 'Apoptotic (CC3+)', 'Reason'],
      ...sampleCells.map((c) => [c.cellId, c.wellId, c.qcPassed ? 'true' : 'false', c.qcReason, Number.isFinite(c.dnaNorm) ? c.dnaNorm : '', c.phase, c.apoptotic ? 'true' : 'false', c.reason]),
    ];

    return buildWorkbookXlsx([
      { name: 'Well Summary', rows: wellRows },
      { name: 'Treatment Summary', rows: trtRows },
      { name: 'Pharmacology 4PL', rows: pharmRows },
      { name: 'Single-Cell Sample', rows: cellRows },
      { name: 'Analysis Audit', rows: auditRows },
    ]);
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 500);
  }

  const api = {
    buildWorkbookXlsx,
    exportWellSummaryCsv,
    exportSingleCellCsv,
    exportPrismCsv,
    exportFullExcelWorkbook,
    triggerDownload,
  };

  root.OncoLabProfiler = root.OncoLabProfiler || {};
  root.OncoLabProfiler.Exporter = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
