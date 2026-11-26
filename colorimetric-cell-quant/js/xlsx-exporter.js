/**
 * ChromaQuant — Zero-Dependency Pure-JS Multi-Sheet Excel (.xlsx), CSV, and JSON Session Exporter
 *
 * Generates standard Office Open XML (.xlsx) workbooks using stored ZIP entries with IEEE CRC-32,
 * opening cleanly in Microsoft Excel, Google Sheets, LibreOffice Calc, and Apple Numbers
 * without requiring any external CDN or backend libraries.
 */
(function (root) {
  'use strict';

  const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  // Precomputed IEEE 802.3 CRC-32 table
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

    const totalLen = centralOffset + centralSize + 22;
    const result = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of localParts) {
      result.set(p, pos);
      pos += p.length;
    }
    for (const p of centralParts) {
      result.set(p, pos);
      pos += p.length;
    }
    result.set(eocd, pos);
    return result;
  }

  function buildWorksheetXML(sheet) {
    const rows = sheet.rows || [];
    const colWidths = sheet.colWidths || [];
    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
    xml += `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`;

    if (colWidths.length > 0) {
      xml += `<cols>`;
      colWidths.forEach((w, idx) => {
        xml += `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`;
      });
      xml += `</cols>`;
    }

    xml += `<sheetData>`;
    rows.forEach((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = sheet.headerRows ? sheet.headerRows.includes(rIdx) : rIdx === 0;
      xml += `<row r="${rowNum}">`;
      row.forEach((cell, cIdx) => {
        if (cell === null || cell === undefined || cell === '') return;
        const ref = `${colToLetter(cIdx)}${rowNum}`;
        const styleAttr = isHeader ? ' s="1"' : '';
        if (typeof cell === 'number' && Number.isFinite(cell)) {
          xml += `<c r="${ref}"${styleAttr}><v>${cell}</v></c>`;
        } else {
          xml += `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEscape(cell)}</t></is></c>`;
        }
      });
      xml += `</row>`;
    });
    xml += `</sheetData></worksheet>`;
    return xml;
  }

  function buildXlsxWorkbook(sheets) {
    const safeSheets = sheets.map((s, idx) => ({
      ...s,
      name: String(s.name || `Sheet${idx + 1}`)
        .replace(/[\\/?*[\]:]/g, ' ')
        .trim()
        .slice(0, 31),
    }));

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n  ')}
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${safeSheets
      .map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('\n    ')}
  </sheets>
</workbook>`;

    const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${safeSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('\n  ')}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF9F1239"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

    const entries = [
      { name: '[Content_Types].xml', data: utf8Bytes(contentTypes) },
      { name: '_rels/.rels', data: utf8Bytes(rootRels) },
      { name: 'xl/workbook.xml', data: utf8Bytes(workbookXml) },
      { name: 'xl/_rels/workbook.xml.rels', data: utf8Bytes(workbookRels) },
      { name: 'xl/styles.xml', data: utf8Bytes(stylesXml) },
    ];

    safeSheets.forEach((s, i) => {
      entries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: utf8Bytes(buildWorksheetXML(s)),
      });
    });

    return buildZip(entries);
  }

  function round(v, digits) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '';
    const f = Math.pow(10, digits);
    return Math.round(v * f) / f;
  }

  function csvEscape(v) {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function rowsToCSV(rows) {
    return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  }

  /**
   * Builds all 5 worksheets for the ChromaQuant Multi-Sheet Excel (.xlsx) export.
   */
  function buildChromaQuantWorkbook(reportData) {
    const { plateName, concUnit, analysisParams, curveConfig, results } = reportData;
    const { curve, wells, groupSummaries, controls } = results;
    const unit = concUnit || 'µg/mL';
    const scaleTag = analysisParams.signalScale === 'au' ? 'AU' : 'OD';
    const loadedWells = wells.filter((w) => w.hasImage);
    const excludedCount = loadedWells.filter((w) => w.excluded).length;
    const flaggedCount = loadedWells.filter((w) => (w.qcFlags || []).length > 0).length;

    // Sheet 1: Summary & Curve Fit
    const summaryRows = [
      ['Parameter', 'Value', 'Notes'],
      ['Plate Name', plateName || 'Untitled_Plate', 'ChromaQuant EVOS M7000 Whole-Cell Analyzer'],
      ['Export Timestamp', new Date().toISOString(), '100% Local Client-Side Analysis'],
      ['Stain / Chromogen Preset', analysisParams.stainPreset, 'Background-subtracted colorimetric quantification'],
      ['Signal Scale', analysisParams.signalScale === 'au' ? 'Background-Subtracted Intensity (AU, 0–255)' : 'Beer-Lambert Optical Density (OD)', ''],
      ['Background Subtraction Mode', analysisParams.backgroundMode, 'Local illumination shading correction'],
      ['ROI Detection Mode', `${analysisParams.roiMode} (margin ${analysisParams.roiMarginPct}%)`, ''],
      ['Segmentation Threshold', `${analysisParams.thresholdMethod} (sensitivity ${analysisParams.thresholdSensitivity}x)`, `Min region ${analysisParams.minCellAreaPx} px`],
      ['Wells Loaded / Excluded / Flagged', `${loadedWells.length} / ${excludedCount} / ${flaggedCount}`, ''],
      ['Blank Subtraction Enabled', curveConfig.subtractBlank ? 'Yes' : 'No', `Baseline wells: ${curve.blankBaseline.wellIds.join(', ') || 'None'}`],
      ['Blank Baseline Mean Int', round(curve.blankBaseline.values.wholeCellMeanIntensity, 4), scaleTag],
      ['Blank Baseline Integrated Int', round(curve.blankBaseline.values.wholeCellIntegratedIntensity, 2), `${scaleTag}·px`],
      ['Standard Curve Response Metric', curve.metricKey, ''],
      ['Standard Curve Model', curve.valid ? curve.modelLabel : 'Not Fitted', curve.fallbackNote || ''],
      ['Curve Equation', curve.valid ? curve.equation : '', ''],
      ['R² (Coefficient of Determination)', curve.valid ? round(curve.r2, 5) : '', ''],
      ['Adjusted R²', curve.valid ? round(curve.adjR2, 5) : '', ''],
      ['RMSE', curve.valid ? round(curve.rmse, 4) : '', ''],
      ['Standards Included / Excluded', `${curve.includedCount} / ${curve.excludedCount}`, ''],
      ['Standard Recovery Pass (80–120%)', curve.valid ? `${curve.recoveryPassCount} / ${curve.recoveryEvalCount}` : '', ''],
      ['Dynamic Range (LLOQ – ULOQ)', curve.valid ? `${curve.lloq} – ${curve.uloq} ${unit}` : '', ''],
      ["Assay Z'-Factor (Pos vs Neg)", controls.zPrime !== null ? round(controls.zPrime, 4) : '', controls.zPrime >= 0.5 ? 'Excellent (>= 0.5)' : ''],
      ['Signal-to-Background (Pos / Neg)', controls.signalToBackground !== null ? round(controls.signalToBackground, 2) : '', ''],
    ];

    // Sheet 2: Well Data (96-Well)
    const wellHeader = [
      'Well',
      'Role',
      'Group / Condition',
      `Nominal Conc (${unit})`,
      'Dilution',
      'QC Status',
      'Exclusion Reason',
      `Whole-Cell Mean (${scaleTag})`,
      `Whole-Cell Integrated (${scaleTag}·px)`,
      `Net Whole-Cell Mean (${scaleTag})`,
      `Net Whole-Cell Integrated (${scaleTag}·px)`,
      'Whole-Cell Area (px)',
      'Whole-Cell Area (%)',
      `Well Mean (${scaleTag})`,
      `Interpolated Conc (${unit})`,
      'Range Status',
      'Background Lum (I0)',
      'Fields',
      'QC Flags',
      'Source Filename',
    ];
    const wellRows = [wellHeader];
    for (const w of wells) {
      const m = w.metrics;
      wellRows.push([
        w.wellId,
        w.role,
        w.group || '',
        w.conc === null || w.conc === undefined ? '' : Number(w.conc),
        w.dilution ?? 1,
        !w.hasImage ? 'No Image' : w.excluded ? 'Excluded' : (w.qcFlags || []).length > 0 ? 'Flagged' : 'Valid',
        w.excludeReason || '',
        m ? round(m.wholeCellMeanIntensity, 4) : '',
        m ? round(m.wholeCellIntegratedIntensity, 2) : '',
        w.netMeanIntensity !== null ? round(w.netMeanIntensity, 4) : '',
        w.netIntegratedIntensity !== null ? round(w.netIntegratedIntensity, 2) : '',
        m ? m.wholeCellAreaPx : '',
        m ? round(m.wholeCellAreaPct, 2) : '',
        m ? round(m.wellMeanIntensity, 4) : '',
        w.interpolatedConc !== null ? round(w.interpolatedConc, 3) : '',
        w.rangeStatus || '',
        m && m.backgroundRGB ? round(m.backgroundRGB.lum, 1) : '',
        m ? m.fieldCount || 1 : '',
        (w.qcFlags || []).map((f) => f.label).join('; '),
        w.filename || '',
      ]);
    }

    // Sheet 3: Standard Curve
    const stdRows = [
      [
        'Well',
        `Nominal Conc (${unit})`,
        'Observed Response',
        'Fitted Response',
        'Residual (Obs - Fit)',
        'Residual (% Bias)',
        `Back-Calc Conc (${unit})`,
        '% Recovery',
        'Spec (80–120%)',
        'Status',
        'Exclusion Reason',
      ],
    ];
    for (const pt of curve.points || []) {
      stdRows.push([
        pt.wellId,
        pt.conc,
        round(pt.observed, 4),
        pt.predicted !== undefined ? round(pt.predicted, 4) : '',
        pt.residual !== undefined ? round(pt.residual, 4) : '',
        pt.pctError !== null && pt.pctError !== undefined ? round(pt.pctError, 2) : '',
        pt.backCalcConc !== null && pt.backCalcConc !== undefined ? round(pt.backCalcConc, 3) : '',
        pt.pctRecovery !== null && pt.pctRecovery !== undefined ? round(pt.pctRecovery, 1) : '',
        pt.excluded ? 'Excluded' : pt.withinSpec ? 'Pass' : 'Out of Spec',
        pt.excluded ? 'Excluded' : 'Included',
        pt.excludeReason || '',
      ]);
    }

    // Sheet 4: Group Statistics
    const grpRows = [
      [
        'Role',
        'Group / Condition',
        'n Valid',
        'n Total',
        `Mean Whole-Cell Mean (${scaleTag})`,
        `SD Whole-Cell Mean`,
        `Mean Integrated (${scaleTag}·px)`,
        `SD Integrated`,
        'Mean Cell Area (%)',
        'CV% (Active Metric)',
        `Mean Conc (${unit})`,
        `SD Conc (${unit})`,
        'Fold vs Neg Ctrl',
        '% Inhibition vs Pos Ctrl',
        "Welch's p-value",
        'Comparison',
      ],
    ];
    for (const g of groupSummaries) {
      grpRows.push([
        g.role,
        g.group,
        g.nValid,
        g.nTotal,
        round(g.meanWholeCellMean, 4),
        round(g.sdWholeCellMean, 4),
        round(g.meanWholeCellInt, 2),
        round(g.sdWholeCellInt, 2),
        round(g.meanAreaPct, 2),
        round(g.cvActive, 2),
        g.meanConc !== null ? round(g.meanConc, 3) : '',
        g.meanConc !== null ? round(g.sdConc, 3) : '',
        g.foldVsNeg !== null ? round(g.foldVsNeg, 3) : '',
        g.pctInhibition !== null ? round(g.pctInhibition, 2) : '',
        g.statsTest ? round(g.statsTest.pValue, 5) : '',
        g.statsTest ? g.statsTest.vs : '',
      ]);
    }

    // Sheet 5: Plate Matrices (4 clean 8x12 grids)
    const wellLookup = new Map(wells.map((w) => [w.wellId, w]));
    const matrixRows = [];
    const headerRowIndices = [];

    function appendMatrix(title, extractor, digits) {
      if (matrixRows.length > 0) matrixRows.push([]);
      headerRowIndices.push(matrixRows.length);
      matrixRows.push([title, '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']);
      for (const r of ROWS) {
        const rowArr = [r];
        for (let c = 1; c <= 12; c++) {
          const id = `${r}${String(c).padStart(2, '0')}`;
          const w = wellLookup.get(id);
          if (!w || !w.hasImage || w.excluded) {
            rowArr.push(w && w.excluded ? 'EXCL' : '');
          } else {
            const v = extractor(w);
            rowArr.push(v !== null && v !== undefined && Number.isFinite(v) ? round(v, digits) : '');
          }
        }
        matrixRows.push(rowArr);
      }
    }

    appendMatrix(`Net Whole-Cell Integrated Intensity (${scaleTag}·px)`, (w) => w.netIntegratedIntensity, 1);
    appendMatrix(`Net Whole-Cell Mean Intensity (${scaleTag})`, (w) => w.netMeanIntensity, 4);
    appendMatrix(`Interpolated Concentration (${unit})`, (w) => w.interpolatedConc, 2);
    appendMatrix('Whole-Cell Area (%)', (w) => w.metrics && w.metrics.wholeCellAreaPct, 1);

    const bytes = buildXlsxWorkbook([
      { name: 'Summary & Curve Fit', rows: summaryRows, colWidths: [34, 38, 42], headerRows: [0] },
      { name: 'Well Data (96-Well)', rows: wellRows, colWidths: [8, 12, 22, 16, 10, 11, 22, 18, 20, 18, 22, 16, 16, 15, 18, 13, 15, 8, 24, 34], headerRows: [0] },
      { name: 'Standard Curve', rows: stdRows, colWidths: [8, 16, 18, 18, 18, 16, 18, 13, 14, 12, 24], headerRows: [0] },
      { name: 'Group Statistics', rows: grpRows, colWidths: [12, 24, 9, 9, 20, 16, 20, 16, 16, 16, 16, 16, 15, 20, 15, 14], headerRows: [0] },
      { name: 'Plate Matrices', rows: matrixRows, colWidths: [40, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10], headerRows: headerRowIndices },
    ]);

    return {
      bytes,
      wellCSV: rowsToCSV(wellRows),
      groupCSV: rowsToCSV(grpRows),
    };
  }

  const api = {
    crc32,
    buildZip,
    buildXlsxWorkbook,
    rowsToCSV,
    buildChromaQuantWorkbook,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChromaQuant = root.ChromaQuant || {};
    root.ChromaQuant.XlsxExporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
