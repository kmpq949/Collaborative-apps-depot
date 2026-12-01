/**
 * BlotQuant — Zero-Dependency Multi-Sheet Excel (.xlsx), CSV, and JSON Session Exporter
 *
 * Generates standard Office Open XML (.xlsx) workbooks using stored ZIP entries with IEEE CRC-32,
 * opening cleanly in Microsoft Excel, Google Sheets, LibreOffice Calc, and Apple Numbers
 * with zero external runtime libraries.
 */
(function (root) {
  'use strict';

  // IEEE 802.3 CRC-32 lookup table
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

    const totalSize = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalSize);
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
    const colsXml =
      colWidths && colWidths.length
        ? `<cols>${colWidths
            .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
            .join('')}</cols>`
        : '';

    const rowsXml = rows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cellsXml = row
          .map((cell, cIdx) => {
            if (cell === null || cell === undefined || cell === '') return '';
            const ref = `${colToLetter(cIdx)}${rNum}`;
            const style = rIdx === 0 ? ' s="1"' : '';
            if (typeof cell === 'number' && Number.isFinite(cell)) {
              return `<c r="${ref}"${style}><v>${cell}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"${style}><is><t>${xmlEscape(cell)}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cellsXml}</row>`;
      })
      .join('');

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      colsXml +
      `<sheetData>${rowsXml}</sheetData>` +
      `</worksheet>`
    );
  }

  function roundNum(v, digits) {
    if (v == null || !Number.isFinite(v)) return '';
    const f = Math.pow(10, digits);
    return Math.round(v * f) / f;
  }

  /**
   * Formats all quantified bands as a tabular matrix (header + rows).
   */
  function buildBandTableRows(state) {
    const laneMap = new Map((state.lanes || []).map((l) => [l.id, l]));
    const rowMap = new Map((state.rows || []).map((r) => [r.id, r]));

    const header = [
      'Band ID',
      'Lane #',
      'Lane Name',
      'Group',
      'Target Row',
      'Area (px²)',
      'Raw Volume',
      'Background Total',
      'Bg Mean',
      'Net Volume (Bg-Sub)',
      'Signed Net Volume',
      'Mean Net Intensity',
      'Peak Net Signal',
      'SNR',
      'Rf',
      'Est. MW (kDa)',
      'Normalized Signal',
      'Fold Change vs Ctrl',
      'Saturated (%)',
      'Saturation QC',
    ];

    const body = (state.bands || []).map((b) => {
      const lane = laneMap.get(b.laneId);
      const row = rowMap.get(b.rowId);
      return [
        b.id,
        lane ? lane.index + 1 : '',
        lane ? lane.name : b.laneId,
        lane ? lane.group : '',
        b.rowId === 'row-ladder' ? 'MW Ladder' : row ? row.name : 'Unassigned',
        b.area,
        roundNum(b.rawVolume, 2),
        roundNum(b.bgTotal, 2),
        roundNum(b.bgMean, 2),
        roundNum(b.netVolume, 2),
        roundNum(b.signedNetVolume, 2),
        roundNum(b.meanNetIntensity, 2),
        roundNum(b.peakNet, 2),
        roundNum(b.snr, 2),
        roundNum(b.rf, 4),
        b.estimatedMwKda != null ? roundNum(b.estimatedMwKda, 1) : '',
        b.normalizedSignal != null ? roundNum(b.normalizedSignal, 4) : '',
        b.foldChange != null ? roundNum(b.foldChange, 4) : '',
        roundNum(b.saturatedPct, 2),
        b.isSaturated ? 'SATURATED' : 'OK',
      ];
    });

    return [header, ...body];
  }

  function buildNormalizedTableRows(state) {
    const header = [
      'Target Row',
      'Lane #',
      'Lane Name',
      'Group',
      'Net Volume (Bg-Sub)',
      'Loading Control Volume',
      'Normalized Ratio',
      'Fold Change vs Ctrl',
      'Saturation QC',
    ];
    const body = [];
    for (const rr of state.perRowResults || []) {
      for (const e of rr.entries) {
        body.push([
          rr.row.name,
          e.laneIndex + 1,
          e.laneName,
          e.group,
          roundNum(e.netVolume, 2),
          e.loadingVolume != null ? roundNum(e.loadingVolume, 2) : '',
          e.normalized != null ? roundNum(e.normalized, 4) : '',
          e.foldChange != null ? roundNum(e.foldChange, 4) : '',
          e.band && e.band.isSaturated ? 'SATURATED' : 'OK',
        ]);
      }
    }
    return [header, ...body];
  }

  function buildGroupStatsRows(state) {
    const header = [
      'Target Row',
      'Group',
      'Role',
      'n',
      'Mean Normalized',
      'SD',
      'SEM',
      '%CV',
      'Mean Fold Change',
      'Fold SD',
      'Fold SEM',
      'Welch p-value vs Ctrl',
    ];
    const body = (state.groupStats || []).map((g) => [
      g.rowName,
      g.group,
      g.isReference ? 'Control Reference' : 'Treatment',
      g.n,
      g.mean != null ? roundNum(g.mean, 4) : '',
      g.sd != null ? roundNum(g.sd, 4) : '',
      g.sem != null ? roundNum(g.sem, 4) : '',
      g.cvPct != null ? roundNum(g.cvPct, 2) : '',
      g.meanFold != null ? roundNum(g.meanFold, 4) : '',
      g.sdFold != null ? roundNum(g.sdFold, 4) : '',
      g.semFold != null ? roundNum(g.semFold, 4) : '',
      g.pValue != null ? roundNum(g.pValue, 5) : '',
    ]);
    return [header, ...body];
  }

  function buildAuditRows(state) {
    const p = state.params || {};
    const img = state.imageMeta || {};
    const norm = state.normConfig || {};
    return [
      ['Parameter', 'Value'],
      ['Application', 'BlotQuant — Western Blot Auto-Band & Densitometry Studio'],
      ['Export Timestamp (ISO)', new Date().toISOString()],
      ['Image File', img.fileName || 'Untitled'],
      ['Dimensions (W × H)', `${img.width || 0} × ${img.height || 0}`],
      ['Bit Depth', `${img.bitsPerSample || 8}-bit (Max ${img.maxPossible || 255})`],
      ['Channel', state.channel || 'gray'],
      ['Polarity', state.polarity || 'dark-on-light'],
      ['Rotation / Deskew', `${(state.transform && state.transform.rotate90 ? state.transform.rotate90 * 90 : 0)}° + ${(state.transform && state.transform.fineAngleDeg) || 0}°`],
      ['Background Subtraction Method', p.bgMethod || 'rolling-ball'],
      ['Quantification Mode', p.quantMode || 'linear'],
      ['Rolling Ball Radius (px)', p.rollingBallRadius],
      ['Local Flanking Margin / Gap (px)', `${p.flankingMargin} / ${p.flankingGap}`],
      ['SNR Threshold', p.snrThreshold],
      ['Normalization Mode', norm.mode || 'none'],
      ['Loading Control Row', norm.loadingRowName || 'None'],
      ['Reference Control', norm.referenceGroup || norm.referenceLaneId || 'Auto'],
      ['Total Lanes Detected', (state.lanes || []).length],
      ['Total Bands Quantified', (state.bands || []).length],
    ];
  }

  /**
   * Generates a complete CSV string of the quantified bands table.
   */
  function generateCSV(state) {
    const rows = buildBandTableRows(state);
    return rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  }

  /**
   * Generates a 4-sheet Office Open XML (.xlsx) workbook as a Uint8Array.
   */
  function generateXLSX(state) {
    const sheets = [
      {
        name: 'Band Quantification',
        rows: buildBandTableRows(state),
        widths: [14, 8, 16, 16, 18, 11, 15, 16, 11, 18, 17, 16, 14, 9, 9, 13, 16, 17, 13, 13],
      },
      {
        name: 'Normalized & Fold Change',
        rows: buildNormalizedTableRows(state),
        widths: [20, 8, 16, 16, 18, 20, 16, 18, 14],
      },
      {
        name: 'Group Summary Stats',
        rows: buildGroupStatsRows(state),
        widths: [20, 18, 18, 6, 16, 12, 12, 10, 16, 12, 12, 20],
      },
      {
        name: 'Analysis Audit',
        rows: buildAuditRows(state),
        widths: [32, 48],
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

  /**
   * Serializes analysis settings, lane/row/band geometry, and results into a portable JSON session.
   */
  function serializeSession(state) {
    return JSON.stringify(
      {
        schema: 'blotquant-session-v1',
        savedAt: new Date().toISOString(),
        imageMeta: state.imageMeta,
        demoId: state.demoId || null,
        channel: state.channel,
        polarityMode: state.polarityMode,
        polarity: state.polarity,
        transform: state.transform,
        roi: state.roi,
        bgRoi: state.bgRoi,
        params: state.params,
        normConfig: state.normConfig,
        ladderPreset: state.ladderPreset,
        ladderKdaText: state.ladderKdaText,
        lanes: state.lanes,
        rows: state.rows,
        bands: (state.bands || []).map((b) => ({
          id: b.id,
          laneId: b.laneId,
          laneIndex: b.laneIndex,
          rowId: b.rowId,
          x1: b.x1,
          x2: b.x2,
          y1: b.y1,
          y2: b.y2,
          peakY: b.peakY,
          manual: Boolean(b.manual),
          netVolume: b.netVolume,
          foldChange: b.foldChange,
        })),
      },
      null,
      2
    );
  }

  function parseSession(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || parsed.schema !== 'blotquant-session-v1') {
      throw new Error('Unrecognized session file format (expected blotquant-session-v1).');
    }
    return parsed;
  }

  const api = {
    generateCSV,
    generateXLSX,
    serializeSession,
    parseSession,
    buildBandTableRows,
    buildNormalizedTableRows,
    buildGroupStatsRows,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BlotQuant = root.BlotQuant || {};
    root.BlotQuant.Exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
