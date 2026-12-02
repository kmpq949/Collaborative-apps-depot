/**
 * SeneQuant — Zero-Dependency Pure-JS Multi-Sheet Excel (.xlsx), CSV, and JSON Session Exporter
 *
 * Generates standard Office Open XML (.xlsx) workbooks with stored ZIP entries & IEEE CRC-32:
 *  Sheet 1: Plate_Heatmap_Matrix  — 8×12 (96-well) or 16×24 (384-well) matrices for % SA-β-gal+,
 *                                   Mean Blue X-gal OD, H-Score, and Total Cell Count
 *  Sheet 2: Well_Summary          — Complete well-level quantification, grades, hypertrophy ratio, QC
 *  Sheet 3: Group_Stats_QC        — Group means ± SD/SEM, Welch t-test p-values, Z'-factor/SSMD, 4PL EC50/IC50
 *  Sheet 4: Single_Cell_Data      — Per-cell morphometry & SA-β-gal blue intensity across all analyzed wells
 */
(function (root) {
  'use strict';

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function utf8Bytes(str) {
    return new TextEncoder().encode(String(str));
  }

  function xmlEscape(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function colToLetter(colIdx) {
    let s = '';
    let n = colIdx + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function buildZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = utf8Bytes(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : utf8Bytes(entry.data);
      const checksum = crc32(data);
      const size = data.length;

      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0x5421, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);
      localParts.push(localHeader, data);

      const cdHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cdHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x5421, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cdHeader.set(nameBytes, 46);
      centralParts.push(cdHeader);

      offset += localHeader.length + data.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const part of centralParts) centralSize += part.length;

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + centralSize + 22;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of localParts) {
      out.set(part, pos);
      pos += part.length;
    }
    for (const part of centralParts) {
      out.set(part, pos);
      pos += part.length;
    }
    out.set(eocd, pos);
    return out;
  }

  function buildWorksheetXml(rows) {
    let xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.length === 0) continue;
      xml += `<row r="${r + 1}">`;
      for (let c = 0; c < row.length; c++) {
        const val = row[c];
        if (val === null || val === undefined || val === '') continue;
        const ref = `${colToLetter(c)}${r + 1}`;
        if (typeof val === 'number' && Number.isFinite(val)) {
          xml += `<c r="${ref}"><v>${val}</v></c>`;
        } else {
          xml += `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(val)}</t></is></c>`;
        }
      }
      xml += '</row>';
    }
    xml += '</sheetData></worksheet>';
    return xml;
  }

  function buildWorkbookBytes(sheets) {
    const entries = [
      {
        name: '[Content_Types].xml',
        data:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          sheets
            .map(
              (_, i) =>
                `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
            )
            .join('') +
          '</Types>',
      },
      {
        name: '_rels/.rels',
        data:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      },
      {
        name: 'xl/workbook.xml',
        data:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
          sheets
            .map(
              (s, i) =>
                `<sheet name="${xmlEscape(String(s.name).slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
            )
            .join('') +
          '</sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          sheets
            .map(
              (_, i) =>
                `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
            )
            .join('') +
          '</Relationships>',
      },
    ];

    sheets.forEach((s, i) => {
      entries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: buildWorksheetXml(s.rows),
      });
    });

    return buildZip(entries);
  }

  function round(v, d) {
    if (!Number.isFinite(v)) return '';
    const f = Math.pow(10, d);
    return Math.round(v * f) / f;
  }

  function buildMatrixBlock(title, formatSpec, wellMap, accessor) {
    const rows = [[title], ['Row \\ Col', ...formatSpec.cols.map((c) => String(c).padStart(2, '0'))]];
    for (const r of formatSpec.rows) {
      const line = [r];
      for (const c of formatSpec.cols) {
        const id = `${r}${String(c).padStart(2, '0')}`;
        const w = wellMap.get(id);
        line.push(w && !w.excluded ? accessor(w) : '');
      }
      rows.push(line);
    }
    rows.push([]);
    return rows;
  }

  /**
   * Builds the 4-sheet Excel (.xlsx) Uint8Array for 96-well or 384-well SA-β-gal results.
   */
  function generateXlsx(payload) {
    const format = Number(payload.plateFormat) === 384 ? 384 : 96;
    const formatSpec =
      format === 384
        ? {
            rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P'],
            cols: Array.from({ length: 24 }, (_, i) => i + 1),
          }
        : {
            rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
            cols: Array.from({ length: 12 }, (_, i) => i + 1),
          };

    const wellRows = payload.wellRows || [];
    const wellMap = new Map(wellRows.map((w) => [w.wellId, w]));

    // Sheet 1: Plate Heatmap Matrices
    const matrixRows = [
      ['SeneQuant — SA-beta-Gal Single-Cell Plate Analysis Report', `Plate Format: ${format}-Well`, `Exported: ${new Date().toISOString()}`],
      [],
      ...buildMatrixBlock('% SA-beta-Gal Positive Cells (%)', formatSpec, wellMap, (w) => round(w.pctPositive, 2)),
      ...buildMatrixBlock('Mean Single-Cell X-gal Blue OD (All Cells)', formatSpec, wellMap, (w) => round(w.meanBlueIntensityAll, 4)),
      ...buildMatrixBlock('Histochemical H-Score (0-300)', formatSpec, wellMap, (w) => round(w.hScore, 1)),
      ...buildMatrixBlock('Total Detected Single Cells', formatSpec, wellMap, (w) => w.totalCells),
    ];

    // Sheet 2: Well Summary
    const wellSheet = [
      [
        'Well',
        'Group',
        'Role',
        'Dose',
        'Dose_Unit',
        'FOVs',
        'Total_Cells',
        'Positive_Cells',
        'Negative_Cells',
        'Pct_SA_bGal_Positive',
        'H_Score_0_300',
        'Neg_0',
        'Weak_1plus',
        'Mod_2plus',
        'Strong_3plus',
        'Mean_Blue_OD_All',
        'Mean_Blue_OD_Pos',
        'Median_Blue_OD_All',
        'Mean_P90_Blue_OD',
        'Mean_Integrated_OD',
        'Total_Integrated_OD',
        'Mean_Cell_Area_px2',
        'Pos_Cell_Area_px2',
        'Neg_Cell_Area_px2',
        'Hypertrophy_Ratio',
        'Confluency_Pct',
        'QC_Status',
        'Excluded',
      ],
    ];
    for (const w of wellRows) {
      wellSheet.push([
        w.wellId,
        w.group || '',
        w.role || 'sample',
        w.dose != null ? w.dose : '',
        w.dose != null ? w.doseUnit || '' : '',
        w.fovCount || 1,
        w.totalCells,
        w.positiveCells,
        w.negativeCells,
        round(w.pctPositive, 2),
        round(w.hScore, 2),
        w.gradeCounts ? w.gradeCounts.neg : 0,
        w.gradeCounts ? w.gradeCounts.weak : 0,
        w.gradeCounts ? w.gradeCounts.mod : 0,
        w.gradeCounts ? w.gradeCounts.strong : 0,
        round(w.meanBlueIntensityAll, 4),
        round(w.meanBlueIntensityPos, 4),
        round(w.medianBlueIntensityAll, 4),
        round(w.meanP90BlueIntensity, 4),
        round(w.meanIntegratedOD, 2),
        round(w.totalIntegratedOD, 2),
        round(w.meanCellAreaAll, 1),
        round(w.meanCellAreaPos, 1),
        round(w.meanCellAreaNeg, 1),
        round(w.hypertrophyRatio, 3),
        round(w.confluencyPct, 2),
        w.qcFlag || 'OK',
        w.excluded ? 'YES' : 'NO',
      ]);
    }

    // Sheet 3: Group Stats & HTS QC
    const statsSheet = [
      ['Group Comparison Summary', `Metric: ${payload.activeMetricLabel || '% SA-beta-Gal+'}`, `Control: ${(payload.groupSummary && payload.groupSummary.controlGroup) || 'N/A'}`],
      [],
      ['Group', 'Role', 'Dose', 'N_Wells', 'Mean', 'SD', 'SEM', 'CV_Pct', 'Median', 'Welch_pValue', 'Significance'],
    ];
    for (const g of (payload.groupSummary && payload.groupSummary.groups) || []) {
      statsSheet.push([
        g.group,
        g.role || 'sample',
        g.dose != null ? g.dose : '',
        g.n,
        round(g.mean, 4),
        round(g.sd, 4),
        round(g.sem, 4),
        round(g.cv, 2),
        round(g.median, 4),
        Number.isFinite(g.pValue) ? round(g.pValue, 6) : '',
        g.stars || '',
      ]);
    }

    statsSheet.push([]);
    statsSheet.push(['HTS Plate Assay Quality (Pos Ctrl vs Neg Ctrl)']);
    const qc = payload.plateQC;
    if (qc && qc.valid) {
      statsSheet.push(['Z-Prime Factor', round(qc.zPrime, 4), qc.qualityLabel]);
      statsSheet.push(['Signal / Background (S/B)', round(qc.sbRatio, 3)]);
      statsSheet.push(['SSMD', round(qc.ssmd, 3)]);
      statsSheet.push(['Pos Ctrl Mean ± SD (N)', `${round(qc.pos.mean, 3)} ± ${round(qc.pos.sd, 3)} (n=${qc.pos.n})`]);
      statsSheet.push(['Neg Ctrl Mean ± SD (N)', `${round(qc.neg.mean, 3)} ± ${round(qc.neg.sd, 3)} (n=${qc.neg.n})`]);
    } else {
      statsSheet.push(['Status', (qc && qc.reason) || 'Not computed']);
    }

    statsSheet.push([]);
    statsSheet.push(['4PL Dose-Response Fit']);
    const fit = payload.doseFit;
    if (fit && fit.valid) {
      statsSheet.push(['Parameter', fit.direction, round(fit.ec50, 4), payload.doseUnit || '']);
      statsSheet.push(['Hill Slope', round(fit.hill, 4)]);
      statsSheet.push(['Bottom / Top Asymptotes', round(fit.bottom, 3), round(fit.top, 3)]);
      statsSheet.push(['R-Squared', round(fit.rSquared, 4)]);
    } else {
      statsSheet.push(['Status', (fit && fit.reason) || 'Not computed']);
    }

    // Sheet 4: Single-Cell Table
    const cellSheet = [
      [
        'Well',
        'Group',
        'FOV',
        'Cell_ID',
        'Centroid_X',
        'Centroid_Y',
        'Area_px2',
        'Area_um2',
        'Equiv_Diam_px',
        'Circularity',
        'Mean_Xgal_OD',
        'Median_Xgal_OD',
        'P90_Xgal_OD',
        'Max_Xgal_OD',
        'Integrated_Xgal_OD',
        'Blue_Area_Pct',
        'Grade_0_to_3',
        'SA_bGal_Positive',
      ],
    ];
    for (const row of payload.singleCellRows || []) {
      cellSheet.push([
        row.wellId,
        row.group || '',
        row.fovIndex != null ? row.fovIndex + 1 : 1,
        row.id,
        round(row.centroidX, 1),
        round(row.centroidY, 1),
        row.areaPx,
        row.areaUm2 != null ? round(row.areaUm2, 2) : '',
        round(row.equivDiameterPx, 2),
        round(row.circularity, 3),
        round(row.meanXgalOD, 4),
        round(row.medianXgalOD, 4),
        round(row.p90XgalOD, 4),
        round(row.maxXgalOD, 4),
        round(row.integratedXgalOD, 2),
        round(row.blueAreaPct, 2),
        row.grade,
        row.isPositive ? 'YES' : 'NO',
      ]);
    }

    return buildWorkbookBytes([
      { name: 'Plate_Heatmap_Matrix', rows: matrixRows },
      { name: 'Well_Summary', rows: wellSheet },
      { name: 'Group_Stats_QC', rows: statsSheet },
      { name: 'Single_Cell_Data', rows: cellSheet },
    ]);
  }

  function csvCell(v) {
    const s = String(v ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function rowsToCsv(rows) {
    return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  function generateWellCsv(wellRows) {
    const rows = [
      [
        'Well',
        'Group',
        'Role',
        'Dose',
        'Dose_Unit',
        'FOVs',
        'Total_Cells',
        'Positive_Cells',
        'Negative_Cells',
        'Pct_SA_bGal_Positive',
        'H_Score',
        'Neg',
        'Weak_1+',
        'Mod_2+',
        'Strong_3+',
        'Mean_Blue_OD_All',
        'Mean_Blue_OD_Pos',
        'Median_Blue_OD_All',
        'Mean_P90_Blue_OD',
        'Mean_Integrated_OD',
        'Total_Integrated_OD',
        'Mean_Cell_Area_px2',
        'Pos_Cell_Area_px2',
        'Neg_Cell_Area_px2',
        'Hypertrophy_Ratio',
        'Confluency_Pct',
        'QC_Status',
        'Excluded',
      ],
    ];
    for (const w of wellRows || []) {
      rows.push([
        w.wellId,
        w.group || '',
        w.role || 'sample',
        w.dose != null ? w.dose : '',
        w.dose != null ? w.doseUnit || '' : '',
        w.fovCount || 1,
        w.totalCells,
        w.positiveCells,
        w.negativeCells,
        round(w.pctPositive, 2),
        round(w.hScore, 2),
        w.gradeCounts ? w.gradeCounts.neg : 0,
        w.gradeCounts ? w.gradeCounts.weak : 0,
        w.gradeCounts ? w.gradeCounts.mod : 0,
        w.gradeCounts ? w.gradeCounts.strong : 0,
        round(w.meanBlueIntensityAll, 4),
        round(w.meanBlueIntensityPos, 4),
        round(w.medianBlueIntensityAll, 4),
        round(w.meanP90BlueIntensity, 4),
        round(w.meanIntegratedOD, 2),
        round(w.totalIntegratedOD, 2),
        round(w.meanCellAreaAll, 1),
        round(w.meanCellAreaPos, 1),
        round(w.meanCellAreaNeg, 1),
        round(w.hypertrophyRatio, 3),
        round(w.confluencyPct, 2),
        w.qcFlag || 'OK',
        w.excluded ? 'YES' : 'NO',
      ]);
    }
    return rowsToCsv(rows);
  }

  function generateSingleCellCsv(singleCellRows) {
    const rows = [
      [
        'Well',
        'Group',
        'FOV',
        'Cell_ID',
        'Centroid_X',
        'Centroid_Y',
        'Area_px2',
        'Area_um2',
        'Equiv_Diam_px',
        'Circularity',
        'Mean_Xgal_OD',
        'Median_Xgal_OD',
        'P90_Xgal_OD',
        'Max_Xgal_OD',
        'Integrated_Xgal_OD',
        'Blue_Area_Pct',
        'Grade',
        'SA_bGal_Positive',
      ],
    ];
    for (const c of singleCellRows || []) {
      rows.push([
        c.wellId,
        c.group || '',
        c.fovIndex != null ? c.fovIndex + 1 : 1,
        c.id,
        round(c.centroidX, 1),
        round(c.centroidY, 1),
        c.areaPx,
        c.areaUm2 != null ? round(c.areaUm2, 2) : '',
        round(c.equivDiameterPx, 2),
        round(c.circularity, 3),
        round(c.meanXgalOD, 4),
        round(c.medianXgalOD, 4),
        round(c.p90XgalOD, 4),
        round(c.maxXgalOD, 4),
        round(c.integratedXgalOD, 2),
        round(c.blueAreaPct, 2),
        c.grade,
        c.isPositive ? 'YES' : 'NO',
      ]);
    }
    return rowsToCsv(rows);
  }

  const api = {
    generateXlsx,
    generateWellCsv,
    generateSingleCellCsv,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SeneQuant = root.SeneQuant || {};
    root.SeneQuant.Exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
