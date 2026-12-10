/*
 * MembraneColoc Studio — Multi-Well Plate Filename Parser, FOV Grouper & Well Aggregator
 * Zero external dependencies. Dual browser / Node.js module.
 *
 * Recognizes standard high-content microscopy plate filenames:
 *   - Cytation / EVOS / Nikon / Yokogawa / Keyence:  "..._D6_F0_T1_Z1.tif", "..._D6_F0_T1_Z1_(1).tif"
 *   - Operetta Harmony:                              "r04c06f01p01-ch1sk1fk1fl1.tiff" -> Well D06, F01
 *   - ImageXpress / MetaXpress:                      "Plate1_B03_s2_w1.tif" -> Well B03, s2
 *   - Generic:                                       "Well_A12_Site3_Cy7.tif" -> Well A12, Site3
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.PlateBatch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ROWS_384 = 'ABCDEFGHIJKLMNOP';

  function normalizeWell(rowLetter, colNum) {
    const r = String(rowLetter || '').toUpperCase();
    const c = Number(colNum);
    if (!ROWS_384.includes(r) || !Number.isInteger(c) || c < 1 || c > 24) return null;
    return `${r}${String(c).padStart(2, '0')}`;
  }

  function wellToRowCol(wellId) {
    const m = /^([A-P])0?([1-9]|1[0-9]|2[0-4])$/i.exec(String(wellId || '').trim());
    if (!m) return null;
    const row = ROWS_384.indexOf(m[1].toUpperCase());
    const col = Number(m[2]) - 1;
    return { row, col, wellId: normalizeWell(m[1], Number(m[2])) };
  }

  /**
   * Parse Well ID, Field/Site, Timepoint, Z-plane, and canonical FOV Group Key from a microscopy filename.
   */
  function parseMicroscopyFilename(filename) {
    const base = String(filename || '').replace(/^.*[\\/]/, '').replace(/\.(tiff?|ome\.tif|png|jpe?g|webp)$/i, '');

    let wellId = null;
    let fieldId = 'F0';
    let timepoint = '';
    let zPlane = '';

    // 1. Operetta Harmony format: r04c06f01p01
    const harmony = /r(\d{2})c(\d{2})(?:f(\d{1,3}))?(?:p(\d{1,3}))?/i.exec(base);
    if (harmony) {
      const rIdx = Number(harmony[1]) - 1;
      const cNum = Number(harmony[2]);
      if (rIdx >= 0 && rIdx < 16 && cNum >= 1 && cNum <= 24) {
        wellId = normalizeWell(ROWS_384[rIdx], cNum);
      }
      if (harmony[3]) fieldId = `F${Number(harmony[3])}`;
      if (harmony[4]) zPlane = `Z${Number(harmony[4])}`;
    }

    // 2. Standard Well token: _D6_, _A01_, Well_B12_, ^C3_
    if (!wellId) {
      const wellMatch =
        /(?:^|[_\-\s.])(?:well[_\-\s]?)?([A-P])(0?[1-9]|1[0-9]|2[0-4])(?=$|[_\-\s.])/i.exec(base);
      if (wellMatch) {
        wellId = normalizeWell(wellMatch[1], Number(wellMatch[2]));
      }
    }

    // 3. Field / Site token: _F0, _FOV1, _s2, _Site3, _Tile1
    if (fieldId === 'F0') {
      const fMatch = /(?:^|[_\-\s.])(?:fov|field|site|tile|[fs])0*(\d{1,3})(?=$|[_\-\s.])/i.exec(base);
      if (fMatch) {
        fieldId = `F${Number(fMatch[1])}`;
      }
    }

    // 4. Timepoint & Z-slice tokens: _T1, _Z1
    const tMatch = /(?:^|[_\-\s.])t0*(\d{1,3})(?=$|[_\-\s.])/i.exec(base);
    if (tMatch) timepoint = `T${Number(tMatch[1])}`;
    const zMatch = /(?:^|[_\-\s.])z0*(\d{1,3})(?=$|[_\-\s.])/i.exec(base);
    if (zMatch && !zPlane) zPlane = `Z${Number(zMatch[1])}`;

    // 5. Build canonical FOV group key by stripping channel suffix tokens:
    //    - Duplicate/export index: " _(1)", "_(2)", " (3)"
    //    - Channel/wavelength tags: _ch0..4, _c1..4, _w1..4, _d0..4, _Hoechst, _DAPI, _FITC, _POI, _488, _CellMask, _TxRed, _TexasRed, _561, _594, _647, _CellBrite, _Cy7, _750
    let stem = base
      .replace(/[_\-\s]*\(\d+\)\s*$/i, '')
      .replace(/(?:^|[_\-\s.])(ch\d+|c\d+|w\d+|d\d+|sk\d+fk\d+fl\d+)(?=$|[_\-\s.])/gi, '')
      .replace(
        /(?:^|[_\-\s.])(hoechst\s*33342?|hoechst|dapi|nuclei?|405|fitc|poi|gfp|af488|alexa488|cellmask|txred|texas[_\s]?red|tritc|mcherry|561|594|cellbrite|cy7|af750|750|membrane|blue|green|red|grey|gray)(?=$|[_\-\s.])/gi,
        ''
      )
      .replace(/[_\-\s.]+/g, '_')
      .replace(/^_|_$/g, '');

    if (!stem) stem = wellId ? `${wellId}_${fieldId}` : 'FOV_1';

    // When a valid Well ID is found, construct a clean groupKey combining Well + Field (+ T/Z if varying)
    const groupKey = wellId
      ? `${wellId}_${fieldId}${timepoint ? '_' + timepoint : ''}${zPlane ? '_' + zPlane : ''}`
      : stem;

    return {
      filename,
      wellId,
      fieldId,
      timepoint,
      zPlane,
      stem,
      groupKey,
      displayName: wellId ? `${wellId} · ${fieldId}` : stem,
    };
  }

  /**
   * Group an array of File-like objects (each with `.name`, optional `.handle`) into FOV sets for multi-well batch processing.
   */
  function groupFilesIntoFovs(fileList) {
    const files = Array.from(fileList || []).filter((f) => {
      const name = String((f && f.name) || '');
      if (!name || name.startsWith('.') || name.startsWith('._')) return false;
      if (typeof f.size === 'number' && f.size === 0) return false;
      return /\.(tiff?|png|jpe?g|webp)$/i.test(name);
    });

    // Group primarily by parsed groupKey (or stem when no well token exists)
    const map = new Map();
    for (const file of files) {
      const info = parseMicroscopyFilename(file.name);
      // Use stem + groupKey hybrid so different plates/prefixes with the same well don't collide unless they share prefix
      const key = info.wellId ? `${info.wellId}__${info.fieldId}__${info.timepoint}__${info.zPlane}` : info.stem;
      let group = map.get(key);
      if (!group) {
        group = {
          id: key,
          wellId: info.wellId || 'FOV',
          fieldId: info.fieldId || 'F0',
          timepoint: info.timepoint,
          zPlane: info.zPlane,
          name: info.wellId ? `${info.wellId}_${info.fieldId}` : info.stem,
          displayName: info.displayName,
          condition: 'Unassigned',
          files: [],
          status: 'pending', // 'pending' | 'running' | 'done' | 'error'
          error: null,
          result: null, // Compact metrics after analysis (memory-safe!)
          excludedCellIds: [],
        };
        map.set(key, group);
      }
      group.files.push(file);
    }

    // Sort naturally: Well Row -> Well Col -> Field number -> Name
    const groups = Array.from(map.values());
    groups.sort((a, b) => {
      const wa = wellToRowCol(a.wellId);
      const wb = wellToRowCol(b.wellId);
      if (wa && wb) {
        if (wa.row !== wb.row) return wa.row - wb.row;
        if (wa.col !== wb.col) return wa.col - wb.col;
      } else if (wa) return -1;
      else if (wb) return 1;
      const fa = Number((a.fieldId || '').replace(/\D+/g, '')) || 0;
      const fb = Number((b.fieldId || '').replace(/\D+/g, '')) || 0;
      if (fa !== fb) return fa - fb;
      return a.name.localeCompare(b.name);
    });

    // Determine recommended plate format (96 vs 384)
    let is384 = false;
    for (const g of groups) {
      const rc = wellToRowCol(g.wellId);
      if (rc && (rc.row >= 8 || rc.col >= 12)) {
        is384 = true;
        break;
      }
    }

    return {
      fovs: groups,
      wellCount: new Set(groups.filter((g) => wellToRowCol(g.wellId)).map((g) => g.wellId)).size,
      plateFormat: is384 ? 384 : 96,
    };
  }

  function meanSd(arr) {
    if (!arr.length) return { mean: 0, sd: 0, n: 0 };
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    const sd =
      arr.length > 1 ? Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / (arr.length - 1)) : 0;
    return { mean, sd, n: arr.length };
  }

  /**
   * Aggregate analyzed FOVs into per-Well summaries (pooling all FOVs per well) and per-Condition summaries.
   */
  function aggregatePlateResults(fovs) {
    const wellMap = new Map();

    for (const fov of fovs || []) {
      if (fov.status !== 'done' || !fov.result) continue;
      const wellKey = fov.wellId || fov.name;
      let w = wellMap.get(wellKey);
      if (!w) {
        w = {
          wellId: wellKey,
          condition: fov.condition || 'Unassigned',
          fovCount: 0,
          totalCells: 0,
          includedCells: 0,
          cy7Enrichments: [],
          cy7Recalls: [],
          pearsonRs: [],
          memPearsonRs: [],
          tM1s: [],
          tM2s: [],
          icqs: [],
          poiMemPcts: [],
          poiCytoPcts: [],
          poiNucPcts: [],
          mlis: [],
          allCells: [],
        };
        wellMap.set(wellKey, w);
      }

      const r = fov.result;
      w.fovCount++;
      w.totalCells += r.summary.totalCells;
      w.includedCells += r.summary.includedCells;
      w.cy7Enrichments.push(r.cy7Agreement.cy7EnrichmentRatio);
      w.cy7Recalls.push(r.cy7Agreement.cy7RidgeRecallPct);
      w.pearsonRs.push(r.activeRoi.pearsonR);
      w.memPearsonRs.push(r.regions.membrane.pearsonR);
      w.tM1s.push(r.activeRoi.tM1);
      w.tM2s.push(r.activeRoi.tM2);
      w.icqs.push(r.activeRoi.liICQ);
      w.poiMemPcts.push(r.summary.meanPoiMemFracPct);
      w.poiCytoPcts.push(r.summary.meanPoiCytoFracPct);
      w.poiNucPcts.push(r.summary.meanPoiNucFracPct);
      w.mlis.push(r.summary.meanMLI);

      for (const cell of r.perCell) {
        if (!cell.excluded) w.allCells.push(cell);
      }
    }

    const wells = [];
    for (const w of wellMap.values()) {
      // Cell-pooled means when cells exist, with FOV-level fallback
      const cellPoiMem = meanSd(w.allCells.map((c) => c.poiMemFracPct));
      const cellPoiCyto = meanSd(w.allCells.map((c) => c.poiCytoFracPct));
      const cellPoiNuc = meanSd(w.allCells.map((c) => c.poiNucFracPct));
      const cellMli = meanSd(w.allCells.map((c) => c.membraneLocalizationIndex));
      const fovPearson = meanSd(w.pearsonRs);
      const fovMemR = meanSd(w.memPearsonRs);
      const fovTM1 = meanSd(w.tM1s);
      const fovTM2 = meanSd(w.tM2s);
      const fovIcq = meanSd(w.icqs);
      const fovCy7Enrich = meanSd(w.cy7Enrichments);
      const fovCy7Recall = meanSd(w.cy7Recalls);

      wells.push({
        wellId: w.wellId,
        condition: w.condition,
        fovCount: w.fovCount,
        totalCells: w.totalCells,
        includedCells: w.includedCells,
        cy7Enrichment: fovCy7Enrich.mean,
        cy7RidgeRecallPct: fovCy7Recall.mean,
        pearsonR: fovPearson.mean,
        sdPearsonR: fovPearson.sd,
        membranePearsonR: fovMemR.mean,
        tM1: fovTM1.mean,
        tM2: fovTM2.mean,
        liICQ: fovIcq.mean,
        poiMemFracPct: cellPoiMem.n ? cellPoiMem.mean : meanSd(w.poiMemPcts).mean,
        sdPoiMemFracPct: cellPoiMem.sd,
        poiCytoFracPct: cellPoiCyto.n ? cellPoiCyto.mean : meanSd(w.poiCytoPcts).mean,
        poiNucFracPct: cellPoiNuc.n ? cellPoiNuc.mean : meanSd(w.poiNucPcts).mean,
        mli: cellMli.n ? cellMli.mean : meanSd(w.mlis).mean,
        sdMli: cellMli.sd,
      });
    }

    // Condition-level summary (wells as biological replicates!)
    const condMap = new Map();
    for (const w of wells) {
      const key = w.condition || 'Unassigned';
      if (!condMap.has(key)) condMap.set(key, []);
      condMap.get(key).push(w);
    }

    const conditions = [];
    for (const [condition, list] of condMap.entries()) {
      const poiMem = meanSd(list.map((x) => x.poiMemFracPct));
      const mli = meanSd(list.map((x) => x.mli));
      const rStat = meanSd(list.map((x) => x.pearsonR));
      const tm1 = meanSd(list.map((x) => x.tM1));
      const tm2 = meanSd(list.map((x) => x.tM2));
      const cy7E = meanSd(list.map((x) => x.cy7Enrichment));
      conditions.push({
        condition,
        wellCount: list.length,
        totalFovs: list.reduce((s, x) => s + x.fovCount, 0),
        totalCells: list.reduce((s, x) => s + x.includedCells, 0),
        meanPoiMemPct: poiMem.mean,
        sdPoiMemPct: poiMem.sd,
        meanMLI: mli.mean,
        sdMLI: mli.sd,
        meanPearsonR: rStat.mean,
        sdPearsonR: rStat.sd,
        meanTM1: tm1.mean,
        sdTM1: tm1.sd,
        meanTM2: tm2.mean,
        meanCy7Enrichment: cy7E.mean,
      });
    }

    return { wells, conditions };
  }

  return {
    ROWS_384,
    normalizeWell,
    wellToRowCol,
    parseMicroscopyFilename,
    groupFilesIntoFovs,
    aggregatePlateResults,
  };
});
