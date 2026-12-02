/**
 * CrystalPlate — Zero-Dependency Multi-Sheet Excel (.xlsx), CSV & Session JSON Exporter
 *
 * Generates standard Office Open XML (.xlsx) workbooks with 4 structured sheets:
 *   1. Well Results
 *   2. Group Summary & Stats
 *   3. Colony Catalog
 *   4. Analysis Audit
 * Uses stored ZIP entries with IEEE 802.3 CRC-32 — opens cleanly in Excel, Google Sheets,
 * LibreOffice Calc, and Numbers with zero external dependencies.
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

  function csvEscape(val) {
    if (val == null) return '';
    const s = String(val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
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

  function roundVal(v, digits) {
    if (v == null || !Number.isFinite(v)) return '';
    const f = Math.pow(10, digits);
    return Math.round(v * f) / f;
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
      offset += localHeader.length + size;
    }

    const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + cdSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of localParts) {
      out.set(p, pos);
      pos += p.length;
    }
    for (const p of centralParts) {
      out.set(p, pos);
      pos += p.length;
    }
    out.set(eocd, pos);
    return out;
  }

  function buildSheetXml(rows, colWidths) {
    let xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`;

    if (colWidths && colWidths.length) {
      xml += `<cols>`;
      colWidths.forEach((w, i) => {
        xml += `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
      });
      xml += `</cols>`;
    }

    xml += `<sheetData>`;
    rows.forEach((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = rIdx === 0;
      xml += `<row r="${rowNum}">`;
      row.forEach((val, cIdx) => {
        const ref = `${colToLetter(cIdx)}${rowNum}`;
        const styleAttr = isHeader ? ` s="1"` : '';
        if (val === '' || val == null) {
          xml += `<c r="${ref}"${styleAttr}/>`;
        } else if (typeof val === 'number' && Number.isFinite(val)) {
          xml += `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
        } else {
          xml += `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEscape(val)}</t></is></c>`;
        }
      });
      xml += `</row>`;
    });
    xml += `</sheetData></worksheet>`;
    return xml;
  }

  function buildWellRows(state) {
    const header = [
      'Well ID',
      'Row',
      'Col',
      'Role',
      'Condition',
      'Dose',
      'Dose Unit',
      'Cells Seeded',
      'Included',
      'Area Covered (%)',
      'Stained Area (mm2)',
      'Colony Intensity (%)',
      'Mean Stained OD',
      'Mean Well OD',
      'Integrated OD',
      'Norm. Survival % (Area)',
      'Norm. Survival % (IOD)',
      'Colony Count',
      'Mean Colony Area (mm2)',
      'Median Colony Diam (mm)',
      'Plating Eff (%)',
      'Surviving Fraction',
      'Bg RGB',
      'QC Flags',
    ];

    const wells = state.stats && state.stats.wells ? state.stats.wells : [];
    const rows = [header];
    for (const w of wells) {
      rows.push([
        w.id,
        w.row + 1,
        w.col + 1,
        w.role,
        w.condition,
        w.dose != null ? w.dose : '',
        w.doseUnit || '',
        w.cellsSeeded != null ? w.cellsSeeded : '',
        w.excluded ? 'No' : 'Yes',
        roundVal(w.areaPct, 2),
        roundVal(w.stainedAreaMm2, 2),
        roundVal(w.colonyIntensityPct, 2),
        roundVal(w.meanStainedOD, 4),
        roundVal(w.meanWellOD, 4),
        roundVal(w.integratedOD, 2),
        roundVal(w.normAreaSurvivalPct, 2),
        roundVal(w.normIodSurvivalPct, 2),
        w.colonyCount,
        roundVal(w.meanColonyAreaMm2, 3),
        roundVal(w.medianColonyDiameterMm, 3),
        roundVal(w.platingEfficiencyPct, 2),
        roundVal(w.survivingFraction, 4),
        w.bgRGB ? `${w.bgRGB.r},${w.bgRGB.g},${w.bgRGB.b}` : '',
        (w.qcFlags || []).join('; '),
      ]);
    }
    return rows;
  }

  function buildGroupRows(state) {
    const header = [
      'Condition',
      'Role',
      'Dose',
      'Dose Unit',
      'N Wells',
      'Well IDs',
      'Area % Mean',
      'Area % SD',
      'Area CV (%)',
      'Colony Intensity % Mean',
      'Integrated OD Mean',
      'Integrated OD SD',
      'Norm. Survival % (IOD) Mean',
      'Norm. Survival SD',
      'Colony Count Mean',
      'Colony Count SD',
      'Surviving Fraction Mean',
      'Welch p-value vs Control',
      'Significance',
    ];

    const groups = state.stats && state.stats.groups ? state.stats.groups : [];
    const rows = [header];
    for (const g of groups) {
      rows.push([
        g.condition,
        g.role,
        g.dose != null ? g.dose : '',
        g.doseUnit || '',
        g.n,
        (g.wellIds || []).join(', '),
        roundVal(g.areaPctMean, 2),
        roundVal(g.areaPctSD, 2),
        roundVal(g.areaPctCV, 2),
        roundVal(g.colonyIntensityMean, 2),
        roundVal(g.integratedODMean, 2),
        roundVal(g.integratedODSD, 2),
        roundVal(g.normIodSurvivalMean, 2),
        roundVal(g.normIodSurvivalSD, 2),
        roundVal(g.colonyCountMean, 2),
        roundVal(g.colonyCountSD, 2),
        roundVal(g.survivingFractionMean, 4),
        g.welch && g.welch.pValue != null ? roundVal(g.welch.pValue, 6) : '',
        g.welch ? g.welch.stars : '',
      ]);
    }
    return rows;
  }

  function buildColonyRows(state) {
    const header = [
      'Colony #',
      'Well ID',
      'Condition',
      'Centroid X (px)',
      'Centroid Y (px)',
      'Area (px2)',
      'Area (mm2)',
      'Equiv. Diameter (mm)',
      'Mean OD',
      'Integrated OD',
      'Max OD',
      'Circularity',
      'Watershed Split',
    ];

    const wellCond = new Map();
    for (const w of state.stats?.wells || []) {
      wellCond.set(w.id, w.condition);
    }

    const colonies = state.analysis && state.analysis.colonies ? state.analysis.colonies : [];
    const rows = [header];
    for (const c of colonies) {
      rows.push([
        c.id,
        c.wellId,
        wellCond.get(c.wellId) || c.wellId,
        roundVal(c.cx, 1),
        roundVal(c.cy, 1),
        c.areaPx,
        roundVal(c.areaMm2, 3),
        roundVal(c.equivDiameterMm, 3),
        roundVal(c.meanOD, 4),
        roundVal(c.integratedOD, 2),
        roundVal(c.maxOD, 4),
        roundVal(c.circularity, 3),
        c.wasSplit ? 'Yes' : 'No',
      ]);
    }
    return rows;
  }

  function buildAuditRows(state) {
    const grid = state.grid || {};
    const analysis = state.analysis || {};
    const params = state.params || {};
    const stats = state.stats || {};
    const dr = stats.doseResponse;

    return [
      ['Parameter', 'Value'],
      ['Application', 'CrystalPlate — Crystal Violet 6-Well & 12-Well Plate Analyzer v1.0'],
      ['Export Timestamp (ISO)', new Date().toISOString()],
      ['Image Source', state.imageMeta?.name || 'Untitled Plate'],
      ['Image Dimensions (px)', state.imageMeta ? `${state.imageMeta.width} x ${state.imageMeta.height}` : ''],
      ['Plate Format', grid.format || ''],
      ['Orientation', grid.orientation || 'landscape'],
      ['Physical Well Diameter (mm)', roundVal(grid.wellDiameterMm, 2)],
      ['Scale Calibration (mm/px)', roundVal(analysis.mmPerPx, 5)],
      ['Inner Well Margin Exclusion (%)', roundVal(grid.marginPct, 1)],
      ['Grid Tilt Angle (deg)', roundVal(grid.angleDeg, 2)],
      ['Optical Stain Mode', params.opticalMode || 'cv-spectral'],
      ['Background Normalization Mode', params.bgMode || 'adaptive-hybrid'],
      ['Threshold Method', params.thresholdMethod || 'otsu'],
      ['Applied OD Threshold', roundVal(analysis.thresholdUsed, 4)],
      ['Threshold Fine-Tune Offset', roundVal(params.thresholdOffset, 3)],
      ['Min Colony Area (mm2)', roundVal(params.minColonyAreaMm2, 3)],
      ['Despeckle Noise Filter', params.despeckle ? 'Enabled' : 'Disabled'],
      ['Watershed Colony Splitting', params.splitColonies ? `Enabled (Sensitivity ${params.watershedSensitivity})` : 'Disabled'],
      ['Control Mean % Area', roundVal(stats.baselines?.ctrlAreaRaw, 2)],
      ['Control Mean Integrated OD', roundVal(stats.baselines?.ctrlIODRaw, 2)],
      ['4PL Dose-Response IC50', dr ? `${roundVal(dr.ic50, 4)} ${stats.doseUnit || ''}`.trim() : 'N/A'],
      ['4PL Curve Fit R2', dr ? roundVal(dr.r2, 4) : 'N/A'],
      ['4PL Hill Slope', dr ? roundVal(dr.hillSlope, 3) : 'N/A'],
    ];
  }

  function buildWellCsv(state) {
    const rows = buildWellRows(state);
    return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  }

  function buildXlsxWorkbook(state) {
    const sheets = [
      {
        name: 'Well Results',
        rows: buildWellRows(state),
        widths: [10, 6, 6, 12, 20, 10, 10, 13, 10, 16, 17, 18, 15, 14, 15, 20, 20, 13, 20, 21, 15, 17, 14, 24],
      },
      {
        name: 'Group Summary & Stats',
        rows: buildGroupRows(state),
        widths: [20, 11, 10, 10, 9, 16, 13, 11, 12, 20, 17, 15, 22, 16, 16, 14, 20, 20, 12],
      },
      {
        name: 'Colony Catalog',
        rows: buildColonyRows(state),
        widths: [10, 10, 18, 14, 14, 12, 12, 18, 12, 14, 12, 12, 15],
      },
      {
        name: 'Analysis Audit',
        rows: buildAuditRows(state),
        widths: [34, 48],
      },
    ];

    const contentTypes =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      `</Types>`;

    const rootRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`;

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      sheets
        .map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('') +
      `</sheets>` +
      `</workbook>`;

    const wbRels =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`;

    const stylesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="3">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
      `</cellXfs>` +
      `</styleSheet>`;

    const entries = [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
      { name: 'xl/styles.xml', data: stylesXml },
    ];

    sheets.forEach((s, i) => {
      entries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: buildSheetXml(s.rows, s.widths),
      });
    });

    return buildZip(entries);
  }

  function serializeSession(state) {
    return JSON.stringify(
      {
        schema: 'crystalplate-session-v1',
        savedAt: new Date().toISOString(),
        imageMeta: state.imageMeta || null,
        demoId: state.demoId || null,
        grid: state.grid || null,
        params: state.params || null,
        plateMap: state.plateMap || {},
        display: state.display || {},
        activeMetric: state.activeMetric || 'areaPct',
      },
      null,
      2
    );
  }

  function parseSession(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || parsed.schema !== 'crystalplate-session-v1') {
      throw new Error('Unrecognized session file (expected crystalplate-session-v1).');
    }
    return parsed;
  }

  const api = {
    buildWellRows,
    buildGroupRows,
    buildColonyRows,
    buildAuditRows,
    buildWellCsv,
    buildXlsxWorkbook,
    serializeSession,
    parseSession,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.Exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
