/*
 * MembraneColoc Studio — Zero-Dependency Offline Exporters (.xlsx, .csv, .json)
 * Pure-JS STORE ZIP + OOXML SpreadsheetML builder (compatible with Excel, LibreOffice, Prism).
 * Dual browser / Node.js module.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.Exporters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function xmlEscape(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function csvEscape(val) {
    const s = String(val ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function colLetters(colIdx) {
    let n = colIdx + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    return Uint8Array.from(Buffer.from(str, 'utf8'));
  }

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipStore(files) {
    const parts = [];
    const central = [];
    let offset = 0;

    for (const file of files) {
      const nameBytes = encodeUtf8(file.name);
      const dataBytes = file.data instanceof Uint8Array ? file.data : encodeUtf8(file.data);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const local = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(local.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, 0x0800, true); // UTF-8
      ldv.setUint16(8, 0, true); // STORE
      ldv.setUint16(10, 0, true);
      ldv.setUint16(12, 0x5421, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, size, true);
      ldv.setUint32(22, size, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      parts.push(local, dataBytes);

      const cd = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(cd.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, 0, true);
      cdv.setUint16(14, 0x5421, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, size, true);
      cdv.setUint32(24, size, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + dataBytes.length;
    }

    const cdSize = central.reduce((s, b) => s + b.length, 0);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, files.length, true);
    edv.setUint16(10, files.length, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);
    edv.setUint16(20, 0, true);

    const totalLen = offset + cdSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    for (const c of central) { out.set(c, pos); pos += c.length; }
    out.set(eocd, pos);
    return out;
  }

  function buildWorksheetXml(rows) {
    let xml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData>';

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      xml += `<row r="${r + 1}">`;
      for (let c = 0; c < row.length; c++) {
        const val = row[c];
        if (val === null || val === undefined || val === '') continue;
        const ref = `${colLetters(c)}${r + 1}`;
        const styleAttr = r === 0 ? ' s="1"' : '';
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

  function buildXlsxBytes(sheets) {
    const safeSheets = sheets.map((s, idx) => ({
      name: String(s.name || `Sheet${idx + 1}`).replace(/[:\\/?*[\]]/g, '_').slice(0, 31),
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

    const wbXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      safeSheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets></workbook>';

    const wbRels =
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

    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
      '<font><sz val="10"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="1"><border/></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '</cellXfs></styleSheet>';

    const files = [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: wbXml },
      { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
      { name: 'xl/styles.xml', data: stylesXml },
      ...safeSheets.map((s, i) => ({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: buildWorksheetXml(s.rows),
      })),
    ];

    return buildZipStore(files);
  }

  function round(v, d) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
    const f = 10 ** (d ?? 4);
    return Math.round(v * f) / f;
  }

  function buildSingleCellRows(analysis, fovName) {
    const header = [
      'FOV',
      'Cell_ID',
      'QC_Status',
      'Nuclei_Count',
      'Touches_Border',
      'Cell_Area_um2',
      'Membrane_Area_um2',
      'Cytoplasm_Area_um2',
      'Nucleus_Area_um2',
      'Cy7_Enrichment_Ratio',
      'Cy7_Ridge_Support_Pct',
      'Pearson_r_Cell',
      'Pearson_r_Membrane',
      'Manders_tM1',
      'Manders_tM2',
      'Manders_Overlap_R',
      'Li_ICQ',
      'POI_Membrane_Pct',
      'POI_Cytoplasm_Pct',
      'POI_Nucleus_Pct',
      'Membrane_Localization_Index',
      'Membrane_to_Internal_Ratio',
      'POI_Membrane_Coverage_Pct',
    ];
    const rows = [header];
    for (const c of analysis.perCell) {
      rows.push([
        fovName || 'FOV_1',
        c.id,
        c.excluded ? 'Excluded' : 'Included',
        c.nucleiCount,
        c.touchesBorder ? 'Yes' : 'No',
        round(c.areaUm2, 2),
        round(c.membraneAreaUm2, 2),
        round(c.cytoplasmAreaUm2, 2),
        round(c.nucleusAreaUm2, 2),
        round(c.cy7Enrichment, 3),
        round(c.cy7SupportPct, 1),
        round(c.pearsonR, 4),
        round(c.membranePearsonR, 4),
        round(c.tM1, 4),
        round(c.tM2, 4),
        round(c.overlapR, 4),
        round(c.liICQ, 4),
        round(c.poiMemFracPct, 2),
        round(c.poiCytoFracPct, 2),
        round(c.poiNucFracPct, 2),
        round(c.membraneLocalizationIndex, 3),
        round(c.memToInternalRatio, 3),
        round(c.poiMemCoveragePct, 1),
      ]);
    }
    return rows;
  }

  function buildCompartmentRows(analysis, fovName) {
    const header = [
      'FOV',
      'Cell_ID',
      'QC_Status',
      'POI_Cell_Mean',
      'POI_Membrane_Mean',
      'POI_Cytoplasm_Mean',
      'POI_Nucleus_Mean',
      'Cy7_Membrane_Mean',
      'Cy7_Cytoplasm_Mean',
      'Costes_TA',
      'Costes_TB',
    ];
    const rows = [header];
    for (const c of analysis.perCell) {
      rows.push([
        fovName || 'FOV_1',
        c.id,
        c.excluded ? 'Excluded' : 'Included',
        round(c.poiCellMean, 3),
        round(c.poiMemMean, 3),
        round(c.poiCytoMean, 3),
        round(c.poiNucMean, 3),
        round(c.cy7MemMean, 3),
        round(c.cy7CytoMean, 3),
        round(c.costesTA, 3),
        round(c.costesTB, 3),
      ]);
    }
    return rows;
  }

  function buildSummaryRows(seg, analysis, meta) {
    const ag = seg.cy7Agreement;
    const sum = analysis.summary;
    const shuf = analysis.activeRoi.costesShuffle || {};
    const rows = [
      ['Section', 'Metric', 'Value', 'Notes'],
      ['Dataset', 'FOV Name', meta.fovName || 'FOV_1', ''],
      ['Dataset', 'Image Dimensions (px)', `${seg.fullWidth} x ${seg.fullHeight}`, `Working grid: ${seg.workWidth} x ${seg.workHeight} (${seg.workFactor}x)`],
      ['Dataset', 'Pixel Calibration (µm/px)', round(meta.umPerPixel || 0.069, 4), ''],
      ['Dataset', 'Colocalization Pair', `${meta.channelALabel || analysis.options.channelA} vs ${meta.channelBLabel || analysis.options.channelB}`, `Active ROI: ${analysis.options.roiMode}`],
      ['Dataset', 'Segmented Cells (Included / Total)', `${sum.includedCells} / ${sum.totalCells}`, `Nuclei: ${seg.nucleiCount}, Binucleated merges: ${seg.mergedInterfaces}`],
      ['Cy7 Membrane QC', 'Cy7 Agreement Grade', ag.agreementGrade, 'Quantitative agreement between segmented membrane and Cy7 (grey)'],
      ['Cy7 Membrane QC', 'Cy7 Enrichment (Membrane / Cytoplasm, bg-sub)', round(ag.cy7EnrichmentRatio, 3), `Mem=${round(ag.cy7FlatMembraneMean, 2)}, Cyto=${round(ag.cy7FlatCytoplasmMean, 2)}`],
      ['Cy7 Membrane QC', 'Cy7 High-Ridge Recall (%)', round(ag.cy7RidgeRecallPct, 1), '% of strong Cy7 membrane ridges captured inside membrane mask'],
      ['Cy7 Membrane QC', 'Cy7 Spatial Dice', round(ag.cy7Dice, 3), 'Dice overlap against thresholded Cy7 ridge map'],
      ['Cy7 Membrane QC', 'Median Boundary-to-Cy7-Peak Offset (px)', round(ag.medianPeakOffsetPx, 2), `${round(ag.medianPeakOffsetPx * (meta.umPerPixel || 0.069), 3)} µm`],
      ['Active ROI Coloc', 'Pearson r', round(analysis.activeRoi.pearsonR, 4), `Above Costes: ${round(analysis.activeRoi.rAboveCostes, 4)}`],
      ['Active ROI Coloc', 'Spearman rho', round(analysis.activeRoi.spearmanRho, 4), 'Rank correlation'],
      ['Active ROI Coloc', 'Manders tM1 (Ch A in Ch B)', round(analysis.activeRoi.tM1, 4), `Raw M1: ${round(analysis.activeRoi.M1, 4)}`],
      ['Active ROI Coloc', 'Manders tM2 (Ch B in Ch A)', round(analysis.activeRoi.tM2, 4), `Raw M2: ${round(analysis.activeRoi.M2, 4)}`],
      ['Active ROI Coloc', 'Manders Overlap R', round(analysis.activeRoi.overlapR, 4), ''],
      ['Active ROI Coloc', 'Li ICQ', round(analysis.activeRoi.liICQ, 4), '-0.5 segregated, 0 random, +0.5 dependent'],
      ['Active ROI Coloc', 'Costes Thresholds (TA / TB)', `${round(analysis.activeRoi.costesTA, 2)} / ${round(analysis.activeRoi.costesTB, 2)}`, `Converged: ${analysis.activeRoi.converged ? 'Yes' : 'Fallback'}`],
      ['Active ROI Coloc', 'Costes Spatial Shuffle P-Value', round(shuf.pValue ?? 0, 3), `Z-score: ${round(shuf.zScore ?? 0, 2)} (n=${shuf.iterations || 0} shuffles)`],
      ['Compartment Summary', 'Mean POI Membrane Fraction (%)', round(sum.meanPoiMemFracPct, 2), `SD: ${round(sum.sdPoiMemFracPct, 2)}`],
      ['Compartment Summary', 'Mean POI Cytoplasm Fraction (%)', round(sum.meanPoiCytoFracPct, 2), ''],
      ['Compartment Summary', 'Mean POI Nucleus Fraction (%)', round(sum.meanPoiNucFracPct, 2), ''],
      ['Compartment Summary', 'Mean Membrane Localization Index (MLI)', round(sum.meanMLI, 3), `SD: ${round(sum.sdMLI, 3)}`],
    ];

    rows.push(['', '', '', '']);
    rows.push(['Regional Comparison', 'ROI', 'Pearson r', 'tM1 / tM2 / Li ICQ']);
    for (const key of ['cells', 'membrane', 'cytoplasm', 'nucleus']) {
      const reg = analysis.regions[key];
      rows.push([
        'Regional Comparison',
        key,
        round(reg.pearsonR, 4),
        `tM1=${round(reg.tM1, 3)}, tM2=${round(reg.tM2, 3)}, ICQ=${round(reg.liICQ, 3)} (n=${reg.pixelCount} px)`,
      ]);
    }
    return rows;
  }

  function buildProvenanceRows(seg, analysis, meta) {
    const p = seg.params;
    return [
      ['Parameter', 'Value'],
      ['Software', 'MembraneColoc Studio v1.0.0 (100% Client-Side Browser)'],
      ['Timestamp_UTC', new Date().toISOString()],
      ['Hoechst_File', meta.files?.hoechst || 'N/A'],
      ['POI_FITC_File', meta.files?.poi || 'N/A'],
      ['CellMask_TxRed_File', meta.files?.cellmask || 'N/A'],
      ['CellBrite_Cy7_File', meta.files?.cy7 || 'N/A'],
      ['Segmentation_Mode', p.mode],
      ['Cy7_Barrier_Weight', p.cy7Weight],
      ['Membrane_Half_Width_FullPx', p.membraneHalfWidthFullPx],
      ['Cy7_Ridge_Fusion_Threshold', p.cy7RidgeFusionThreshold],
      ['Merge_Binucleated', p.mergeBinucleated ? 'true' : 'false'],
      ['Binucleated_Ridge_Max', p.binucleatedRidgeMax],
      ['Nuclei_Threshold_Scale', p.nucleiThresholdScale],
      ['CellMask_Threshold_Scale', p.cellMaskThresholdScale],
      ['Exclude_Scale_Bar', p.excludeScaleBar ? 'true' : 'false'],
      ['Background_Subtraction', analysis.options.subtractBackground ? 'Extracellular Median' : 'None (Raw)'],
      ['Background_Hoechst', round(analysis.backgrounds.hoechst, 3)],
      ['Background_POI', round(analysis.backgrounds.poi, 3)],
      ['Background_CellMask', round(analysis.backgrounds.cellmask, 3)],
      ['Background_Cy7', round(analysis.backgrounds.cy7, 3)],
    ];
  }

  function buildSingleCellCsv(analysis, fovName) {
    return buildSingleCellRows(analysis, fovName)
      .map((row) => row.map(csvEscape).join(','))
      .join('\n');
  }

  function buildWorkbookXlsx(seg, analysis, meta) {
    return buildXlsxBytes([
      { name: 'FOV_Summary_Cy7_QC', rows: buildSummaryRows(seg, analysis, meta || {}) },
      { name: 'Single_Cell_Coloc', rows: buildSingleCellRows(analysis, (meta && meta.fovName) || 'FOV_1') },
      { name: 'Compartment_Intensities', rows: buildCompartmentRows(analysis, (meta && meta.fovName) || 'FOV_1') },
      { name: 'Parameters_Provenance', rows: buildProvenanceRows(seg, analysis, meta || {}) },
    ]);
  }

  function buildSessionJson(seg, analysis, meta, uiState) {
    return JSON.stringify(
      {
        schema: 'membrane-coloc-studio/session/v1',
        exportedAt: new Date().toISOString(),
        meta,
        segmentationParams: seg ? seg.params : null,
        colocalizationOptions: analysis
          ? {
              channelA: analysis.options.channelA,
              channelB: analysis.options.channelB,
              roiMode: analysis.options.roiMode,
              subtractBackground: analysis.options.subtractBackground,
              umPerPixel: analysis.options.umPerPixel,
              excludedCellIds: Array.from(analysis.options.excludedCellIds || []),
            }
          : null,
        uiState: uiState || {},
        cy7Agreement: seg ? seg.cy7Agreement : null,
        summary: analysis ? analysis.summary : null,
        activeRoi: analysis
          ? {
              pearsonR: analysis.activeRoi.pearsonR,
              spearmanRho: analysis.activeRoi.spearmanRho,
              tM1: analysis.activeRoi.tM1,
              tM2: analysis.activeRoi.tM2,
              liICQ: analysis.activeRoi.liICQ,
              costesTA: analysis.activeRoi.costesTA,
              costesTB: analysis.activeRoi.costesTB,
              costesShuffle: analysis.activeRoi.costesShuffle,
            }
          : null,
        perCell: analysis ? analysis.perCell : [],
      },
      null,
      2
    );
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
    }, 100);
  }

  function buildPlateWellsRows(plateAgg) {
    const header = [
      'Well_ID',
      'Condition',
      'FOV_Count',
      'Included_Cells',
      'Total_Cells',
      'Cy7_Enrichment_Mean',
      'Cy7_Ridge_Recall_Pct',
      'Pearson_r_ActiveROI',
      'SD_Pearson_r_FOV',
      'Pearson_r_Membrane',
      'Manders_tM1',
      'Manders_tM2',
      'Li_ICQ',
      'POI_Membrane_Pct_Mean',
      'POI_Membrane_Pct_SD',
      'POI_Cytoplasm_Pct_Mean',
      'POI_Nucleus_Pct_Mean',
      'MLI_Mean',
      'MLI_SD',
    ];
    const rows = [header];
    for (const w of plateAgg.wells || []) {
      rows.push([
        w.wellId,
        w.condition,
        w.fovCount,
        w.includedCells,
        w.totalCells,
        round(w.cy7Enrichment, 3),
        round(w.cy7RidgeRecallPct, 1),
        round(w.pearsonR, 4),
        round(w.sdPearsonR, 4),
        round(w.membranePearsonR, 4),
        round(w.tM1, 4),
        round(w.tM2, 4),
        round(w.liICQ, 4),
        round(w.poiMemFracPct, 2),
        round(w.sdPoiMemFracPct, 2),
        round(w.poiCytoFracPct, 2),
        round(w.poiNucFracPct, 2),
        round(w.mli, 3),
        round(w.sdMli, 3),
      ]);
    }
    return rows;
  }

  function buildConditionSummaryRows(plateAgg) {
    const header = [
      'Condition',
      'Well_Count',
      'FOV_Count',
      'Included_Cells',
      'POI_Membrane_Pct_Mean',
      'POI_Membrane_Pct_SD',
      'MLI_Mean',
      'MLI_SD',
      'Pearson_r_Mean',
      'Pearson_r_SD',
      'Manders_tM1_Mean',
      'Manders_tM1_SD',
      'Manders_tM2_Mean',
      'Cy7_Enrichment_Mean',
    ];
    const rows = [header];
    for (const c of plateAgg.conditions || []) {
      rows.push([
        c.condition,
        c.wellCount,
        c.totalFovs,
        c.totalCells,
        round(c.meanPoiMemPct, 2),
        round(c.sdPoiMemPct, 2),
        round(c.meanMLI, 3),
        round(c.sdMLI, 3),
        round(c.meanPearsonR, 4),
        round(c.sdPearsonR, 4),
        round(c.meanTM1, 4),
        round(c.sdTM1, 4),
        round(c.meanTM2, 4),
        round(c.meanCy7Enrichment, 3),
      ]);
    }
    return rows;
  }

  function buildAllFovSummaryRows(fovs) {
    const header = [
      'Well_ID',
      'Field_ID',
      'FOV_Name',
      'Condition',
      'Status',
      'Included_Cells',
      'Nuclei_Count',
      'Cy7_Agreement_Grade',
      'Cy7_Enrichment',
      'Cy7_Ridge_Recall_Pct',
      'Median_Peak_Offset_px',
      'Pearson_r',
      'Spearman_rho',
      'Manders_tM1',
      'Manders_tM2',
      'Li_ICQ',
      'Costes_PVal',
      'POI_Membrane_Pct',
      'POI_Cytoplasm_Pct',
      'POI_Nucleus_Pct',
      'MLI',
    ];
    const rows = [header];
    for (const fov of fovs || []) {
      if (fov.status !== 'done' || !fov.result) continue;
      const r = fov.result;
      rows.push([
        fov.wellId,
        fov.fieldId,
        fov.name,
        fov.condition || 'Unassigned',
        fov.status,
        r.summary.includedCells,
        r.nucleiCount,
        r.cy7Agreement.agreementGrade,
        round(r.cy7Agreement.cy7EnrichmentRatio, 3),
        round(r.cy7Agreement.cy7RidgeRecallPct, 1),
        round(r.cy7Agreement.medianPeakOffsetPx, 2),
        round(r.activeRoi.pearsonR, 4),
        round(r.activeRoi.spearmanRho, 4),
        round(r.activeRoi.tM1, 4),
        round(r.activeRoi.tM2, 4),
        round(r.activeRoi.liICQ, 4),
        round(r.activeRoi.costesShuffle?.pValue ?? 0, 3),
        round(r.summary.meanPoiMemFracPct, 2),
        round(r.summary.meanPoiCytoFracPct, 2),
        round(r.summary.meanPoiNucFracPct, 2),
        round(r.summary.meanMLI, 3),
      ]);
    }
    return rows;
  }

  function buildAllPlateSingleCellRows(fovs) {
    const header = [
      'Well_ID',
      'Field_ID',
      'Condition',
      'Cell_ID',
      'QC_Status',
      'Nuclei_Count',
      'Cell_Area_um2',
      'Membrane_Area_um2',
      'Cy7_Enrichment',
      'Pearson_r_Cell',
      'Pearson_r_Membrane',
      'Manders_tM1',
      'Manders_tM2',
      'Li_ICQ',
      'POI_Membrane_Pct',
      'POI_Cytoplasm_Pct',
      'POI_Nucleus_Pct',
      'MLI',
      'Membrane_to_Internal_Ratio',
    ];
    const rows = [header];
    for (const fov of fovs || []) {
      if (fov.status !== 'done' || !fov.result) continue;
      for (const c of fov.result.perCell || []) {
        rows.push([
          fov.wellId,
          fov.fieldId,
          fov.condition || 'Unassigned',
          c.id,
          c.excluded ? 'Excluded' : 'Included',
          c.nucleiCount,
          round(c.areaUm2, 2),
          round(c.membraneAreaUm2, 2),
          round(c.cy7Enrichment, 3),
          round(c.pearsonR, 4),
          round(c.membranePearsonR, 4),
          round(c.tM1, 4),
          round(c.tM2, 4),
          round(c.liICQ, 4),
          round(c.poiMemFracPct, 2),
          round(c.poiCytoFracPct, 2),
          round(c.poiNucFracPct, 2),
          round(c.membraneLocalizationIndex, 3),
          round(c.memToInternalRatio, 3),
        ]);
      }
    }
    return rows;
  }

  function buildPlateWellsCsv(plateAgg) {
    return buildPlateWellsRows(plateAgg)
      .map((row) => row.map(csvEscape).join(','))
      .join('\n');
  }

  function buildPlateWorkbookXlsx(fovs, plateAgg, seg, analysis, meta) {
    return buildXlsxBytes([
      { name: 'Plate_Well_Summary', rows: buildPlateWellsRows(plateAgg) },
      { name: 'Condition_Summary', rows: buildConditionSummaryRows(plateAgg) },
      { name: 'All_FOV_Summary', rows: buildAllFovSummaryRows(fovs) },
      { name: 'All_Single_Cells', rows: buildAllPlateSingleCellRows(fovs) },
      { name: 'Parameters_Provenance', rows: buildProvenanceRows(seg, analysis, meta || {}) },
    ]);
  }

  return {
    buildZipStore,
    buildXlsxBytes,
    buildSingleCellCsv,
    buildWorkbookXlsx,
    buildPlateWellsCsv,
    buildPlateWorkbookXlsx,
    buildSessionJson,
    triggerDownload,
  };
});
