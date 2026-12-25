/* PhenoPilot HCI v4.0 — Advanced Microscopy Modalities Engine
 *   1. True 3D Volumetric Instance Segmentation & Morphometry (volume, surface area, sphericity, lumen, 3D distances)
 *   2. Global 4D Live-Cell Lineage Tracking (LAP linking, gap closing, mother->daughter trees, migration, immune contacts)
 *   3. Filament / Neurite / Vasculature Tracing & Sholl Concentric-Ring Analysis (+ synaptic puncta along neurites)
 *   4. Multiplexed Tissue Spatial Biology (cell phenotyping, k-NN neighborhood enrichment, Ripley's L(r)-r, infiltration)
 *   5. Super-Resolution & Functional Dynamics: Fourier Ring Correlation (FRC), DBSCAN SMLM clustering, FRAP & Ca2+ spikes
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /* ================= 1. TRUE 3D VOLUMETRIC INSTANCE SEGMENTATION ================= */
  function segment3DVolumetric(slices, w, h, opts = {}) {
    const V = PP.vision;
    const nZ = slices.length;
    if (!nZ) return null;
    const px = opts.pixelSize || 1.0, zStep = opts.zStep || 3.0;
    const sm = PP.optics ? PP.optics.gaussian3D(slices, w, h, 1.2, 0.7) : slices.map((s) => V.gaussian(s, w, h, 1.2));

    // Global 3D Otsu threshold on pooled sampled voxels
    const pool = [];
    const stride = Math.max(1, Math.floor((nZ * w * h) / 12000));
    let idx = 0;
    for (let z = 0; z < nZ; z++) {
      for (let i = 0; i < w * h; i++) { if ((idx++ % stride) === 0) pool.push(sm[z][i]); }
    }
    const bg = V.percentile(pool, 0.15);
    const sub = sm.map((sl) => Float32Array.from(sl, (v) => Math.max(0, v - bg)));
    const thr = Math.max(V.percentile(sub[Math.floor(nZ / 2)], 0.45) * 1.6, V.thresholdOtsu(sub[Math.floor(nZ / 2)]) * 0.85);

    const N = nZ * w * h, wh = w * h;
    const mask = new Uint8Array(N);
    for (let z = 0; z < nZ; z++) {
      const s = sub[z], off = z * wh;
      for (let i = 0; i < wh; i++) mask[off + i] = s[i] > thr ? 1 : 0;
    }

    // 6-connected 3D Connected Components
    const labels = new Int32Array(N);
    const queue = new Int32Array(N);
    let count = 0;
    for (let p = 0; p < N; p++) {
      if (!mask[p] || labels[p]) continue;
      count++;
      let qh = 0, qt = 0;
      queue[qt++] = p; labels[p] = count;
      while (qh < qt) {
        const cur = queue[qh++];
        const z = (cur / wh) | 0, rem = cur - z * wh, y = (rem / w) | 0, x = rem - y * w;
        const tryNb = (q) => { if (mask[q] && !labels[q]) { labels[q] = count; queue[qt++] = q; } };
        if (x > 0) tryNb(cur - 1);
        if (x + 1 < w) tryNb(cur + 1);
        if (y > 0) tryNb(cur - w);
        if (y + 1 < h) tryNb(cur + w);
        if (z > 0) tryNb(cur - wh);
        if (z + 1 < nZ) tryNb(cur + wh);
      }
    }

    // Per-object 3D morphometry: anisotropic volume (µm³), surface area (µm²), sphericity, centroid, lumen ratio
    const vox = new Int32Array(count + 1);
    const surfXY = new Int32Array(count + 1), surfZ = new Int32Array(count + 1);
    const sx = new Float64Array(count + 1), sy = new Float64Array(count + 1), sz = new Float64Array(count + 1);
    for (let z = 0; z < nZ; z++) {
      const off = z * wh;
      for (let y = 0; y < h; y++) {
        const r = off + y * w;
        for (let x = 0; x < w; x++) {
          const p = r + x, id = labels[p];
          if (!id) continue;
          vox[id]++; sx[id] += x; sy[id] += y; sz[id] += z;
          if (x === 0 || labels[p - 1] !== id) surfXY[id]++;
          if (x === w - 1 || labels[p + 1] !== id) surfXY[id]++;
          if (y === 0 || labels[p - w] !== id) surfXY[id]++;
          if (y === h - 1 || labels[p + w] !== id) surfXY[id]++;
          if (z === 0 || labels[p - wh] !== id) surfZ[id]++;
          if (z === nZ - 1 || labels[p + wh] !== id) surfZ[id]++;
        }
      }
    }

    const objects = [];
    const voxelVol = px * px * zStep;
    const faceXY = px * zStep, faceZ = px * px;
    for (let id = 1; id <= count; id++) {
      if (vox[id] < 24) continue;
      const vol = vox[id] * voxelVol;
      const area = Math.max(1e-6, surfXY[id] * faceXY + surfZ[id] * faceZ);
      const sph = Math.min(1, (Math.pow(Math.PI, 1 / 3) * Math.pow(6 * vol, 2 / 3)) / area);
      objects.push({
        id,
        voxels: vox[id],
        volumeUm3: +vol.toFixed(1),
        surfaceAreaUm2: +area.toFixed(1),
        sphericity: +sph.toFixed(3),
        cx: +(sx[id] / vox[id]).toFixed(1),
        cy: +(sy[id] / vox[id]).toFixed(1),
        cz: +(sz[id] / vox[id]).toFixed(2)
      });
    }

    // Measure lumen fraction inside equatorial slice (interior holes vs filled shell)
    const midZ = Math.floor(nZ / 2);
    const midMask = mask.subarray(midZ * wh, (midZ + 1) * wh);
    const midFilled = V.fillHoles(midMask, w, h);
    let rawPx = 0, fillPx = 0;
    for (let i = 0; i < wh; i++) { if (midMask[i]) rawPx++; if (midFilled[i]) fillPx++; }
    const lumenFrac = fillPx > 0 ? +Math.max(0, (fillPx - rawPx) / fillPx).toFixed(3) : 0;

    return {
      count: objects.length,
      objects,
      totalVolumeUm3: +objects.reduce((s, o) => s + o.volumeUm3, 0).toFixed(1),
      meanSphericity: objects.length ? +PP.stats.mean(objects.map((o) => o.sphericity)).toFixed(3) : 0,
      lumenFrac,
      zStep,
      pixelSize: px
    };
  }

  /* ================= 2. GLOBAL 4D LINEAGE TRACKING (LAP + GAP CLOSING) ================= */
  function trackLineages4D(frameResults, opts = {}) {
    if (!frameResults || frameResults.length < 2) return null;
    const maxStep = opts.maxStepPx || 26;
    const pxUm = opts.pixelSize || 1.0;

    const getObjs = (r, t) => {
      const ix = r.cols.indexOf('cx'), iy = r.cols.indexOf('cy'), ia = r.cols.indexOf('area');
      const arr = [];
      for (let i = 0; i < r.n; i++) arr.push({ t, idx: i, x: r.data[ix][i], y: r.data[iy][i], area: ia >= 0 ? r.data[ia][i] : 100 });
      return arr;
    };

    let nextId = 1;
    const tracks = new Map(); // trackId -> { id, parentId, points: [{t,x,y,area}], status: 'active'|'divided'|'died'|'lost' }
    const frames = frameResults.map((r, t) => getObjs(r, t));
    let activeIds = [];

    for (const o of frames[0]) {
      const id = nextId++;
      tracks.set(id, { id, parentId: null, points: [o], status: 'active', lastT: 0 });
      activeIds.push(id);
    }

    let divisions = 0, deaths = 0;
    for (let t = 1; t < frames.length; t++) {
      const cur = frames[t];
      // Candidates include active tracks + tracks missed in t-1 (1-frame gap closing!)
      const cands = [...tracks.values()].filter((tr) => tr.status === 'active' && (t - tr.lastT) <= 2);
      const edges = [];
      for (const tr of cands) {
        const last = tr.points[tr.points.length - 1];
        const gapFactor = (t - tr.lastT) === 2 ? 1.35 : 1.0;
        for (let j = 0; j < cur.length; j++) {
          const d = Math.hypot(last.x - cur[j].x, last.y - cur[j].y);
          if (d <= maxStep * gapFactor) edges.push({ tr, j, cost: d + (t - tr.lastT - 1) * 6 });
        }
      }
      edges.sort((a, b) => a.cost - b.cost);
      const usedTr = new Set(), usedObj = new Set();
      for (const e of edges) {
        if (usedTr.has(e.tr.id) || usedObj.has(e.j)) continue;
        usedTr.add(e.tr.id); usedObj.add(e.j);
        e.tr.points.push(cur[e.j]); e.tr.lastT = t;
      }

      // Check unmatched new objects for mitotic mother -> daughter split
      for (let j = 0; j < cur.length; j++) {
        if (usedObj.has(j)) continue;
        const o = cur[j];
        let bestParent = null, bestD = maxStep * 1.2;
        for (const tr of cands) {
          if (tr.lastT !== t) continue;
          const prevPt = tr.points[tr.points.length - 2] || tr.points[0];
          const d = Math.hypot(prevPt.x - o.x, prevPt.y - o.y);
          if (d < bestD) { bestD = d; bestParent = tr; }
        }
        const id = nextId++;
        if (bestParent && o.x > 8 && o.y > 8) {
          divisions++;
          tracks.set(id, { id, parentId: bestParent.id, points: [o], status: 'active', lastT: t });
        } else {
          tracks.set(id, { id, parentId: null, points: [o], status: 'active', lastT: t });
        }
      }

      // Mark tracks missing for >= 2 frames inside interior as cell death
      const W = frameResults[t].width || 192, H = frameResults[t].height || 192;
      for (const tr of cands) {
        if (!usedTr.has(tr.id) && (t - tr.lastT) >= 2) {
          const last = tr.points[tr.points.length - 1];
          const inside = last.x > 12 && last.y > 12 && last.x < W - 12 && last.y < H - 12;
          tr.status = inside ? 'died' : 'lost';
          if (inside) deaths++;
        }
      }
    }
    // Check last-frame disappearances cleanly
    const lastT = frames.length - 1;
    const W = frameResults[lastT].width || 192, H = frameResults[lastT].height || 192;
    for (const tr of tracks.values()) {
      if (tr.status === 'active' && tr.lastT === lastT - 1) {
        const last = tr.points[tr.points.length - 1];
        if (last.x > 12 && last.y > 12 && last.x < W - 12 && last.y < H - 12) { tr.status = 'died'; deaths++; }
      }
    }

    // Compute speed (µm/frame), straightness (persistence), and lineage tree summary
    const speeds = [], straightnesses = [];
    for (const tr of tracks.values()) {
      if (tr.points.length < 2) continue;
      let pathLen = 0;
      for (let i = 1; i < tr.points.length; i++) {
        pathLen += Math.hypot(tr.points[i].x - tr.points[i - 1].x, tr.points[i].y - tr.points[i - 1].y);
      }
      const disp = Math.hypot(tr.points[tr.points.length - 1].x - tr.points[0].x, tr.points[tr.points.length - 1].y - tr.points[0].y);
      const dt = Math.max(1, tr.points[tr.points.length - 1].t - tr.points[0].t);
      speeds.push((pathLen * pxUm) / dt);
      if (pathLen > 2) straightnesses.push(disp / pathLen);
    }

    const initN = Math.max(1, frames[0].length);
    return {
      totalTracks: tracks.size,
      initialCells: frames[0].length,
      finalCells: frames[lastT].length,
      divisions,
      deaths,
      divisionPct: +((100 * divisions) / initN).toFixed(1),
      deathPct: +((100 * deaths) / initN).toFixed(1),
      meanSpeedUmPerFrame: speeds.length ? +PP.stats.mean(speeds).toFixed(2) : 0,
      meanPersistence: straightnesses.length ? +PP.stats.mean(straightnesses).toFixed(3) : 0,
      lineages: [...tracks.values()].filter((tr) => tr.parentId !== null).map((tr) => ({ child: tr.id, parent: tr.parentId, bornAt: tr.points[0].t }))
    };
  }

  /* ================= 3. NEURITE / FILAMENT TRACING & SHOLL ANALYSIS ================= */
  function analyzeFilaments(filRaw, somaLabels, somaCount, synRaw, w, h, opts = {}) {
    const V = PP.vision;
    const px = opts.pixelSize || 1.0;
    const bg = V.subtractTileBg(filRaw, w, h, Math.min(w, h) / 3);
    const ridge = PP.membrane ? PP.membrane.hessianRidge(bg, w, h, 1.4) : V.gaussian(bg, w, h, 1.0);
    const rMax = Math.max(1e-4, V.percentile(ridge, 0.99));
    const bMax = Math.max(1e-4, V.percentile(bg, 0.99));
    const comb = new Float32Array(w * h);
    for (let i = 0; i < comb.length; i++) comb[i] = 0.45 * (bg[i] / bMax) + 0.55 * (ridge[i] / rMax);
    const thr = Math.max(V.percentile(comb, 0.65) * 1.5, V.thresholdOtsu(comb) * 0.72);
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < comb.length; i++) if (comb[i] > thr && !somaLabels[i]) mask[i] = 1;

    const skel = PP.advanced ? PP.advanced.skeletonize(mask, w, h, 12) : mask;
    let totalLenPx = 0, junctions = 0, endpoints = 0;
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        if (!skel[p]) continue;
        totalLenPx++;
        const nb = skel[p - 1] + skel[p + 1] + skel[p - w] + skel[p + w] + skel[p - w - 1] + skel[p - w + 1] + skel[p + w - 1] + skel[p + w + 1];
        if (nb === 1) endpoints++;
        else if (nb >= 3) junctions++;
      }
    }

    // Sholl concentric-ring intersection profile vs distance from nearest soma
    const invSoma = new Uint8Array(w * h);
    for (let i = 0; i < invSoma.length; i++) invSoma[i] = somaLabels[i] ? 0 : 1;
    const dist = V.edt(invSoma, w, h);
    const radii = [10, 20, 30, 40, 50, 60];
    const sholl = radii.map((rad) => {
      let hits = 0;
      for (let i = 0; i < skel.length; i++) if (skel[i] && Math.abs(dist[i] - rad) <= 0.75) hits++;
      return { radiusUm: +(rad * px).toFixed(1), intersections: Math.round(hits / Math.max(1, somaCount)) };
    });
    const shollMax = Math.max(0, ...sholl.map((s) => s.intersections));

    // Synaptic puncta density along neurites (spots per 100 µm of neurite)
    let synPer100Um = 0;
    if (synRaw && totalLenPx > 10) {
      const sBg = V.subtractTileBg(synRaw, w, h, Math.min(w, h) / 3);
      const sp = V.detectSpots(sBg, w, h, Math.max(100, V.percentile(sBg, 0.96) * 0.45), 0.7, 1.8);
      let onNeurite = 0;
      for (let k = 0; k < sp.xs.length; k++) {
        const x = sp.xs[k], y = sp.ys[k];
        let near = false;
        for (let dy = -2; dy <= 2 && !near; dy++) {
          for (let dx = -2; dx <= 2 && !near; dx++) {
            const yy = y + dy, xx = x + dx;
            if (yy >= 0 && yy < h && xx >= 0 && xx < w && mask[yy * w + xx]) near = true;
          }
        }
        if (near) onNeurite++;
      }
      synPer100Um = +((onNeurite / Math.max(1, totalLenPx * px)) * 100).toFixed(2);
    }

    return {
      totalLengthUm: +(totalLenPx * px).toFixed(1),
      lengthPerNeuronUm: +((totalLenPx * px) / Math.max(1, somaCount)).toFixed(1),
      junctions,
      endpoints,
      shollMax,
      sholl,
      synPer100Um
    };
  }

  /* ================= 4. SPATIAL BIOLOGY & TISSUE MICROENVIRONMENT ================= */
  function analyzeSpatialMicroenvironment(cells, w, h, opts = {}) {
    // cells: [{x, y, type: 'Tumor'|'Immune'|'Stroma'}]
    const n = cells.length;
    if (n < 6) return null;
    const area = w * h;
    const types = [...new Set(cells.map((c) => c.type))].sort();
    const kNN = Math.min(opts.k || 5, n - 1);

    // Ripley's L(r) - r clustering metric at r = 24 px (>0 = clustered, 0 = CSR random, <0 = dispersed)
    const rEval = opts.radiusPx || 24;
    let pairsWithin = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.hypot(cells[i].x - cells[j].x, cells[i].y - cells[j].y) <= rEval) pairsWithin += 2;
      }
    }
    const K = (area * pairsWithin) / (n * (n - 1));
    const LminusR = +(Math.sqrt(K / Math.PI) - rEval).toFixed(2);

    // k-NN Neighborhood Enrichment (observed / expected co-occurrence ratio between cell types)
    const typeCounts = Object.fromEntries(types.map((t) => [t, cells.filter((c) => c.type === t).length]));
    const obs = {};
    for (const t1 of types) obs[t1] = Object.fromEntries(types.map((t2) => [t2, 0]));

    let immToTumorSum = 0, immN = 0;
    for (let i = 0; i < n; i++) {
      const dists = [];
      let minTumor = Infinity;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const d = Math.hypot(cells[i].x - cells[j].x, cells[i].y - cells[j].y);
        dists.push({ j, d });
        if (cells[i].type === 'Immune' && cells[j].type === 'Tumor' && d < minTumor) minTumor = d;
      }
      if (cells[i].type === 'Immune' && Number.isFinite(minTumor)) { immToTumorSum += minTumor; immN++; }
      dists.sort((a, b) => a.d - b.d);
      for (let k = 0; k < kNN; k++) obs[cells[i].type][cells[dists[k].j].type]++;
    }

    const enrichment = {};
    for (const t1 of types) {
      enrichment[t1] = {};
      for (const t2 of types) {
        const expected = typeCounts[t1] * kNN * (typeCounts[t2] / n);
        enrichment[t1][t2] = expected > 0.5 ? +(obs[t1][t2] / expected).toFixed(2) : 0;
      }
    }
    return {
      cellCount: n,
      typeCounts,
      ripleyLMinusR: LminusR,
      spatialPattern: LminusR > 3 ? 'Clustered' : LminusR < -3 ? 'Dispersed' : 'Random (CSR)',
      enrichment,
      immuneToTumorDistPx: immN ? +(immToTumorSum / immN).toFixed(1) : null
    };
  }

  /* ================= 5. SUPER-RESOLUTION (FRC, DBSCAN) & FUNCTIONAL (FRAP, Ca2+) ================= */
  /** Fast 1D radix-2 FFT (Cooley-Tukey) for Fourier Ring Correlation. */
  function fft1d(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len, wRe = Math.cos(ang), wIm = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let curRe = 1, curIm = 0;
        for (let j = 0; j < (len >> 1); j++) {
          const uRe = re[i + j], uIm = im[i + j];
          const vRe = re[i + j + (len >> 1)] * curRe - im[i + j + (len >> 1)] * curIm;
          const vIm = re[i + j + (len >> 1)] * curIm + im[i + j + (len >> 1)] * curRe;
          re[i + j] = uRe + vRe; im[i + j] = uIm + vIm;
          re[i + j + (len >> 1)] = uRe - vRe; im[i + j + (len >> 1)] = uIm - vIm;
          const nRe = curRe * wRe - curIm * wIm;
          curIm = curRe * wIm + curIm * wRe; curRe = nRe;
        }
      }
    }
  }

  function fft2d(img, N) {
    const re = Float64Array.from(img), im = new Float64Array(N * N);
    const rowRe = new Float64Array(N), rowIm = new Float64Array(N);
    for (let y = 0; y < N; y++) {
      rowRe.set(re.subarray(y * N, (y + 1) * N)); rowIm.fill(0);
      fft1d(rowRe, rowIm);
      re.set(rowRe, y * N); im.set(rowIm, y * N);
    }
    for (let x = 0; x < N; x++) {
      for (let y = 0; y < N; y++) { rowRe[y] = re[y * N + x]; rowIm[y] = im[y * N + x]; }
      fft1d(rowRe, rowIm);
      for (let y = 0; y < N; y++) { re[y * N + x] = rowRe[y]; im[y * N + x] = rowIm[y]; }
    }
    return { re, im };
  }

  /** Single-image Fourier Ring Correlation (FRC) resolution QC via odd/even sub-image split (1/7 threshold). */
  function computeFRC(raw, w, h, pixelSizeNm = 100) {
    // Split into two half-size interleaved sub-images of power-of-2 size N (max 64 for <10ms speed)
    let N = 64;
    while (N * 2 > Math.min(w, h) && N > 16) N >>= 1;
    const a = new Float64Array(N * N), b = new Float64Array(N * N);
    const y0 = Math.floor((h - N * 2) / 2), x0 = Math.floor((w - N * 2) / 2);
    let ma = 0, mb = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const va = raw[(y0 + 2 * y) * w + (x0 + 2 * x)];
        const vb = raw[(y0 + 2 * y + 1) * w + (x0 + 2 * x + 1)];
        a[y * N + x] = va; b[y * N + x] = vb; ma += va; mb += vb;
      }
    }
    ma /= N * N; mb /= N * N;
    // Hann window + mean subtraction
    for (let y = 0; y < N; y++) {
      const wy = 0.5 * (1 - Math.cos((2 * Math.PI * y) / (N - 1)));
      for (let x = 0; x < N; x++) {
        const win = wy * 0.5 * (1 - Math.cos((2 * Math.PI * x) / (N - 1)));
        a[y * N + x] = (a[y * N + x] - ma) * win;
        b[y * N + x] = (b[y * N + x] - mb) * win;
      }
    }
    const fa = fft2d(a, N), fb = fft2d(b, N);
    const maxR = N >> 1;
    const num = new Float64Array(maxR), da = new Float64Array(maxR), db = new Float64Array(maxR);
    for (let y = 0; y < N; y++) {
      const fy = y < maxR ? y : y - N;
      for (let x = 0; x < N; x++) {
        const fx = x < maxR ? x : x - N;
        const r = Math.round(Math.hypot(fx, fy));
        if (r < 1 || r >= maxR) continue;
        const i = y * N + x;
        num[r] += fa.re[i] * fb.re[i] + fa.im[i] * fb.im[i];
        da[r] += fa.re[i] ** 2 + fa.im[i] ** 2;
        db[r] += fb.re[i] ** 2 + fb.im[i] ** 2;
      }
    }
    const curve = [];
    let cutR = maxR - 1;
    const thr = 1 / 7;
    for (let r = 1; r < maxR; r++) {
      const c = da[r] > 0 && db[r] > 0 ? num[r] / Math.sqrt(da[r] * db[r]) : 0;
      curve.push({ r, frc: +c.toFixed(3) });
      if (r >= 2 && c < thr && cutR === maxR - 1) cutR = r;
    }
    // Effective spatial resolution in original pixels (sub-image pixel = 2 original pixels)
    const resPx = +((2 * N) / Math.max(1, cutR)).toFixed(2);
    return { resolutionPx: resPx, resolutionNm: Math.round(resPx * pixelSizeNm), cutoffRing: cutR, curve };
  }

  /** DBSCAN clustering for SMLM / super-resolution localizations or dense puncta. */
  function clusterDBSCAN(points, eps = 6, minPts = 3) {
    const n = points.length;
    const labels = new Int32Array(n); // 0 = unvisited, -1 = noise, >0 = clusterId
    let cid = 0;
    const region = (i) => {
      const out = [];
      const px = points[i].x, py = points[i].y;
      for (let j = 0; j < n; j++) if (Math.hypot(points[j].x - px, points[j].y - py) <= eps) out.push(j);
      return out;
    };
    for (let i = 0; i < n; i++) {
      if (labels[i] !== 0) continue;
      const nb = region(i);
      if (nb.length < minPts) { labels[i] = -1; continue; }
      cid++;
      labels[i] = cid;
      const seed = nb.slice();
      for (let k = 0; k < seed.length; k++) {
        const q = seed[k];
        if (labels[q] === -1) labels[q] = cid;
        if (labels[q] !== 0) continue;
        labels[q] = cid;
        const nb2 = region(q);
        if (nb2.length >= minPts) for (const m of nb2) seed.push(m);
      }
    }
    const clusters = [];
    for (let c = 1; c <= cid; c++) {
      const pts = points.filter((_, i) => labels[i] === c);
      const cx = PP.stats.mean(pts.map((p) => p.x)), cy = PP.stats.mean(pts.map((p) => p.y));
      const rad = PP.stats.mean(pts.map((p) => Math.hypot(p.x - cx, p.y - cy)));
      clusters.push({ id: c, size: pts.length, cx: +cx.toFixed(1), cy: +cy.toFixed(1), radiusPx: +rad.toFixed(2) });
    }
    const clusteredPct = n ? +((100 * points.filter((_, i) => labels[i] > 0).length) / n).toFixed(1) : 0;
    return { clusterCount: cid, clusteredPct, meanClusterSize: cid ? +PP.stats.mean(clusters.map((c) => c.size)).toFixed(1) : 0, clusters, labels };
  }

  /** FRAP (Fluorescence Recovery After Photobleaching) mobile fraction & t1/2 fit. */
  function fitFRAP(times, intensities, preBleachVal) {
    if (times.length < 4) return { ok: false, reason: 'Need ≥4 post-bleach frames.' };
    const pre = preBleachVal || Math.max(...intensities);
    const norm = intensities.map((v) => v / Math.max(1e-6, pre));
    const kin = PP.advanced.fitUptakeKinetics(times, norm);
    if (!kin.ok) return kin;
    const mobileFraction = Math.max(0, Math.min(1, (kin.plateau - kin.y0) / Math.max(1e-4, 1 - kin.y0)));
    return Object.assign({}, kin, { mobileFraction: +mobileFraction.toFixed(3) });
  }

  /** Calcium / Voltage functional oscillation spike detector (peak count, frequency, ISI, amplitude). */
  function detectSpikes(times, trace) {
    if (trace.length < 4) return { spikeCount: 0, frequency: 0, meanAmplitude: 0, meanISI: null, peaks: [] };
    const base = PP.stats.quantile(trace, 0.25);
    const mad = 1.4826 * PP.stats.mad(trace) || 1;
    const thr = base + Math.max(mad * 2.5, (Math.max(...trace) - base) * 0.35);
    const peaks = [];
    for (let i = 1; i < trace.length - 1; i++) {
      if (trace[i] > thr && trace[i] >= trace[i - 1] && trace[i] > trace[i + 1]) {
        peaks.push({ t: times[i], val: +trace[i].toFixed(1), amp: +(trace[i] - base).toFixed(1) });
      }
    }
    const dur = Math.max(1e-6, times[times.length - 1] - times[0]);
    const isis = [];
    for (let i = 1; i < peaks.length; i++) isis.push(peaks[i].t - peaks[i - 1].t);
    return {
      spikeCount: peaks.length,
      frequency: +(peaks.length / dur).toFixed(3),
      meanAmplitude: peaks.length ? +PP.stats.mean(peaks.map((p) => p.amp)).toFixed(1) : 0,
      meanISI: isis.length ? +PP.stats.mean(isis).toFixed(2) : null,
      peaks
    };
  }

  PP.spatial3d = {
    segment3DVolumetric,
    trackLineages4D,
    analyzeFilaments,
    analyzeSpatialMicroenvironment,
    computeFRC,
    clusterDBSCAN,
    fitFRAP,
    detectSpikes
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
