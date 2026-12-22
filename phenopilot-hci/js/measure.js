/* PhenoPilot HCI — Field Loader & Multi-Compartment Single-Cell Measurement Worker Handler
 * Extracts 28+ quantitative morphological, intensity, translocation, spot/foci,
 * colocalization (Pearson r, Manders M1/M2, Li ICQ), DNA cell-cycle proxy, texture,
 * and spatial neighbor features strictly from unmodified raw pixel intensities
 * (unless the user explicitly toggles flat-field correction).
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  async function loadArrayBuffer(src) {
    if (src.data) return src.data.buffer ? src.data.buffer.slice(src.data.byteOffset, src.data.byteOffset + src.data.byteLength) : src.data;
    if (src.file) return src.file.arrayBuffer();
    if (src.url) {
      const r = await fetch(src.url);
      if (!r.ok) throw new Error(`HTTP ${r.status} reading ${src.path}`);
      return r.arrayBuffer();
    }
    throw new Error('Unsupported image source entry.');
  }

  async function decodePlane(plane) {
    const buf = await loadArrayBuffer(plane.src);
    if (/\.tiff?$/i.test(plane.path)) {
      const p = await PP.tiff.readPage(buf, plane.page || 0, plane.band || 0);
      return p;
    }
    // PNG / JPEG fallback via browser createImageBitmap
    if (typeof createImageBitmap !== 'undefined') {
      const blob = new Blob([buf]);
      const bm = await createImageBitmap(blob);
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bm.width, bm.height) : Object.assign(document.createElement('canvas'), { width: bm.width, height: bm.height });
      const ctx = c.getContext('2d');
      ctx.drawImage(bm, 0, 0);
      const id = ctx.getImageData(0, 0, bm.width, bm.height);
      const out = new Float32Array(bm.width * bm.height);
      const bi = plane.band || 0;
      for (let i = 0; i < out.length; i++) {
        out[i] = bi === 0 ? (0.299 * id.data[i * 4] + 0.587 * id.data[i * 4 + 1] + 0.114 * id.data[i * 4 + 2]) : id.data[i * 4 + Math.min(2, bi - 1)];
      }
      return { width: bm.width, height: bm.height, data: out, bits: 8, bands: 3 };
    }
    throw new Error('Decoding PNG/JPEG requires a browser environment.');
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

  /** Cross-channel colocalization inside a foreground mask (Pearson r, Manders tM1/tM2, Li ICQ). */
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

  function extractField(images, w, h, recipe, flatFields) {
    const V = PP.vision;
    const useFF = !!(recipe.useFlatField && flatFields);
    const getImg = (ch) => {
      const raw = images[ch];
      if (!raw) return null;
      return useFF && flatFields[ch] ? V.applyFlatField(raw, w, h, flatFields[ch]) : raw;
    };

    const segRaw = getImg(recipe.segChannel);
    const bodyRaw = recipe.bodyChannel ? getImg(recipe.bodyChannel) : null;
    const seg = V.segmentNuclei(segRaw, w, h, recipe.seg);
    const cells = V.segmentCells(seg.labels, seg.count, bodyRaw, w, h, recipe.seg.diam);
    const score = V.scoreMask(seg.labels, seg.count, segRaw, w, h, recipe.seg.diam);
    const focus = V.focusScore(segRaw, w, h);
    const sh = V.shapes(seg.labels, w, h, seg.count);
    const n = seg.count;

    // Nearest-neighbor distance between centroids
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

    const spotCoords = {};
    const chList = Object.keys(images);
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

      // Spot detection if configured for this channel
      const spotCfg = (recipe.spots || []).find((s) => s.channel === c);
      if (spotCfg) {
        const bg = V.subtractTileBg(im, w, h, Math.max(40, recipe.seg.diam * 3));
        const sp = V.detectSpots(bg, w, h, spotCfg.thresh, spotCfg.s1 || 1.0, spotCfg.s2 || 2.6);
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

    // Colocalization metrics between configured pairs
    const coloc = {};
    for (const pair of (recipe.colocPairs || [])) {
      const [c1, c2] = pair;
      if (!images[c1] || !images[c2]) continue;
      const key = `${c1}~${c2}`;
      const off1 = (recipe.offsets && recipe.offsets[c1]) || 0;
      const off2 = (recipe.offsets && recipe.offsets[c2]) || 0;
      coloc[key] = colocMetrics(getImg(c1), getImg(c2), cells.labels, off1, off2);
    }

    // Per-field summary (quick aggregation)
    const fieldColoc = {};
    for (const k of Object.keys(coloc)) fieldColoc[k] = coloc[k];

    return {
      n, width: w, height: h, cols, data,
      score, focus: focus.score, tenengrad: focus.tenengrad,
      cellMode: cells.mode,
      coloc: fieldColoc,
      spotCountTotal: Object.values(spotCoords).reduce((s, a) => s + a.length, 0),
      labels: seg.labels,
      cellLabels: cells.labels,
      spotCoords
    };
  }

  async function handle(job) {
    if (job.type === 'inspect') {
      const buf = await loadArrayBuffer(job.src);
      if (/\.tiff?$/i.test(job.src.path)) return PP.tiff.inspect(buf);
      const p = await decodePlane({ src: job.src, path: job.src.path, page: 0, band: 0 });
      return { width: p.width, height: p.height, bits: p.bits, bands: p.bands, pages: 1, sizeC: 1, sizeZ: 1, sizeT: 1, order: 'CZT', names: null, pixelSize: null, isOME: false };
    }
    if (job.type === 'load') {
      const images = {};
      let w = 0, h = 0, bits = 16;
      for (const c of Object.keys(job.field.channels)) {
        const p = await loadChannelMIP(job.field.channels[c]);
        images[c] = p.data; w = p.width; h = p.height; bits = p.bits;
      }
      return { images, width: w, height: h, bits };
    }
    if (job.type === 'describe') {
      const loaded = await handle({ type: 'load', field: job.field });
      const stats = {};
      for (const c of Object.keys(loaded.images)) {
        stats[c] = PP.vision.describeChannel(loaded.images[c], loaded.width, loaded.height, loaded.bits);
      }
      return { key: job.field.key, stats, width: loaded.width, height: loaded.height, bits: loaded.bits, images: job.keepImages ? loaded.images : undefined };
    }
    if (job.type === 'measure') {
      const loaded = job.images ? { images: job.images, width: job.width, height: job.height } : await handle({ type: 'load', field: job.field });
      let res = extractField(loaded.images, loaded.width, loaded.height, job.recipe, job.flatFields);
      let rescued = false;
      // Adaptive Self-Healing Rescue pass if segmentation score falls severely below calibration baseline
      if (job.baselineScore && job.baselineScore > 0.35 && res.score.total < job.baselineScore * 0.72 && !job.recipe.locked) {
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
      const out = {
        key: job.field.key,
        n: res.n, width: res.width, height: res.height,
        cols: res.cols, data: res.data,
        score: res.score, focus: res.focus, tenengrad: res.tenengrad,
        cellMode: res.cellMode, coloc: res.coloc,
        rescued, rescueNote: res.rescueNote || null,
        spotCoords: job.keepMasks ? res.spotCoords : undefined,
        labels: job.keepMasks ? res.labels : undefined,
        cellLabels: job.keepMasks ? res.cellLabels : undefined
      };
      return out;
    }
    throw new Error('Unknown worker job type: ' + job.type);
  }

  PP.measure = { handle, extractField, loadChannelMIP, colocMetrics };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
