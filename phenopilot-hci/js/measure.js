/* PhenoPilot HCI — Field Loader & Multi-Domain Single-Cell / 3D / Brightfield / Organelle Extractor
 * Hardened against:
 *   - Shuffled file order (strict canonical channel key sorting)
 *   - Damaged / corrupt image files (caught cleanly without crashing the plate)
 *   - Multi-format decoding (TIFF, OME-TIFF, PNG, JPEG via PP.imgio in both browser and Node CLI)
 * Supports 2D fluorescence, Closed-Loop Dim Membrane tracing, 3D Spheroid depth stacks,
 * Brightfield label-free organoids, Organelle networks & mitophagy, ADC trafficking, and RL deconvolution.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  async function loadArrayBuffer(src) {
    if (src.data) {
      return src.data.buffer
        ? src.data.buffer.slice(src.data.byteOffset, src.data.byteOffset + src.data.byteLength)
        : src.data;
    }
    if (src.file) return src.file.arrayBuffer();
    if (src.fsPath && typeof require === 'function') {
      const b = require('fs').readFileSync(src.fsPath);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
    if (src.url) {
      const r = await fetch(src.url);
      if (!r.ok) throw new Error(`HTTP ${r.status} reading ${src.path}`);
      return r.arrayBuffer();
    }
    throw new Error('Unsupported image source entry.');
  }

  async function decodePlane(plane) {
    const buf = await loadArrayBuffer(plane.src);
    if (PP.imgio) return PP.imgio.decodeImage(buf, plane.path, plane.page || 0, plane.band || 0);
    return PP.tiff.readPage(buf, plane.page || 0, plane.band || 0);
  }

  async function loadChannelMIP(planes) {
    if (!planes || !planes.length) return null;
    const first = await decodePlane(planes[0]);
    if (planes.length === 1) return first;
    const mip = Float32Array.from(first.data);
    for (let k = 1; k < planes.length; k++) {
      const p = await decodePlane(planes[k]);
      for (let i = 0; i < mip.length && i < p.data.length; i++) {
        if (p.data[i] > mip[i]) mip[i] = p.data[i];
      }
    }
    return { width: first.width, height: first.height, data: mip, bits: first.bits, bands: first.bands };
  }

  async function loadChannelStack(planes) {
    const slices = [];
    let w = 0, h = 0, bits = 16;
    for (const pl of planes) {
      const p = await decodePlane(pl);
      slices.push(p.data);
      w = p.width; h = p.height; bits = p.bits;
    }
    return { width: w, height: h, slices, bits };
  }

  function colocMetrics(a, b, mask, offA, offB) {
    let n = 0, sa = 0, sb = 0;
    for (let i = 0; i < a.length; i++) {
      if (mask && !mask[i]) continue;
      sa += Math.max(0, a[i] - offA);
      sb += Math.max(0, b[i] - offB);
      n++;
    }
    if (n < 10) return { pearson: 0, m1: 0, m2: 0, icq: 0 };
    const ma = sa / n, mb = sb / n;
    let num = 0, da2 = 0, db2 = 0, m1Num = 0, m2Num = 0, pos = 0;
    const ta = ma * 0.65, tb = mb * 0.65;
    for (let i = 0; i < a.length; i++) {
      if (mask && !mask[i]) continue;
      const va = Math.max(0, a[i] - offA), vb = Math.max(0, b[i] - offB);
      const da = va - ma, db = vb - mb;
      num += da * db; da2 += da * da; db2 += db * db;
      if (vb > tb) m1Num += va;
      if (va > ta) m2Num += vb;
      if (da * db > 0) pos++;
    }
    return {
      pearson: da2 > 0 && db2 > 0 ? +(num / Math.sqrt(da2 * db2)).toFixed(4) : 0,
      m1: sa > 0 ? +(m1Num / sa).toFixed(4) : 0,
      m2: sb > 0 ? +(m2Num / sb).toFixed(4) : 0,
      icq: +(pos / n - 0.5).toFixed(4)
    };
  }

  function extractField(images, w, h, recipe, flatFields, zStacks = null) {
    const V = PP.vision;
    const useFF = !!(recipe.useFlatField && flatFields);
    const chList = Object.keys(images).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

    // Optional optics pre-processing (raw intensities preserved unless explicitly enabled or chromatic shift adopted)
    let workImgs = images;
    if (recipe.channelShifts && PP.optics) {
      workImgs = Object.assign({}, workImgs);
      for (const [ch, sh] of Object.entries(recipe.channelShifts)) {
        if (workImgs[ch] && sh && (Math.abs(sh.dx) >= 0.3 || Math.abs(sh.dy) >= 0.3)) {
          workImgs[ch] = PP.optics.shiftImage(workImgs[ch], w, h, sh.dx, sh.dy);
        }
      }
    }
    if (recipe.unmixMatrix && PP.optics && chList.length >= 2) {
      workImgs = PP.optics.unmixChannels(workImgs, chList, recipe.unmixMatrix);
    }

    const getImg = (ch) => {
      let raw = workImgs[ch];
      if (!raw) return null;
      if (useFF && flatFields[ch]) raw = V.applyFlatField(raw, w, h, flatFields[ch]);
      if (recipe.denoise && PP.classifier) raw = PP.classifier.denoiseLowPhoton(raw, w, h).data;
      return raw;
    };

    // === MODE A0: BRIGHTFIELD SCRATCH / WOUND-HEALING & CONFLUENCY ===
    if (recipe.mode === 'wound' && PP.microscopy5) {
      const bfRaw = getImg(recipe.segChannel);
      const wnd = PP.microscopy5.analyzeWoundFrame(bfRaw, w, h, { pixelSize: recipe.pixelSize || 1 });
      const focus = V.focusScore(bfRaw, w, h);
      const maskLbl = new Int32Array(w * h);
      for (let i = 0; i < maskLbl.length; i++) maskLbl[i] = wnd.cellMask[i] ? 1 : 0;
      return {
        n: Math.round(wnd.confluencyPct),
        width: w, height: h,
        cols: ['cx', 'cy', 'area'],
        data: [Float32Array.from([w / 2]), Float32Array.from([h / 2]), Float32Array.from([wnd.woundAreaUm2])],
        score: { total: 0.86, solidity: 0.9, count: 1 },
        focus: focus.score,
        tenengrad: focus.tenengrad,
        cellMode: 'brightfield-wound',
        coloc: {},
        wound: { confluencyPct: wnd.confluencyPct, woundAreaUm2: wnd.woundAreaUm2, gapWidthUm: wnd.gapWidthUm },
        labels: maskLbl,
        cellLabels: maskLbl,
        spotCoords: {}
      };
    }

    // === MODE A: BRIGHTFIELD LABEL-FREE ORGANOIDS ===
    if (recipe.mode === 'brightfield' && PP.advanced) {
      const bfRaw = getImg(recipe.segChannel);
      const org = PP.advanced.analyzeBrightfieldOrganoids(bfRaw, w, h, { pixelSize: recipe.pixelSize || 1 });
      const focus = V.focusScore(bfRaw, w, h);
      const sh = V.shapes(org.labels, w, h, org.count);
      const n = org.count;
      return {
        n, width: w, height: h,
        cols: ['cx', 'cy', 'area', 'circ', 'solidity'],
        data: [
          Float32Array.from({ length: n }, (_, i) => sh.cx[i + 1]),
          Float32Array.from({ length: n }, (_, i) => sh.cy[i + 1]),
          Float32Array.from({ length: n }, (_, i) => sh.area[i + 1]),
          Float32Array.from({ length: n }, (_, i) => sh.circ[i + 1]),
          Float32Array.from({ length: n }, (_, i) => sh.solidity[i + 1])
        ],
        score: { total: org.count > 0 ? 0.82 : 0.25, solidity: 0.85, count: org.count },
        focus: focus.score,
        tenengrad: focus.tenengrad,
        cellMode: 'brightfield-organoids',
        coloc: {},
        organoid: { count: org.count, meanArea: org.meanArea, totalArea: org.totalArea, meanCirc: org.meanCirc },
        labels: org.labels,
        cellLabels: org.labels,
        spotCoords: {}
      };
    }

    // === MODE B: TRUE 3D SPHEROID PENETRATION + VOLUMETRIC MORPHOMETRY + 3D EDT WATERSHED ===
    if (recipe.mode === '3d' && zStacks && PP.advanced) {
      let stacksUse = zStacks;
      if (recipe.deconv && PP.optics && zStacks[recipe.segChannel]) {
        stacksUse = Object.assign({}, zStacks);
        stacksUse[recipe.segChannel] = PP.optics.deconvolve3DRL(zStacks[recipe.segChannel], w, h, {
          strength: recipe.deconv.strength, pixelSize: recipe.pixelSize || 1, zStep: recipe.zStep || 5
        }).slices;
      }
      const sph = PP.advanced.analyze3DSpheroid(stacksUse, w, h, {
        segChannel: recipe.segChannel,
        targetChannel: recipe.targetChannel,
        zStep: recipe.zStep || 5,
        pixelSize: recipe.pixelSize || 1
      });
      const vol3D = PP.spatial3d ? PP.spatial3d.segment3DVolumetric(stacksUse[recipe.segChannel], w, h, {
        pixelSize: recipe.pixelSize || 1, zStep: recipe.zStep || 5
      }) : null;
      const ws3D = PP.microscopy5 ? PP.microscopy5.segment3DNucleiWatershed(stacksUse[recipe.segChannel], w, h, {
        pixelSize: recipe.pixelSize || 1, zStep: recipe.zStep || 5
      }) : null;
      const focus = V.focusScore(getImg(recipe.segChannel), w, h);
      const maskLbl = new Int32Array(w * h);
      if (sph && sph.equatorialMask) {
        for (let i = 0; i < maskLbl.length; i++) maskLbl[i] = sph.equatorialMask[i] ? 1 : 0;
      }
      return {
        n: sph ? sph.nuc3D : 0,
        width: w, height: h,
        cols: ['cx', 'cy', 'area'],
        data: [Float32Array.from([w / 2]), Float32Array.from([h / 2]), Float32Array.from([sph ? sph.volumeUm3 : 0])],
        score: { total: sph && sph.volumeUm3 > 0 ? 0.88 : 0.2, solidity: 0.9, count: sph ? sph.nuc3D : 0 },
        focus: focus.score,
        tenengrad: focus.tenengrad,
        cellMode: '3d-volumetric-spheroid',
        coloc: {},
        spheroid: sph ? {
          volumeUm3: sph.volumeUm3,
          maxRadiusUm: sph.maxRadiusUm,
          attenLengthUm: sph.attenLengthUm,
          halfPenDepthUm: sph.halfPenDepthUm,
          coreToRimRatio: sph.coreToRimRatio,
          nuc3D: sph.nuc3D,
          nuc3DWatershed: ws3D ? ws3D.count : sph.nuc3D,
          zStep: sph.zStep,
          sphericity3D: vol3D ? vol3D.meanSphericity : 0,
          lumenFrac: vol3D ? vol3D.lumenFrac : 0,
          radialBins: sph.radialBins
        } : null,
        labels: maskLbl,
        cellLabels: maskLbl,
        spotCoords: {}
      };
    }

    // === MODE C: STANDARD 2D FLUORESCENCE / RF CLASSIFIER / MEMBRANE / ORGANELLE / NEURITE / SPATIAL / SUPERRES / FRET ===
    const segRaw = getImg(recipe.segChannel);
    const bodyRaw = recipe.bodyChannel ? getImg(recipe.bodyChannel) : null;
    const memRaw = recipe.membraneChannel ? getImg(recipe.membraneChannel) : null;
    let seg;
    if (recipe.rfModel && PP.classifier) {
      const bank = (recipe.rfModel.multiChannel && PP.phenoai)
        ? PP.phenoai.extractMultiChannelFeatures(workImgs, chList, w, h)
        : PP.classifier.extractFeatureBank(segRaw, w, h);
      const pred = PP.classifier.predictRandomForest(bank, recipe.rfModel, recipe.rfModel.targetClass || 1, 0.5);
      seg = { labels: pred.labels, count: pred.count };
    } else {
      seg = V.segmentNuclei(segRaw, w, h, recipe.seg);
    }

    let cells, memInfo = null;
    if (recipe.useMembrane && memRaw && PP.membrane && seg.count > 0) {
      memInfo = PP.membrane.traceMembranes(seg.labels, seg.count, memRaw, w, h, recipe.seg.diam);
      cells = { labels: memInfo.cellLabels, mode: memInfo.mode };
    } else {
      cells = V.segmentCells(seg.labels, seg.count, bodyRaw, w, h, recipe.seg.diam);
    }

    const score = V.scoreMask(seg.labels, seg.count, segRaw, w, h, recipe.seg.diam);
    const focus = V.focusScore(segRaw, w, h);
    const sh = V.shapes(seg.labels, w, h, seg.count);
    const n = seg.count;

    const nnd = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      const xi = sh.cx[i + 1], yi = sh.cy[i + 1];
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const d = Math.hypot(xi - sh.cx[j + 1], yi - sh.cy[j + 1]);
        if (d < best) best = d;
      }
      nnd[i] = Number.isFinite(best) ? best : 0;
    }

    const cols = ['cx', 'cy', 'area', 'perim', 'circ', 'solidity', 'ecc', 'aspect', 'nnd', 'edge'];
    const data = [
      Float32Array.from({ length: n }, (_, i) => sh.cx[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.cy[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.area[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.perim[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.circ[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.solidity[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.ecc[i + 1]),
      Float32Array.from({ length: n }, (_, i) => sh.aspect[i + 1]),
      nnd,
      Float32Array.from({ length: n }, (_, i) => sh.edge[i + 1])
    ];

    if (memInfo) {
      cols.push('mem|completeness', 'mem|mean', 'mem|ratio');
      data.push(memInfo.completeness, memInfo.memMean, memInfo.memToCyto);
    }

    const spotCoords = {};
    for (const c of chList) {
      const im = getImg(c);
      const off = (recipe.offsets && recipe.offsets[c]) || 0;
      const nucSum = new Float64Array(n + 1), nucSq = new Float64Array(n + 1), nucCnt = new Int32Array(n + 1);
      const cytoSum = new Float64Array(n + 1), cytoCnt = new Int32Array(n + 1);
      for (let i = 0; i < im.length; i++) {
        const val = Math.max(0, im[i] - off);
        const nid = seg.labels[i];
        const cid = cells.labels[i];
        if (nid) { nucSum[nid] += val; nucSq[nid] += val * val; nucCnt[nid]++; }
        else if (cid) { cytoSum[cid] += val; cytoCnt[cid]++; }
      }
      const nucMean = new Float32Array(n), nucInt = new Float32Array(n), nucStd = new Float32Array(n);
      const cytoMean = new Float32Array(n), ncRatio = new Float32Array(n);
      for (let id = 1; id <= n; id++) {
        const k = id - 1;
        const nc = nucCnt[id] || 1;
        const cc = cytoCnt[id] || 0;
        const nm = nucSum[id] / nc;
        const cm = cc > 0 ? cytoSum[id] / cc : 0;
        nucMean[k] = nm;
        nucInt[k] = nucSum[id];
        nucStd[k] = Math.sqrt(Math.max(0, nucSq[id] / nc - nm * nm));
        cytoMean[k] = cm;
        ncRatio[k] = cm > 1 ? nm / cm : 0;
      }
      cols.push(c + '|nucMean', c + '|nucInt', c + '|nucStd', c + '|cytoMean', c + '|ncRatio');
      data.push(nucMean, nucInt, nucStd, cytoMean, ncRatio);

      const spotCfg = (recipe.spots || []).find((s) => s.channel === c);
      if (spotCfg) {
        const spotSrc = (recipe.deconv && recipe.deconv.spots && PP.advanced)
          ? PP.advanced.deconvolveRL(im, w, h, recipe.deconv).data
          : im;
        const bg = V.subtractTileBg(spotSrc, w, h, Math.max(40, recipe.seg.diam * 3));
        const sp = V.detectSpots(bg, w, h, spotCfg.thresh, spotCfg.s1 || 0.65, spotCfg.s2 || 1.65);
        const cntNuc = new Float32Array(n), cntCell = new Float32Array(n), spInt = new Float32Array(n);
        const coords = [];
        for (let k = 0; k < sp.xs.length; k++) {
          const p = sp.ys[k] * w + sp.xs[k];
          const nid = seg.labels[p];
          const cid = cells.labels[p];
          if (nid) { cntNuc[nid - 1]++; spInt[nid - 1] += sp.vals[k]; }
          if (cid) cntCell[cid - 1]++;
          coords.push([sp.xs[k], sp.ys[k], nid || 0, cid || 0]);
        }
        spotCoords[c] = coords;
        cols.push(c + '|spots', c + '|cellSpots', c + '|spotInt');
        data.push(cntNuc, cntCell, spInt);
      }
    }

    const coloc = {};
    for (const pair of (recipe.colocPairs || [])) {
      const [c1, c2] = pair;
      if (!images[c1] || !images[c2]) continue;
      const key = `${c1}~${c2}`;
      const off1 = (recipe.offsets && recipe.offsets[c1]) || 0;
      const off2 = (recipe.offsets && recipe.offsets[c2]) || 0;
      coloc[key] = colocMetrics(getImg(c1), getImg(c2), cells.labels, off1, off2);
    }

    // Optional Organelle Network & Mitophagy metrics
    let organelle = null;
    if (recipe.organelle && recipe.organelle.mitoChannel && images[recipe.organelle.mitoChannel] && PP.advanced) {
      organelle = PP.advanced.analyzeOrganelleNetwork(
        getImg(recipe.organelle.mitoChannel),
        recipe.organelle.lysoChannel ? getImg(recipe.organelle.lysoChannel) : null,
        recipe.organelle.potChannel ? getImg(recipe.organelle.potChannel) : null,
        seg.labels,
        bodyRaw ? cells.labels : null,
        seg.count,
        w, h,
        { deconv: recipe.deconv || null }
      );
    }

    // Optional ADC Trafficking share & lysosomal delivery
    let adc = null;
    if (recipe.adc && recipe.adc.adcChannel && images[recipe.adc.adcChannel] && PP.advanced) {
      adc = PP.advanced.analyzeADCTrafficking(
        getImg(recipe.adc.adcChannel),
        recipe.adc.lysoChannel ? getImg(recipe.adc.lysoChannel) : null,
        seg.labels,
        cells.labels,
        w, h
      );
    }

    // Optional Neurite / Filament Sholl Analysis
    let neurite = null;
    if (recipe.neurite && recipe.neurite.filChannel && images[recipe.neurite.filChannel] && PP.spatial3d) {
      neurite = PP.spatial3d.analyzeFilaments(
        getImg(recipe.neurite.filChannel),
        seg.labels,
        seg.count,
        recipe.neurite.synChannel ? getImg(recipe.neurite.synChannel) : null,
        w, h,
        { pixelSize: recipe.pixelSize || 1.0 }
      );
    }

    // Optional Multiplexed Tissue Spatial Biology (Tumor / Immune / Stroma phenotyping + Ripley L(r)-r)
    let spatial = null;
    if (recipe.spatial && PP.spatial3d && n >= 6) {
      const tumCol = recipe.spatial.tumorChannel ? cols.indexOf(recipe.spatial.tumorChannel + '|nucMean') : -1;
      const immCol = recipe.spatial.immuneChannel ? cols.indexOf(recipe.spatial.immuneChannel + '|nucMean') : -1;
      const tumGate = tumCol >= 0 ? PP.stats.quantile(Array.from(data[tumCol]), 0.55) : Infinity;
      const immGate = immCol >= 0 ? PP.stats.quantile(Array.from(data[immCol]), 0.65) : Infinity;
      const cellObjs = [];
      for (let i = 0; i < n; i++) {
        const isImm = immCol >= 0 && data[immCol][i] > immGate;
        const isTum = !isImm && tumCol >= 0 && data[tumCol][i] > tumGate;
        cellObjs.push({ x: sh.cx[i + 1], y: sh.cy[i + 1], type: isImm ? 'Immune' : isTum ? 'Tumor' : 'Stroma' });
      }
      spatial = PP.spatial3d.analyzeSpatialMicroenvironment(cellObjs, w, h);
    }

    // Optional Super-Resolution FRC Resolution QC + DBSCAN Cluster Analysis
    let superres = null;
    if (recipe.superres && PP.spatial3d) {
      const srCh = recipe.targetChannel || recipe.segChannel;
      const srIm = getImg(srCh);
      const frc = PP.spatial3d.computeFRC(srIm, w, h, (recipe.pixelSize || 0.1) * 1000);
      const spPts = (spotCoords[srCh] || []).map(([x, y]) => ({ x, y }));
      const db = spPts.length >= 3 ? PP.spatial3d.clusterDBSCAN(spPts, 8, 3) : { clusterCount: 0, clusteredPct: 0, meanClusterSize: 0 };
      superres = { resolutionPx: frc.resolutionPx, resolutionNm: frc.resolutionNm, clusterCount: db.clusterCount, clusteredPct: db.clusteredPct, meanClusterSize: db.meanClusterSize };
    }

    // Optional Sensitized FRET & Ratiometric Biosensor quantification
    let fret = null;
    if (recipe.fret && recipe.fret.donorChannel && recipe.fret.acceptorChannel && PP.microscopy5) {
      const dIm = getImg(recipe.fret.donorChannel), aIm = getImg(recipe.fret.acceptorChannel);
      const fIm = recipe.fret.fretChannel ? getImg(recipe.fret.fretChannel) : null;
      if (dIm && aIm) {
        const fr = PP.microscopy5.analyzeFRETRatio(dIm, aIm, fIm, w, h);
        fret = { meanFRET: fr.meanFRET, medianFRET: fr.medianFRET, meanRatio: fr.meanRatio, medianRatio: fr.medianRatio, validPixels: fr.validPixels };
      }
    }

    // Mean field intensity of target/seg channel (for FRAP recovery & Ca2+ functional spike kinetics)
    const funcCh = recipe.targetChannel || recipe.segChannel;
    const funcIm = getImg(funcCh);
    const funcOff = (recipe.offsets && recipe.offsets[funcCh]) || 0;
    let fSum = 0;
    for (let i = 0; i < funcIm.length; i++) fSum += Math.max(0, funcIm[i] - funcOff);
    const fieldMean = +(fSum / (funcIm.length || 1)).toFixed(2);

    return {
      n, width: w, height: h, cols, data,
      score, focus: focus.score, tenengrad: focus.tenengrad,
      cellMode: cells.mode, coloc,
      membraneCompleteness: memInfo ? memInfo.meanCompleteness : null,
      organelle, adc, neurite, spatial, superres, fret, fieldMean,
      spotCountTotal: Object.values(spotCoords).reduce((s, a) => s + a.length, 0),
      labels: seg.labels,
      cellLabels: cells.labels,
      spotCoords
    };
  }

  async function handle(job) {
    if (job.type === 'inspect') {
      const buf = await loadArrayBuffer(job.src);
      return PP.imgio ? PP.imgio.inspectImage(buf, job.src.path) : PP.tiff.inspect(buf);
    }
    if (job.type === 'load') {
      const images = {}, zStacks = {};
      let w = 0, h = 0, bits = 16;
      const chs = Object.keys(job.field.channels).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      for (const c of chs) {
        if (job.keepZ && job.field.channels[c].length > 1) {
          const st = await loadChannelStack(job.field.channels[c]);
          zStacks[c] = st.slices;
          const mip = Float32Array.from(st.slices[0]);
          for (let k = 1; k < st.slices.length; k++) {
            for (let i = 0; i < mip.length; i++) if (st.slices[k][i] > mip[i]) mip[i] = st.slices[k][i];
          }
          images[c] = mip; w = st.width; h = st.height; bits = st.bits;
        } else {
          const p = await loadChannelMIP(job.field.channels[c]);
          images[c] = p.data; w = p.width; h = p.height; bits = p.bits;
        }
      }
      return { images, zStacks: job.keepZ ? zStacks : null, width: w, height: h, bits };
    }
    if (job.type === 'describe') {
      try {
        const loaded = await handle({ type: 'load', field: job.field });
        const stats = {};
        for (const c of Object.keys(loaded.images).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
          stats[c] = PP.vision.describeChannel(loaded.images[c], loaded.width, loaded.height, loaded.bits);
        }
        return { key: job.field.key, stats, width: loaded.width, height: loaded.height, bits: loaded.bits, images: job.keepImages ? loaded.images : undefined };
      } catch (err) {
        return { key: job.field.key, damaged: true, error: err && err.message ? err.message : String(err) };
      }
    }
    if (job.type === 'measure') {
      try {
        const keepZ = !!(job.recipe && job.recipe.mode === '3d');
        const loaded = job.images
          ? { images: job.images, zStacks: job.zStacks || null, width: job.width, height: job.height }
          : await handle({ type: 'load', field: job.field, keepZ });
        let res = extractField(loaded.images, loaded.width, loaded.height, job.recipe, job.flatFields, loaded.zStacks);
        let rescued = false;
        if (job.recipe.mode === '2d' && !job.recipe.rfModel && job.baselineScore && job.baselineScore > 0.35 && res.score.total < job.baselineScore * 0.72 && !job.recipe.locked) {
          const altRecipe = JSON.parse(JSON.stringify(job.recipe));
          altRecipe.seg.method = altRecipe.seg.method === 'local' ? 'li' : 'local';
          altRecipe.seg.scale = altRecipe.seg.method === 'local' ? 0.9 : 0.85;
          const alt = extractField(loaded.images, loaded.width, loaded.height, altRecipe, job.flatFields);
          if (alt.score.total > res.score.total + 0.04) {
            res = alt;
            rescued = true;
            res.rescueNote = `Switched ${job.recipe.seg.method}→${altRecipe.seg.method} (score ${res.score.total.toFixed(2)})`;
          }
        }
        return {
          key: job.field.key,
          n: res.n, width: res.width, height: res.height,
          cols: res.cols, data: res.data,
          score: res.score, focus: res.focus, tenengrad: res.tenengrad,
          cellMode: res.cellMode, coloc: res.coloc,
          membraneCompleteness: res.membraneCompleteness,
          organelle: res.organelle, adc: res.adc,
          neurite: res.neurite || null, spatial: res.spatial || null, superres: res.superres || null,
          fret: res.fret || null, wound: res.wound || null,
          fieldMean: res.fieldMean ?? 0,
          spheroid: res.spheroid || null, organoid: res.organoid || null,
          rescued, rescueNote: res.rescueNote || null,
          spotCoords: job.keepMasks ? res.spotCoords : undefined,
          labels: job.keepMasks ? res.labels : undefined,
          cellLabels: job.keepMasks ? res.cellLabels : undefined
        };
      } catch (err) {
        return {
          key: job.field.key,
          damaged: true,
          error: err && err.message ? err.message : String(err),
          n: 0, width: 0, height: 0, cols: [], data: [],
          score: { total: 0 }, focus: 0, tenengrad: 0, coloc: {}
        };
      }
    }
    throw new Error('Unknown worker job type: ' + job.type);
  }

  PP.measure = { handle, extractField, loadChannelMIP, loadChannelStack, colocMetrics };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
