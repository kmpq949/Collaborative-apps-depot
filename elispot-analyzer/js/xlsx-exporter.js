/**
 * SpotSight — Zero-Dependency Pure-JS CSV, Multi-Sheet Excel (.xlsx), and JSON Exporter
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

  /**
   * Packs an array of { name: string, data: Uint8Array } into a valid standard ZIP Uint8Array (STORE method 0).
   */
  function buildZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = utf8Bytes(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : utf8Bytes(entry.data);
      const checksum = crc32(data);
      const size = data.length;

      // Local File Header (30 bytes + filename)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true); // Local header signature
      lv.setUint16(4, 20, true); // Version needed (2.0)
      lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lv.setUint16(8, 0, true); // Compression = 0 (STORE)
      lv.setUint16(10, 0, true); // Mod time
      lv.setUint16(12, 0x5421, true); // Mod date
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true); // Extra len
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, data);

      // Central Directory Header (46 bytes + filename)
      const cdHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cdHeader.buffer);
      cv.setUint32(0, 0x02014b50, true); // Central dir signature
      cv.setUint16(4, 20, true); // Version made by
      cv.setUint16(6, 20, true); // Version needed
      cv.setUint16(8, 0x0800, true); // UTF-8 flag
      cv.setUint16(10, 0, true); // Compression = 0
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
      cv.setUint32(42, offset, true); // Relative offset of local header
      cdHeader.set(nameBytes, 46);

      centralParts.push(cdHeader);
      offset += localHeader.length + data.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const part of centralParts) centralSize += part.length;

    // End of Central Directory Record (22 bytes)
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

    const totalLen = offset + centralSize + eocd.length;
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

  function buildWorksheetXml(rows) {
    let xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const rowNum = rIdx + 1;
      const isHeader = rIdx === 0;
      xml += `<row r="${rowNum}">`;
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        const val = row[cIdx];
        if (val === null || val === undefined || val === '') continue;
        const ref = `${colToLetter(cIdx)}${rowNum}`;
        const styleAttr = isHeader ? ' s="1"' : '';
        if (typeof val === 'number' && Number.isFinite(val)) {
          xml += `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
        } else {
          xml += `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEscape(val)}</t></is></c>`;
        }
      }
      xml += '</row>';
    }

    xml += '</sheetData></worksheet>';
    return xml;
  }

  /**
   * Builds a multi-sheet .xlsx binary Uint8Array from [{ name: string, rows: Array<Array> }].
   */
  function buildXlsxWorkbook(sheets) {
    const safeSheets = sheets.map((s, idx) => ({
      name: String(s.name || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, '_').slice(0, 31),
      rows: s.rows || [],
    }));

    const contentTypes =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      safeSheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      '</Types>';

    const rootRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    const workbookXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      safeSheets
        .map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('') +
      '</sheets></workbook>';

    const workbookRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      safeSheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('') +
      `<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>';

    // Minimal clean stylesheet: Style 0 = regular, Style 1 = bold header with pale slate fill
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
      '<font><sz val="10"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="10"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '</cellXfs>' +
      '</styleSheet>';

    const entries = [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
      { name: 'xl/styles.xml', data: stylesXml },
    ];

    safeSheets.forEach((s, i) => {
      entries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: buildWorksheetXml(s.rows),
      });
    });

    return buildZip(entries);
  }

  function csvEscape(val) {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function toCsv(rows) {
    return rows.map((row) => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';
  }

  function round(v, d = 2) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '';
    const f = Math.pow(10, d);
    return Math.round(v * f) / f;
  }

  function buildWellRows(wellResults) {
    const header = [
      'Well',
      'Filename',
      'Donor',
      'Group',
      'Role',
      'Cells_Per_Well',
      'QC_Status',
      'Included',
      'Raw_SFU',
      'Neg_Ctrl_Bg_Mean',
      'Net_SFU',
      'Raw_SFU_per_1e6',
      'Net_SFU_per_1e6',
      'Mean_Spot_Area_um2',
      'Mean_Spot_Diam_um',
      'Mean_Spot_OD',
      'Total_Activity_IOD',
      'Confluence_Area_Pct',
      'TNTC_Flag',
      'Notes',
    ];
    const body = wellResults.map((w) => [
      w.wellId,
      w.filename,
      w.donor,
      w.group,
      w.role,
      w.cellsPerWell,
      w.qcStatus,
      w.included ? 'Yes' : 'No',
      w.rawSfu === null ? '' : w.rawSfu,
      round(w.bgMean, 2),
      round(w.netSfu, 2),
      round(w.rawSfuPerMillion, 1),
      round(w.netSfuPerMillion, 1),
      round(w.meanAreaUm2, 1),
      round(w.meanDiameterUm, 1),
      round(w.meanOD, 4),
      round(w.totalIOD, 1),
      round(w.coveragePct, 2),
      w.isTNTC ? 'TNTC' : '',
      w.notes,
    ]);
    return [header, ...body];
  }

  function buildGroupRows(groupStats) {
    const header = [
      'Donor',
      'Group',
      'Role',
      'N_Included',
      'N_Total',
      'Wells',
      'Mean_Raw_SFU',
      'SD_Raw_SFU',
      'CV_Pct',
      'Median_Raw_SFU',
      'Neg_Ctrl_Mean',
      'Mean_Net_SFU',
      'SD_Net_SFU',
      'Mean_Net_SFU_per_1e6',
      'SD_Net_SFU_per_1e6',
      'Stimulation_Index',
      'Response_Call',
      'Mean_Spot_Area_um2',
      'Mean_Total_IOD',
    ];
    const body = groupStats.map((g) => [
      g.donor || 'All',
      g.group,
      g.role,
      g.n,
      g.nTotal,
      g.wellIds.join('; '),
      round(g.meanRaw, 2),
      round(g.sdRaw, 2),
      round(g.cvPct, 1),
      round(g.medianRaw, 2),
      round(g.bgMean, 2),
      round(g.meanNet, 2),
      round(g.sdNet, 2),
      round(g.meanNetPerMillion, 1),
      round(g.sdNetPerMillion, 1),
      round(g.stimulationIndex, 2),
      g.responseCall,
      round(g.meanSpotAreaUm2, 1),
      round(g.meanTotalIOD, 1),
    ]);
    return [header, ...body];
  }

  function buildPlateMatrixRows(wellResults) {
    const byId = new Map(wellResults.map((w) => [w.wellId, w]));
    const rows = [
      ['96-Well Raw SFU Matrix', ...Array.from({ length: 12 }, (_, i) => i + 1)],
    ];
    for (const r of ROWS) {
      const row = [r];
      for (let c = 1; c <= 12; c++) {
        const id = `${r}${String(c).padStart(2, '0')}`;
        const w = byId.get(id);
        row.push(w && w.hasImage && w.qcStatus !== 'excluded' ? w.rawSfu : '');
      }
      rows.push(row);
    }
    rows.push([]);
    rows.push(['96-Well Net SFU per 10^6 Cells Matrix', ...Array.from({ length: 12 }, (_, i) => i + 1)]);
    for (const r of ROWS) {
      const row = [r];
      for (let c = 1; c <= 12; c++) {
        const id = `${r}${String(c).padStart(2, '0')}`;
        const w = byId.get(id);
        row.push(w && w.hasImage && w.qcStatus !== 'excluded' ? round(w.netSfuPerMillion, 1) : '');
      }
      rows.push(row);
    }
    return rows;
  }

  function buildParameterRows(plateName, params, plateQC) {
    return [
      ['Parameter', 'Value'],
      ['Plate Name', plateName],
      ['Export Timestamp (ISO)', new Date().toISOString()],
      ['Instrument Profile', 'Thermo Fisher EVOS M7000 (Brightfield Colorimetric 96-Well)'],
      ['Stain Preset', params.stainPreset],
      ['ROI Detection Mode', params.roiMode],
      ['ROI Edge Margin (%)', params.roiMarginPct],
      ['Detection Sensitivity (Delta-OD)', params.sensitivity],
      ['Min Spot Area (um^2)', params.minSpotAreaUm2],
      ['Max Spot Area (um^2)', params.maxSpotAreaUm2],
      ['Min Circularity', params.minCircularity],
      ['Watershed Splitting Enabled', params.watershedSplit ? 'Yes' : 'No'],
      ['Watershed Split Sensitivity', params.splitSensitivity],
      ['Well Diameter Calibration (um)', params.wellDiameterUm],
      ['TNTC Coverage Threshold (%)', params.tntcCoveragePct],
      ['Analyzed Wells', plateQC.analyzedCount],
      ['Valid Included Wells', plateQC.validCount],
      ['Excluded Wells', plateQC.excludedCount],
      ['Total Counted Spots', plateQC.totalSpots],
      ['Mean Negative Control SFU', round(plateQC.negControlMean, 2)],
      ['Mean Positive Control SFU', round(plateQC.posControlMean, 2)],
      ['Assay Z-Prime Factor', round(plateQC.zPrime, 3)],
      ['Z-Prime Status', plateQC.zPrimeStatus],
    ];
  }

  function buildSpotLevelRows(wellsMap) {
    const header = [
      'Well',
      'Donor',
      'Group',
      'Spot_ID',
      'X_px',
      'Y_px',
      'Area_um2',
      'Diameter_um',
      'Mean_OD',
      'Peak_OD',
      'IOD_Activity',
      'Circularity',
      'Watershed_Split',
      'Manual_Edit',
    ];
    const rows = [header];
    for (const [wellId, w] of wellsMap.entries()) {
      if (!w.hasImage || !w.spots || !w.spots.length) continue;
      for (const s of w.spots) {
        rows.push([
          wellId,
          w.donor || '',
          w.group || '',
          s.id,
          round(s.x, 1),
          round(s.y, 1),
          round(s.areaUm2, 1),
          round(s.diameterUm, 1),
          round(s.meanOD, 4),
          round(s.peakOD, 4),
          round(s.iod, 1),
          round(s.circularity, 3),
          s.split ? 'Yes' : 'No',
          s.manual ? 'Yes' : 'No',
        ]);
      }
    }
    return rows;
  }

  /**
   * Generates a complete 4-sheet .xlsx workbook Uint8Array for an ELISPOT plate analysis.
   */
  function generatePlateXlsx(plateName, statsResult, params) {
    const sheets = [
      { name: 'Summary_Stats', rows: buildGroupRows(statsResult.groupStats) },
      { name: 'Well_Results', rows: buildWellRows(statsResult.wellResults) },
      { name: 'Plate_Matrix_96', rows: buildPlateMatrixRows(statsResult.wellResults) },
      { name: 'Analysis_Params', rows: buildParameterRows(plateName, params, statsResult.plateQC) },
    ];
    return buildXlsxWorkbook(sheets);
  }

  const api = {
    buildZip,
    buildXlsxWorkbook,
    toCsv,
    buildWellRows,
    buildGroupRows,
    buildPlateMatrixRows,
    buildParameterRows,
    buildSpotLevelRows,
    generatePlateXlsx,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SpotSight = root.SpotSight || {};
    root.SpotSight.Exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
