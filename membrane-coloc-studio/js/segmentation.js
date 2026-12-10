/*
 * MembraneColoc Studio — Cy7-Guided Membrane Segmentation & Subcellular Compartment Engine
 * Zero external dependencies. Dual browser / Node.js module.
 *
 * Pipeline (Default Mode: 'cy7-watershed'):
 *   1. Auto scale-bar exclusion via validMask (never creates fake boundaries around scale bars).
 *   2. Hoechst 33342 nuclear segmentation with hole fill + EDT peak watershed splitting.
 *   3. Multi-scale 2D Hessian membrane-ridge filtering on background-flattened CellBrite (Cy7),
 *      suppressing shot noise, camera stripes, and diffuse haze while sharpening plasma membranes.
 *   4. Marker-controlled hierarchical priority-queue watershed using Cy7 ridge + CellMask dark-valley
 *      barrier (immune to bright CellMask nucleoli) + optional binucleated low-Cy7 septum merge.
 *   5. Membrane band extraction with local Cy7-ridge fusion & quantitative Cy7 agreement scoring.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.Segmentation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_PARAMS = {
    mode: 'cy7-watershed', // 'cy7-watershed' | 'cy7-direct' | 'cellmask-band'
    targetWorkSize: 576, // longest dimension of working segmentation grid
    nucleiThresholdScale: 0.62,
    minNucleusAreaPx: 1800, // in full-resolution pixels
    splitTouchingNuclei: true,
    cellMaskThresholdScale: 0.36,
    cy7Weight: 0.85, // 0..1 weight of Cy7 Hessian ridge vs CellMask dark-valley barrier
    cy7BgSigmaFullPx: 64, // background flattening sigma in full-res pixels
    cy7WeakBoost: 2.0, // 1.0..4.0 smooth non-linear amplification for weak Cy7 membranes
    cy7LocalAdapt: 0.65, // 0..1 local adaptive RMS contrast normalization (rescues dim cells/wells)
    cy7BridgeGaps: true, // Hessian tangent-aligned coherent line enhancement to bridge weak membrane gaps
    cy7Destripe: true, // gentle column-median sCMOS vertical destriping
    cy7NoiseSuppression: 1.5, // 0.8..2.4 noise-floor multiplier on ridge response
    cy7RidgeFusionThreshold: 0.22, // 0.05..0.55 normalized Cy7 ridge threshold for local membrane fusion
    cy7RidgeSnapRadiusFullPx: 12, // max capture radius (full-res px) for bounded ridge-region fusion
    cy7DirectThreshold: 0.20, // threshold for 'cy7-direct' mode
    membraneHalfWidthFullPx: 8, // half-width of membrane ring in full-res pixels (total width ~16 px ≈ 1.1 µm)
    mergeBinucleated: true,
    binucleatedRidgeMax: 0.095, // merge adjacent cells if shared interface mean Cy7 ridge < threshold
    excludeScaleBar: true,
    excludeBorderCells: false,
  };

  function downsampleBox(src, w, h, factor) {
    if (factor <= 1) return { data: new Float32Array(src), w, h };
    const nw = Math.floor(w / factor);
    const nh = Math.floor(h / factor);
    const dst = new Float32Array(nw * nh);
    const inv = 1 / (factor * factor);
    for (let y = 0; y < nh; y++) {
      const sy0 = y * factor;
      for (let x = 0; x < nw; x++) {
        const sx0 = x * factor;
        let sum = 0;
        for (let dy = 0; dy < factor; dy++) {
          const row = (sy0 + dy) * w + sx0;
          for (let dx = 0; dx < factor; dx++) sum += src[row + dx];
        }
        dst[y * nw + x] = sum * inv;
      }
    }
    return { data: dst, w: nw, h: nh };
  }

  function gaussianBlur(src, w, h, sigma) {
    if (sigma <= 0.2) return new Float32Array(src);
    const rad = Math.max(1, Math.ceil(sigma * 3));
    const kLen = rad * 2 + 1;
    const k = new Float32Array(kLen);
    let sum = 0;
    const inv2s2 = 1 / (2 * sigma * sigma);
    for (let i = -rad; i <= rad; i++) {
      const v = Math.exp(-(i * i) * inv2s2);
      k[i + rad] = v;
      sum += v;
    }
    for (let i = 0; i < kLen; i++) k[i] /= sum;

    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -rad; i <= rad; i++) {
          const xx = x + i;
          const cx = xx < 0 ? 0 : xx >= w ? w - 1 : xx;
          acc += src[row + cx] * k[i + rad];
        }
        tmp[row + x] = acc;
      }
    }

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -rad; i <= rad; i++) {
          const yy = y + i;
          const cy = yy < 0 ? 0 : yy >= h ? h - 1 : yy;
          acc += tmp[cy * w + x] * k[i + rad];
        }
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  function otsuThreshold(arr, validMask) {
    let maxV = 0;
    let count = 0;
    for (let i = 0; i < arr.length; i++) {
      if (validMask && !validMask[i]) continue;
      if (arr[i] > maxV) maxV = arr[i];
      count++;
    }
    if (maxV <= 0 || count === 0) return 0;

    const bins = 256;
    const hist = new Uint32Array(bins);
    const scale = 255 / maxV;
    for (let i = 0; i < arr.length; i++) {
      if (validMask && !validMask[i]) continue;
      const b = Math.min(255, Math.max(0, Math.round(arr[i] * scale)));
      hist[b]++;
    }

    let sum = 0;
    for (let i = 0; i < bins; i++) sum += i * hist[i];

    let sumB = 0;
    let wB = 0;
    let maxVar = -1;
    let bestT = 0;
    for (let t = 0; t < bins; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = count - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > maxVar) {
        maxVar = between;
        bestT = t;
      }
    }
    return bestT / scale;
  }

  function percentile(arr, p, validMask) {
    const sampleStep = Math.max(1, Math.floor(arr.length / 40000));
    const vals = [];
    for (let i = 0; i < arr.length; i += sampleStep) {
      if (validMask && !validMask[i]) continue;
      vals.push(arr[i]);
    }
    if (!vals.length) return 0;
    vals.sort((a, b) => a - b);
    const idx = Math.min(vals.length - 1, Math.max(0, Math.floor((p / 100) * (vals.length - 1))));
    return vals[idx];
  }

  /**
   * Fill enclosed holes inside a binary mask via border flood-fill.
   */
  function fillHoles(mask, w, h) {
    const N = w * h;
    const visited = new Uint8Array(N);
    const queue = new Int32Array(N);
    let head = 0;
    let tail = 0;

    for (let x = 0; x < w; x++) {
      if (!mask[x]) { visited[x] = 1; queue[tail++] = x; }
      const b = (h - 1) * w + x;
      if (!mask[b]) { visited[b] = 1; queue[tail++] = b; }
    }
    for (let y = 1; y < h - 1; y++) {
      const l = y * w;
      const r = y * w + w - 1;
      if (!mask[l]) { visited[l] = 1; queue[tail++] = l; }
      if (!mask[r]) { visited[r] = 1; queue[tail++] = r; }
    }

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % w;
      const y = (cur - x) / w;
      if (x > 0 && !mask[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
      if (x < w - 1 && !mask[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
      if (y > 0 && !mask[cur - w] && !visited[cur - w]) { visited[cur - w] = 1; queue[tail++] = cur - w; }
      if (y < h - 1 && !mask[cur + w] && !visited[cur + w]) { visited[cur + w] = 1; queue[tail++] = cur + w; }
    }

    const out = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      out[i] = mask[i] || !visited[i] ? 1 : 0;
    }
    return out;
  }

  /**
   * Exact 2D Euclidean Distance Transform (Felzenszwalb & Huttenlocher O(N)).
   * Computes Euclidean distance from foreground (mask[i] === 1) pixels to nearest background (0).
   */
  function euclideanDistanceTransform(mask, w, h) {
    const INF = 1e12;
    const N = w * h;
    const f = new Float32Array(Math.max(w, h));
    const d = new Float32Array(Math.max(w, h));
    const v = new Int32Array(Math.max(w, h));
    const z = new Float32Array(Math.max(w, h) + 1);
    const tmp = new Float32Array(N);

    function edt1d(n) {
      let k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (let q = 1; q < n; q++) {
        let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) {
          k--;
          s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        const dx = q - v[k];
        d[q] = dx * dx + f[v[k]];
      }
    }

    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = mask[y * w + x] ? INF : 0;
      edt1d(h);
      for (let y = 0; y < h; y++) tmp[y * w + x] = d[y];
    }

    const out = new Float32Array(N);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) f[x] = tmp[row + x];
      edt1d(w);
      for (let x = 0; x < w; x++) out[row + x] = Math.sqrt(d[x]);
    }
    return out;
  }

  /**
   * Segment Hoechst 33342 nuclei with hole filling and optional EDT peak watershed splitting.
   */
  function segmentNuclei(hoechst, w, h, validMask, params, workFactor) {
    const N = w * h;
    const minAreaWork = Math.max(12, Math.round(params.minNucleusAreaPx / (workFactor * workFactor)));
    const sigma = Math.max(1.2, 2.0 * (4 / workFactor));
    const smRaw = gaussianBlur(hoechst, w, h, Math.min(3.5, sigma));
    const darkPedestal = percentile(smRaw, 5, validMask);
    const sm = new Float32Array(N);
    for (let i = 0; i < N; i++) sm[i] = Math.max(0, smRaw[i] - darkPedestal);
    const bgFloor = percentile(sm, 35, validMask);
    const otsu = otsuThreshold(sm, validMask);
    const thresh = Math.max(bgFloor + Math.max(3.0, otsu * 0.08), otsu * params.nucleiThresholdScale);

    const rawMask = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      rawMask[i] = (!validMask || validMask[i]) && sm[i] >= thresh ? 1 : 0;
    }

    const mask = fillHoles(rawMask, w, h);

    // Connected components first
    const compLabels = new Int32Array(N);
    const q = new Int32Array(N);
    let compCount = 0;
    const compAreas = [0];

    for (let i = 0; i < N; i++) {
      if (!mask[i] || compLabels[i]) continue;
      let head = 0;
      let tail = 0;
      q[tail++] = i;
      const id = ++compCount;
      compLabels[i] = id;
      while (head < tail) {
        const cur = q[head++];
        const x = cur % w;
        const y = (cur - x) / w;
        if (x > 0 && mask[cur - 1] && !compLabels[cur - 1]) { compLabels[cur - 1] = id; q[tail++] = cur - 1; }
        if (x < w - 1 && mask[cur + 1] && !compLabels[cur + 1]) { compLabels[cur + 1] = id; q[tail++] = cur + 1; }
        if (y > 0 && mask[cur - w] && !compLabels[cur - w]) { compLabels[cur - w] = id; q[tail++] = cur - w; }
        if (y < h - 1 && mask[cur + w] && !compLabels[cur + w]) { compLabels[cur + w] = id; q[tail++] = cur + w; }
      }
      if (tail < minAreaWork) {
        for (let k = 0; k < tail; k++) {
          compLabels[q[k]] = 0;
          mask[q[k]] = 0;
        }
        compCount--;
      } else {
        compAreas.push(tail);
      }
    }

    if (!params.splitTouchingNuclei || compCount === 0) {
      return { labels: compLabels, count: compCount, mask, threshold: thresh };
    }

    // EDT peak watershed splitting for touching nuclei
    const dist = euclideanDistanceTransform(mask, w, h);
    const distSm = gaussianBlur(dist, w, h, 1.5);
    const minPeakDist = Math.max(4, Math.round(Math.sqrt(minAreaWork / Math.PI) * 0.65));
    const peaks = [];

    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const i = y * w + x;
        if (!mask[i] || distSm[i] < minPeakDist * 0.65) continue;
        const val = distSm[i];
        let isMax = true;
        for (let dy = -2; dy <= 2 && isMax; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (distSm[(y + dy) * w + (x + dx)] > val) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) peaks.push({ idx: i, x, y, val, comp: compLabels[i] });
      }
    }

    // Non-maximum suppression on peaks (within minPeakDist)
    peaks.sort((a, b) => b.val - a.val);
    const keptPeaks = [];
    const minDistSq = minPeakDist * minPeakDist * 2.2;
    for (const p of peaks) {
      let tooClose = false;
      for (const kp of keptPeaks) {
        if (kp.comp !== p.comp) continue;
        const dx = p.x - kp.x;
        const dy = p.y - kp.y;
        if (dx * dx + dy * dy < minDistSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) keptPeaks.push(p);
    }

    // Ensure every valid component has at least one seed
    const compHasSeed = new Uint8Array(compCount + 1);
    for (const p of keptPeaks) compHasSeed[p.comp] = 1;
    const compBest = new Int32Array(compCount + 1).fill(-1);
    const compBestVal = new Float32Array(compCount + 1).fill(-1);
    for (let i = 0; i < N; i++) {
      const c = compLabels[i];
      if (c > 0 && !compHasSeed[c] && distSm[i] > compBestVal[c]) {
        compBestVal[c] = distSm[i];
        compBest[c] = i;
      }
    }
    for (let c = 1; c <= compCount; c++) {
      if (!compHasSeed[c] && compBest[c] >= 0) {
        const idx = compBest[c];
        keptPeaks.push({ idx, x: idx % w, y: Math.floor(idx / w), val: compBestVal[c], comp: c });
      }
    }

    // Watershed inside mask descending on distSm
    const B = 512;
    const buckets = Array.from({ length: B }, () => []);
    let maxD = 1;
    for (let i = 0; i < N; i++) if (distSm[i] > maxD) maxD = distSm[i];

    const labels = new Int32Array(N);
    const inQ = new Uint8Array(N);
    let seedId = 0;
    for (const p of keptPeaks) {
      seedId++;
      labels[p.idx] = seedId;
      inQ[p.idx] = 1;
      const b = Math.min(B - 1, Math.max(0, Math.floor((1 - distSm[p.idx] / maxD) * (B - 1))));
      buckets[b].push(p.idx);
    }

    let curB = 0;
    while (curB < B) {
      const list = buckets[curB];
      if (!list.length) { curB++; continue; }
      const idx = list.pop();
      const lbl = labels[idx];
      const x = idx % w;
      const y = (idx - x) / w;
      const nbrs = [];
      if (x > 0) nbrs.push(idx - 1);
      if (x < w - 1) nbrs.push(idx + 1);
      if (y > 0) nbrs.push(idx - w);
      if (y < h - 1) nbrs.push(idx + w);
      for (let k = 0; k < nbrs.length; k++) {
        const ni = nbrs[k];
        if (!mask[ni] || inQ[ni]) continue;
        labels[ni] = lbl;
        inQ[ni] = 1;
        const b = Math.min(B - 1, Math.max(curB, Math.floor((1 - distSm[ni] / maxD) * (B - 1))));
        buckets[b].push(ni);
      }
    }

    // Filter out tiny split fragments and compact IDs 1..K
    const areas = new Int32Array(seedId + 1);
    for (let i = 0; i < N; i++) if (labels[i] > 0) areas[labels[i]]++;
    const remap = new Int32Array(seedId + 1);
    let finalCount = 0;
    for (let id = 1; id <= seedId; id++) {
      if (areas[id] >= minAreaWork) remap[id] = ++finalCount;
    }
    for (let i = 0; i < N; i++) {
      labels[i] = labels[i] > 0 ? remap[labels[i]] : 0;
    }

    return { labels, count: finalCount, mask, threshold: thresh };
  }

  /**
   * Gentle column-median destriping to suppress sCMOS vertical readout banding before ridge filtering.
   */
  function destripeColumns(src, w, h, validMask) {
    const colMed = new Float32Array(w);
    const colVals = [];
    const stepY = Math.max(1, Math.floor(h / 160));
    for (let x = 0; x < w; x++) {
      colVals.length = 0;
      for (let y = 0; y < h; y += stepY) {
        const i = y * w + x;
        if (!validMask || validMask[i]) colVals.push(src[i]);
      }
      colVals.sort((a, b) => a - b);
      colMed[x] = colVals.length ? colVals[Math.floor(colVals.length * 0.5)] : 0;
    }
    const sortedCols = Float32Array.from(colMed).sort();
    const globalMed = sortedCols[Math.floor(w * 0.5)];
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        out[row + x] = Math.max(0, src[row + x] - 0.72 * (colMed[x] - globalMed));
      }
    }
    return out;
  }

  /**
   * Weak-Signal-Aware Multi-Scale 2D Hessian Membrane Ridge Filter on background-flattened Cy7.
   * Combines:
   *   1. Gentle sCMOS column destriping + large-sigma background flattening.
   *   2. Robust MAD shot-noise estimation for soft SNR gating on smoothed signal.
   *   3. Multi-scale Hessian principal curvature (-l1) + tangent eigenvector extraction (v2).
   *   4. Tangent-aligned coherent line enhancement to bridge 4-12 px dropouts in weak Cy7 membranes.
   *   5. Adaptive ridge noise-floor subtraction + local RMS contrast normalization + weak-signal boost.
   */
  function computeCy7MembraneRidge(cy7, w, h, validMask, bgSigmaWork, scales, options) {
    const opts = Object.assign(
      {
        weakBoost: 2.0,
        localAdapt: 0.65,
        bridgeGaps: true,
        destripe: true,
        noiseSuppression: 1.5,
      },
      options || {}
    );

    const N = w * h;
    // Replace invalid (scale bar) pixels with local median before blurring so scale bar doesn't bleed
    const cleanCy7 = new Float32Array(cy7);
    if (validMask) {
      const med = percentile(cy7, 50, validMask);
      for (let i = 0; i < N; i++) if (!validMask[i]) cleanCy7[i] = med;
    }

    const prepared = opts.destripe ? destripeColumns(cleanCy7, w, h, validMask) : cleanCy7;
    const bg = gaussianBlur(prepared, w, h, Math.max(6, bgSigmaWork));
    const flat = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      flat[i] = validMask && !validMask[i] ? 0 : Math.max(0, prepared[i] - bg[i]);
    }

    // Robust MAD shot-noise estimate from high-pass residual
    const sm1 = gaussianBlur(prepared, w, h, 1.0);
    const absRes = [];
    const step = Math.max(1, Math.floor(N / 20000));
    for (let i = 0; i < N; i += step) {
      if (validMask && !validMask[i]) continue;
      absRes.push(Math.abs(prepared[i] - sm1[i]));
    }
    absRes.sort((a, b) => a - b);
    const noiseSigma = Math.max(0.15, (absRes.length ? absRes[Math.floor(absRes.length * 0.5)] : 1) * 1.4826);

    const ridge = new Float32Array(N);
    const tanX = new Float32Array(N);
    const tanY = new Float32Array(N);

    for (const sigma of scales) {
      const sm = gaussianBlur(flat, w, h, sigma);
      const s2 = sigma * sigma;
      // Soft SNR floor scaled by Gaussian noise reduction so weak continuous membranes pass cleanly
      const snrFloor = Math.max(0.2, (noiseSigma * 0.62) / Math.sqrt(sigma));
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (validMask && !validMask[i]) continue;
          const dxx = (sm[i - 1] - 2 * sm[i] + sm[i + 1]) * s2;
          const dyy = (sm[i - w] - 2 * sm[i] + sm[i + w]) * s2;
          const dxy = 0.25 * (sm[i + w + 1] - sm[i + w - 1] - sm[i - w + 1] + sm[i - w - 1]) * s2;
          const tr = dxx + dyy;
          const diff = dxx - dyy;
          const disc = Math.sqrt(diff * diff + 4 * dxy * dxy);
          const l1 = 0.5 * (tr - disc); // most negative eigenvalue (perpendicular to bright ridge)
          const l2 = 0.5 * (tr + disc); // along ridge
          if (l1 < 0) {
            const blobPenalty = Math.exp(-0.24 * Math.pow(Math.max(0, -l2) / (-l1 + 1e-6), 2));
            const snrRatio = sm[i] >= snrFloor ? 1 : (sm[i] / snrFloor) * (sm[i] / snrFloor);
            const resp = -l1 * blobPenalty * snrRatio;
            if (resp > ridge[i]) {
              ridge[i] = resp;
              // Tangent eigenvector (corresponding to l2, parallel to the membrane)
              let vx = dxy;
              let vy = l2 - dxx;
              let mag = Math.hypot(vx, vy);
              if (mag < 1e-6) {
                vx = l2 - dyy;
                vy = dxy;
                mag = Math.hypot(vx, vy);
              }
              if (mag > 1e-6) {
                tanX[i] = vx / mag;
                tanY[i] = vy / mag;
              }
            }
          }
        }
      }
    }

    // Tangent-aligned coherent line enhancement: bridges weak gaps along curved membranes without perpendicular thickening
    let enhanced = ridge;
    if (opts.bridgeGaps) {
      enhanced = new Float32Array(N);
      const halfLen = 3;
      const weights = [0.6, 0.85, 1.0, 1.15, 1.0, 0.85, 0.6];
      const wSum = 6.05;
      for (let y = 3; y < h - 3; y++) {
        const row = y * w;
        for (let x = 3; x < w - 3; x++) {
          const i = row + x;
          const vx = tanX[i];
          const vy = tanY[i];
          if (vx === 0 && vy === 0) {
            enhanced[i] = ridge[i];
            continue;
          }
          let acc = 0;
          for (let k = -halfLen; k <= halfLen; k++) {
            const sx = Math.min(w - 1, Math.max(0, Math.round(x + vx * k)));
            const sy = Math.min(h - 1, Math.max(0, Math.round(y + vy * k)));
            acc += ridge[sy * w + sx] * weights[k + halfLen];
          }
          enhanced[i] = Math.max(ridge[i] * 0.65, (acc / wSum) * 1.15);
        }
      }
    }

    // Subtract background ridge noise floor so local contrast boost doesn't amplify empty background
    const r99 = Math.max(1e-3, percentile(enhanced, 99.0, validMask));
    const r50 = percentile(enhanced, 50.0, validMask);
    const r75 = percentile(enhanced, 75.0, validMask);
    const noiseFloor = r50 + Math.max(r75 - r50, r99 * 0.025) * Math.max(0.5, opts.noiseSuppression);

    const cleaned = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      cleaned[i] = validMask && !validMask[i] ? 0 : Math.max(0, enhanced[i] - noiseFloor);
    }

    const c99 = Math.max(1e-3, percentile(cleaned, 99.1, validMask));
    const localAdapt = Math.min(1, Math.max(0, opts.localAdapt));
    const gain = Math.min(5, Math.max(1, opts.weakBoost));

    let localScale = null;
    if (localAdapt > 0.01) {
      const r2 = new Float32Array(N);
      for (let i = 0; i < N; i++) r2[i] = cleaned[i] * cleaned[i];
      const localMeanSq = gaussianBlur(r2, w, h, Math.max(12, bgSigmaWork * 1.4));
      const lFloor = c99 * 0.16;
      localScale = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        localScale[i] = Math.sqrt(Math.max(0, localMeanSq[i])) * 2.5 + lFloor;
      }
    }

    const ridgeNorm = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (validMask && !validMask[i]) continue;
      const gNorm = cleaned[i] / c99;
      const lNorm = localScale ? cleaned[i] / localScale[i] : gNorm;
      const blended = (1 - localAdapt) * gNorm + localAdapt * lNorm;
      const boosted = gain > 1.01 ? 1 - Math.exp(-gain * blended) : Math.min(1, blended);
      ridgeNorm[i] = Math.min(1, Math.max(0, boosted));
    }

    return { ridge: cleaned, ridgeNorm, flat, bg };
  }

  /**
   * Build validMask excluding optional corner scale-bar bounding box.
   */
  function buildValidMask(w, h, scaleBarBox, workFactor, excludeScaleBar) {
    const mask = new Uint8Array(w * h);
    mask.fill(1);
    if (!excludeScaleBar || !scaleBarBox) return mask;
    const x0 = Math.max(0, Math.floor(scaleBarBox.x0 / workFactor));
    const y0 = Math.max(0, Math.floor(scaleBarBox.y0 / workFactor));
    const x1 = Math.min(w - 1, Math.ceil(scaleBarBox.x1 / workFactor));
    const y1 = Math.min(h - 1, Math.ceil(scaleBarBox.y1 / workFactor));
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) mask[row + x] = 0;
    }
    return mask;
  }

  /**
   * Main segmentation entry point.
   * Accepts full-res channel Float32Arrays: { hoechst, poi, cellmask, cy7 }, dimensions { width, height },
   * optional scaleBarBox, and user params.
   */
  function segmentMembranes(channels, width, height, options) {
    const params = Object.assign({}, DEFAULT_PARAMS, options || {});
    const maxDim = Math.max(width, height);
    const workFactor = Math.max(1, Math.round(maxDim / Math.max(256, params.targetWorkSize)));

    const dsHoe = channels.hoechst ? downsampleBox(channels.hoechst, width, height, workFactor) : null;
    const dsCm = channels.cellmask ? downsampleBox(channels.cellmask, width, height, workFactor) : null;
    const dsCy7 = channels.cy7 ? downsampleBox(channels.cy7, width, height, workFactor) : null;

    const ref = dsCy7 || dsCm || dsHoe;
    if (!ref) throw new Error('At least one microscopy channel is required for segmentation.');
    const w = ref.w;
    const h = ref.h;
    const N = w * h;

    const validMask = buildValidMask(w, h, params.scaleBarBox || null, workFactor, params.excludeScaleBar);

    // 1. Segment Hoechst nuclei (or create synthetic seeds from CellMask dark-ring centers if Hoechst absent)
    let nucRes;
    if (dsHoe) {
      nucRes = segmentNuclei(dsHoe.data, w, h, validMask, params, workFactor);
    } else {
      nucRes = { labels: new Int32Array(N), count: 0, mask: new Uint8Array(N), threshold: 0 };
    }
    const nucLabels = nucRes.labels;

    // 2. Compute Weak-Signal-Aware Cy7 Hessian Membrane Ridge
    const bgSigmaWork = Math.max(6, params.cy7BgSigmaFullPx / workFactor);
    const ridgeScales = workFactor >= 4 ? [1.2, 2.0, 3.2] : workFactor >= 2 ? [1.6, 2.8, 4.2] : [2.0, 3.5, 5.0];
    const cy7Res = dsCy7
      ? computeCy7MembraneRidge(dsCy7.data, w, h, validMask, bgSigmaWork, ridgeScales, {
          weakBoost: params.cy7WeakBoost,
          localAdapt: params.cy7LocalAdapt,
          bridgeGaps: params.cy7BridgeGaps,
          destripe: params.cy7Destripe,
          noiseSuppression: params.cy7NoiseSuppression,
        })
      : { ridge: new Float32Array(N), ridgeNorm: new Float32Array(N), flat: new Float32Array(N), bg: new Float32Array(N) };
    const { ridgeNorm, flat: cy7Flat } = cy7Res;

    // 3. CellMask foreground + dark-valley & outer-slope barrier (pedestal-subtracted for 16-bit sCMOS & immune to bright nucleoli)
    const cmSm = new Float32Array(N);
    if (dsCm) {
      const cmRawSm = gaussianBlur(dsCm.data, w, h, Math.max(1.2, 2.0));
      const cmPedestal = percentile(cmRawSm, 3, validMask);
      for (let i = 0; i < N; i++) cmSm[i] = Math.max(0, cmRawSm[i] - cmPedestal);
    }
    const cmOtsu = dsCm ? otsuThreshold(cmSm, validMask) : 0;
    const cmT = dsCm ? Math.max(6, cmOtsu * params.cellMaskThresholdScale) : 0;
    const cmP65 = dsCm ? percentile(cmSm, 65, validMask) : 0;

    const cellFg = new Uint8Array(N);
    const fgRidgeGate = Math.max(0.10, params.cy7RidgeFusionThreshold * 0.72);
    for (let i = 0; i < N; i++) {
      if (!validMask[i]) {
        // Keep scale bar out of background seeding so it doesn't carve a hole in an overlapping cell
        cellFg[i] = 1;
        continue;
      }
      if (dsCm) {
        cellFg[i] = cmSm[i] >= cmT || nucLabels[i] > 0 || (dsCy7 && ridgeNorm[i] >= fgRidgeGate) ? 1 : 0;
      } else {
        // Without CellMask, fill cells enclosed by Cy7 + nuclei
        cellFg[i] = nucLabels[i] > 0 || ridgeNorm[i] >= fgRidgeGate ? 1 : 0;
      }
    }

    const cmCap = Math.max(1, cmT * 2.2);
    const cmValley = new Float32Array(N);
    const cmOuterEdge = new Float32Array(N);
    let maxOuterGrad = 1e-3;
    if (dsCm) {
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          // Only compute CellMask gradient on outer cell slopes (<= cmP65), strictly ignoring bright nucleoli!
          if (cmSm[i] <= cmP65) {
            const g = Math.hypot(cmSm[i + 1] - cmSm[i - 1], cmSm[i + w] - cmSm[i - w]);
            cmOuterEdge[i] = g;
            if (g > maxOuterGrad) maxOuterGrad = g;
          }
        }
      }
    }
    const edgeNormScale = Math.max(1e-3, maxOuterGrad * 0.35);
    for (let i = 0; i < N; i++) {
      cmValley[i] = dsCm ? 1 - Math.min(1, cmSm[i] / cmCap) : 0.2;
      cmOuterEdge[i] = dsCm ? Math.min(1, cmOuterEdge[i] / edgeNormScale) : 0;
    }

    // 4. Hierarchical Priority-Queue Marker-Controlled Watershed
    const cellLabels = new Int32Array(N);
    const useCy7Weight = params.mode === 'cellmask-band' ? 0 : dsCy7 ? params.cy7Weight : 0;
    const barrier = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const cmHelper = 0.65 * cmValley[i] + 0.35 * cmOuterEdge[i];
      barrier[i] = useCy7Weight * ridgeNorm[i] + (1 - useCy7Weight) * cmHelper;
    }

    if (nucRes.count > 0) {
      const B = 1024;
      const buckets = Array.from({ length: B }, () => []);
      const inQueue = new Uint8Array(N);

      for (let i = 0; i < N; i++) {
        if (nucLabels[i] > 0) {
          cellLabels[i] = nucLabels[i];
          inQueue[i] = 1;
          buckets[0].push(i);
        }
      }

      // Seed definite extracellular background
      const bgLabel = -1;
      for (let i = 0; i < N; i++) {
        if (!validMask[i]) continue;
        if (dsCm) {
          if (!cellFg[i] && cmSm[i] < cmT * 0.5 && ridgeNorm[i] < 0.12) {
            cellLabels[i] = bgLabel;
            inQueue[i] = 1;
            buckets[0].push(i);
          }
        }
      }

      let curB = 0;
      while (curB < B) {
        const list = buckets[curB];
        if (!list.length) { curB++; continue; }
        const idx = list.pop();
        const lbl = cellLabels[idx];
        const x = idx % w;
        const y = (idx - x) / w;
        const nbrs = [];
        if (x > 0) nbrs.push(idx - 1);
        if (x < w - 1) nbrs.push(idx + 1);
        if (y > 0) nbrs.push(idx - w);
        if (y < h - 1) nbrs.push(idx + w);
        for (let k = 0; k < nbrs.length; k++) {
          const ni = nbrs[k];
          if (inQueue[ni]) continue;
          if (lbl === bgLabel && cellFg[ni] && (!dsCm || cmSm[ni] > cmT * 0.9)) continue;
          if (lbl > 0 && dsCm && !cellFg[ni]) continue;
          cellLabels[ni] = lbl;
          inQueue[ni] = 1;
          const b = Math.min(B - 1, Math.max(curB, Math.floor(barrier[ni] * (B - 1))));
          buckets[b].push(ni);
        }
      }
      for (let i = 0; i < N; i++) if (cellLabels[i] < 0) cellLabels[i] = 0;
    } else if (dsCm) {
      // Fallback without Hoechst: connected components on CellMask foreground split by Cy7 ridges
      const fgNoRidge = new Uint8Array(N);
      const splitGate = Math.max(0.18, params.cy7RidgeFusionThreshold * 1.1);
      for (let i = 0; i < N; i++) fgNoRidge[i] = cellFg[i] && validMask[i] && ridgeNorm[i] < splitGate ? 1 : 0;
      let cid = 0;
      const q = new Int32Array(N);
      for (let i = 0; i < N; i++) {
        if (!fgNoRidge[i] || cellLabels[i]) continue;
        let head = 0;
        let tail = 0;
        q[tail++] = i;
        const id = ++cid;
        cellLabels[i] = id;
        while (head < tail) {
          const cur = q[head++];
          const x = cur % w;
          const y = (cur - x) / w;
          if (x > 0 && fgNoRidge[cur - 1] && !cellLabels[cur - 1]) { cellLabels[cur - 1] = id; q[tail++] = cur - 1; }
          if (x < w - 1 && fgNoRidge[cur + 1] && !cellLabels[cur + 1]) { cellLabels[cur + 1] = id; q[tail++] = cur + 1; }
          if (y > 0 && fgNoRidge[cur - w] && !cellLabels[cur - w]) { cellLabels[cur - w] = id; q[tail++] = cur - w; }
          if (y < h - 1 && fgNoRidge[cur + w] && !cellLabels[cur + w]) { cellLabels[cur + w] = id; q[tail++] = cur + w; }
        }
        if (tail < 40) {
          for (let k = 0; k < tail; k++) cellLabels[q[k]] = 0;
          cid--;
        }
      }
    }

    // 5. Optional Binucleated / Low-Cy7 Septum Merge (guarded against merging dimly stained touching cells!)
    let mergedInterfaces = 0;
    if (params.mergeBinucleated && dsCy7 && params.mode === 'cy7-watershed' && nucRes.count > 1) {
      // Precompute mean CellMask per basin so we never merge across a CellMask dark valley
      const maxLbl = nucRes.count + 1;
      const basinCmSum = new Float64Array(maxLbl);
      const basinCnt = new Int32Array(maxLbl);
      for (let i = 0; i < N; i++) {
        const c = cellLabels[i];
        if (c > 0 && c < maxLbl) {
          basinCmSum[c] += cmSm[i];
          basinCnt[c]++;
        }
      }

      const pairStats = new Map();
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!validMask[i]) continue;
          const a = cellLabels[i];
          if (a <= 0) continue;
          const nb1 = cellLabels[i + 1];
          const nb2 = cellLabels[i + w];
          for (const b of [nb1, nb2]) {
            if (b > 0 && b !== a) {
              const lo = a < b ? a : b;
              const hi = a < b ? b : a;
              const key = lo * 65536 + hi;
              let st = pairStats.get(key);
              if (!st) {
                st = { a: lo, b: hi, len: 0, ridgeSum: 0, cmSum: 0, highRidge: 0 };
                pairStats.set(key, st);
              }
              st.len++;
              st.ridgeSum += ridgeNorm[i];
              st.cmSum += cmSm[i];
              if (ridgeNorm[i] >= 0.16) st.highRidge++;
            }
          }
        }
      }

      const parent = new Int32Array(maxLbl);
      for (let i = 0; i < maxLbl; i++) parent[i] = i;
      const find = (x) => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]];
          x = parent[x];
        }
        return x;
      };

      for (const st of pairStats.values()) {
        if (st.len < 4) continue;
        const meanRidge = st.ridgeSum / st.len;
        const fracHigh = st.highRidge / st.len;
        const meanCm = st.cmSum / st.len;
        const meanA = basinCnt[st.a] ? basinCmSum[st.a] / basinCnt[st.a] : 0;
        const meanB = basinCnt[st.b] ? basinCmSum[st.b] / basinCnt[st.b] : 0;
        const minNeighborCm = Math.min(meanA, meanB);
        // Require BOTH absence of Cy7 ridge AND continuous CellMask without dark-valley dip!
        const noValleyDip = !dsCm || (meanCm > cmT * 1.45 && meanCm >= minNeighborCm * 0.84);
        if (meanRidge < params.binucleatedRidgeMax && fracHigh < 0.16 && noValleyDip) {
          const ra = find(st.a);
          const rb = find(st.b);
          if (ra !== rb) {
            parent[rb] = ra;
            mergedInterfaces++;
          }
        }
      }

      if (mergedInterfaces > 0) {
        for (let i = 0; i < N; i++) {
          if (cellLabels[i] > 0) cellLabels[i] = find(cellLabels[i]);
        }
      }
    }

    // Compact cell IDs cleanly to 1..cellCount (and optionally drop border-touching cells)
    const seenIds = new Set();
    const borderIds = new Set();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const c = cellLabels[i];
        if (c > 0 && validMask[i]) {
          seenIds.add(c);
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) borderIds.add(c);
        }
      }
    }
    const idMap = new Map();
    let cellCount = 0;
    for (const oldId of Array.from(seenIds).sort((a, b) => a - b)) {
      if (params.excludeBorderCells && borderIds.has(oldId)) continue;
      idMap.set(oldId, ++cellCount);
    }
    for (let i = 0; i < N; i++) {
      const c = cellLabels[i];
      cellLabels[i] = c > 0 && idMap.has(c) && validMask[i] ? idMap.get(c) : 0;
    }

    // 6. Membrane Extraction (3 modes)
    const boundaryMask = new Uint8Array(N);
    const membraneMask = new Uint8Array(N);
    const membraneOwner = new Int32Array(N);
    const memRad = Math.max(1, Math.round(params.membraneHalfWidthFullPx / workFactor));

    // Extract cell boundary centerline (ignoring invalid scale-bar edges)
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!validMask[i]) continue;
        const c = cellLabels[i];
        if (c <= 0) continue;
        const nL = validMask[i - 1] ? cellLabels[i - 1] : c;
        const nR = validMask[i + 1] ? cellLabels[i + 1] : c;
        const nU = validMask[i - w] ? cellLabels[i - w] : c;
        const nD = validMask[i + w] ? cellLabels[i + w] : c;
        if (nL !== c || nR !== c || nU !== c || nD !== c) {
          boundaryMask[i] = 1;
        }
      }
    }

    if (params.mode === 'cy7-direct' && dsCy7) {
      // Direct Cy7 Ridge Membrane Mask
      for (let i = 0; i < N; i++) {
        if (!validMask[i]) continue;
        if (ridgeNorm[i] >= params.cy7DirectThreshold) {
          membraneMask[i] = 1;
          membraneOwner[i] = cellLabels[i];
        }
      }
      // Assign unowned membrane pixels to nearest cell within small radius
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (!membraneMask[i] || membraneOwner[i] > 0) continue;
          let found = 0;
          for (let r = 1; r <= 5 && !found; r++) {
            for (let dy = -r; dy <= r && !found; dy++) {
              const yy = y + dy;
              if (yy < 0 || yy >= h) continue;
              for (let dx = -r; dx <= r; dx++) {
                const xx = x + dx;
                if (xx < 0 || xx >= w) continue;
                const c = cellLabels[yy * w + xx];
                if (c > 0) { found = c; break; }
              }
            }
          }
          membraneOwner[i] = found;
        }
      }
    } else {
      // Dilate boundary centerline by memRad
      const radSq = memRad * memRad + 1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const centerIdx = y * w + x;
          if (!boundaryMask[centerIdx]) continue;
          const owner = cellLabels[centerIdx];
          for (let dy = -memRad; dy <= memRad; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= h) continue;
            for (let dx = -memRad; dx <= memRad; dx++) {
              if (dx * dx + dy * dy > radSq) continue;
              const xx = x + dx;
              if (xx < 0 || xx >= w) continue;
              const ni = yy * w + xx;
              if (!validMask[ni]) continue;
              membraneMask[ni] = 1;
              if (!membraneOwner[ni]) membraneOwner[ni] = cellLabels[ni] > 0 ? cellLabels[ni] : owner;
            }
          }
        }
      }

      // In 'cy7-watershed' mode, grow connected Cy7 ridge pixels directly attached to the membrane band
      // via bounded BFS up to snapRad (captures weak/offset Cy7 membrane arcs while rejecting isolated interior specks!)
      if (params.mode === 'cy7-watershed' && dsCy7) {
        const snapRad = Math.max(2, Math.min(8, Math.round((params.cy7RidgeSnapRadiusFullPx || 12) / workFactor)));
        const fuseT = params.cy7RidgeFusionThreshold;
        const bfsQ = new Int32Array(N);
        const bfsDist = new Uint8Array(N);
        bfsDist.fill(255);
        let head = 0;
        let tail = 0;

        for (let i = 0; i < N; i++) {
          if (membraneMask[i]) {
            bfsDist[i] = 0;
            bfsQ[tail++] = i;
          }
        }

        while (head < tail) {
          const cur = bfsQ[head++];
          const d = bfsDist[cur];
          if (d >= snapRad) continue;
          const owner = membraneOwner[cur];
          const x = cur % w;
          const y = (cur - x) / w;
          const nbrs = [];
          if (x > 0) nbrs.push(cur - 1);
          if (x < w - 1) nbrs.push(cur + 1);
          if (y > 0) nbrs.push(cur - w);
          if (y < h - 1) nbrs.push(cur + w);
          for (let k = 0; k < nbrs.length; k++) {
            const ni = nbrs[k];
            if (!validMask[ni] || bfsDist[ni] <= d + 1) continue;
            if (ridgeNorm[ni] >= fuseT) {
              bfsDist[ni] = d + 1;
              membraneMask[ni] = 1;
              if (!membraneOwner[ni]) membraneOwner[ni] = cellLabels[ni] > 0 ? cellLabels[ni] : owner;
              bfsQ[tail++] = ni;
            }
          }
        }
      }
    }

    // 7. Build Strictly Mutually Exclusive Subcellular Compartment Map
    // 0 = Background, 1 = Nucleus, 2 = Cytoplasm, 3 = Membrane
    const compartmentMap = new Uint8Array(N);
    const finalCellOwner = new Int32Array(N);

    for (let i = 0; i < N; i++) {
      if (!validMask[i]) continue;
      if (membraneMask[i]) {
        compartmentMap[i] = 3;
        finalCellOwner[i] = cellLabels[i] > 0 ? cellLabels[i] : membraneOwner[i];
      } else if (cellLabels[i] > 0) {
        finalCellOwner[i] = cellLabels[i];
        compartmentMap[i] = nucLabels[i] > 0 ? 1 : 2;
      }
    }

    // 8. Quantitative Cy7 Membrane Agreement Validation
    const cy7Agreement = computeCy7Agreement(
      dsCy7 ? dsCy7.data : null,
      cy7Flat,
      ridgeNorm,
      boundaryMask,
      membraneMask,
      compartmentMap,
      validMask,
      w,
      h,
      workFactor
    );

    // 9. Extract per-cell bounding boxes, centroids, nuclear count, and Cy7 per-cell support
    const cells = [];
    const cellStats = Array.from({ length: cellCount + 1 }, (_, id) => ({
      id,
      minX: w,
      minY: h,
      maxX: -1,
      maxY: -1,
      sumX: 0,
      sumY: 0,
      totalPx: 0,
      memPx: 0,
      cytoPx: 0,
      nucPx: 0,
      cy7MemSum: 0,
      cy7CytoSum: 0,
      cy7FlatMemSum: 0,
      cy7FlatCytoSum: 0,
      ridgeMemHigh: 0,
      nucleiIds: new Set(),
      touchesBorder: false,
    }));

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const cid = finalCellOwner[i];
        if (cid <= 0 || cid > cellCount) continue;
        const st = cellStats[cid];
        st.totalPx++;
        st.sumX += x;
        st.sumY += y;
        if (x < st.minX) st.minX = x;
        if (x > st.maxX) st.maxX = x;
        if (y < st.minY) st.minY = y;
        if (y > st.maxY) st.maxY = y;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) st.touchesBorder = true;

        const comp = compartmentMap[i];
        const cy7Val = dsCy7 ? dsCy7.data[i] : 0;
        if (comp === 3) {
          st.memPx++;
          st.cy7MemSum += cy7Val;
          st.cy7FlatMemSum += cy7Flat[i];
          if (ridgeNorm[i] >= 0.2) st.ridgeMemHigh++;
        } else if (comp === 2) {
          st.cytoPx++;
          st.cy7CytoSum += cy7Val;
          st.cy7FlatCytoSum += cy7Flat[i];
        } else if (comp === 1) {
          st.nucPx++;
          if (nucLabels[i] > 0) st.nucleiIds.add(nucLabels[i]);
        }
      }
    }

    const pxAreaScale = workFactor * workFactor;
    for (let id = 1; id <= cellCount; id++) {
      const st = cellStats[id];
      if (st.totalPx < 10) continue;
      const cy7FlatMemMean = st.memPx > 0 ? st.cy7FlatMemSum / st.memPx : 0;
      const cy7FlatCytoMean = st.cytoPx > 0 ? st.cy7FlatCytoSum / st.cytoPx : 0;
      const cy7Enrich = cy7FlatCytoMean > 0.05 ? cy7FlatMemMean / cy7FlatCytoMean : cy7FlatMemMean > 0.5 ? 10 : 1;
      cells.push({
        id,
        centroidWorkX: st.sumX / st.totalPx,
        centroidWorkY: st.sumY / st.totalPx,
        centroidX: (st.sumX / st.totalPx) * workFactor,
        centroidY: (st.sumY / st.totalPx) * workFactor,
        bbox: {
          x0: st.minX * workFactor,
          y0: st.minY * workFactor,
          x1: (st.maxX + 1) * workFactor,
          y1: (st.maxY + 1) * workFactor,
        },
        areaPx: st.totalPx * pxAreaScale,
        membraneAreaPx: st.memPx * pxAreaScale,
        cytoplasmAreaPx: st.cytoPx * pxAreaScale,
        nucleusAreaPx: st.nucPx * pxAreaScale,
        nucleiCount: Math.max(1, st.nucleiIds.size),
        touchesBorder: st.touchesBorder,
        cy7MemMean: st.memPx > 0 ? st.cy7MemSum / st.memPx : 0,
        cy7CytoMean: st.cytoPx > 0 ? st.cy7CytoSum / st.cytoPx : 0,
        cy7Enrichment: cy7Enrich,
        cy7SupportPct: st.memPx > 0 ? (100 * st.ridgeMemHigh) / st.memPx : 0,
      });
    }

    return {
      workWidth: w,
      workHeight: h,
      fullWidth: width,
      fullHeight: height,
      workFactor,
      cellCount: cells.length,
      nucleiCount: nucRes.count,
      mergedInterfaces,
      validMask,
      nucLabels,
      cellLabels: finalCellOwner,
      compartmentMap,
      boundaryMask,
      membraneMask,
      cy7RidgeNorm: ridgeNorm,
      cy7Flat,
      cy7Agreement,
      cells,
      params,
    };
  }

  /**
   * Quantitative Cy7 Agreement Metrics proving segmented membrane region agrees with Cy7 (grey).
   */
  function computeCy7Agreement(cy7Raw, cy7Flat, ridgeNorm, boundaryMask, membraneMask, compartmentMap, validMask, w, h, workFactor) {
    const N = w * h;
    if (!cy7Raw) {
      return {
        hasCy7: false,
        cy7MembraneMean: 0,
        cy7CytoplasmMean: 0,
        cy7BackgroundMean: 0,
        cy7FlatMembraneMean: 0,
        cy7FlatCytoplasmMean: 0,
        cy7EnrichmentRatio: 0,
        cy7RidgeRecallPct: 0,
        cy7Dice: 0,
        medianPeakOffsetPx: 0,
        agreementGrade: 'No Cy7 Channel',
      };
    }

    let memSum = 0;
    let memFlatSum = 0;
    let memCnt = 0;
    let cytoSum = 0;
    let cytoFlatSum = 0;
    let cytoCnt = 0;
    let bgSum = 0;
    let bgCnt = 0;

    let highRidgeTotal = 0;
    let highRidgeCaptured = 0;
    let highRidgeMemOverlap = 0;

    const ridgeThresh = 0.25;
    for (let i = 0; i < N; i++) {
      if (validMask && !validMask[i]) continue;
      const isHigh = ridgeNorm[i] >= ridgeThresh;
      if (isHigh) {
        highRidgeTotal++;
        if (membraneMask[i]) highRidgeCaptured++;
      }
      const comp = compartmentMap[i];
      if (comp === 3) {
        memSum += cy7Raw[i];
        memFlatSum += cy7Flat[i];
        memCnt++;
        if (isHigh) highRidgeMemOverlap++;
      } else if (comp === 2) {
        cytoSum += cy7Raw[i];
        cytoFlatSum += cy7Flat[i];
        cytoCnt++;
      } else if (comp === 0) {
        bgSum += cy7Raw[i];
        bgCnt++;
      }
    }

    // Distance from segmented membrane boundary pixels to nearest Cy7 ridge peak (ridgeNorm >= 0.22)
    const ridgeBin = new Uint8Array(N);
    for (let i = 0; i < N; i++) ridgeBin[i] = ridgeNorm[i] >= 0.22 ? 0 : 1; // EDT measures dist to 0
    const distToCy7 = euclideanDistanceTransform(ridgeBin, w, h);
    const offsets = [];
    for (let i = 0; i < N; i++) {
      if (boundaryMask[i] && (!validMask || validMask[i]) && distToCy7[i] <= 12) {
        offsets.push(distToCy7[i] * workFactor);
      }
    }
    offsets.sort((a, b) => a - b);
    const medianPeakOffsetPx = offsets.length ? offsets[Math.floor(offsets.length / 2)] : 0;

    const cy7MembraneMean = memCnt ? memSum / memCnt : 0;
    const cy7CytoplasmMean = cytoCnt ? cytoSum / cytoCnt : 0;
    const cy7BackgroundMean = bgCnt ? bgSum / bgCnt : 0;
    const cy7FlatMembraneMean = memCnt ? memFlatSum / memCnt : 0;
    const cy7FlatCytoplasmMean = cytoCnt ? cytoFlatSum / cytoCnt : 0;
    const cy7EnrichmentRatio =
      cy7FlatCytoplasmMean > 0.05
        ? cy7FlatMembraneMean / cy7FlatCytoplasmMean
        : cy7FlatMembraneMean > 0
        ? cy7FlatMembraneMean / 0.05
        : 0;
    const cy7RidgeRecallPct = highRidgeTotal > 0 ? (100 * highRidgeCaptured) / highRidgeTotal : 0;
    const cy7Dice = memCnt + highRidgeTotal > 0 ? (2 * highRidgeMemOverlap) / (memCnt + highRidgeTotal) : 0;

    let agreementGrade = 'Review Params';
    if (cy7RidgeRecallPct >= 82 && cy7EnrichmentRatio >= 3.5) agreementGrade = 'Excellent';
    else if (cy7RidgeRecallPct >= 68 && cy7EnrichmentRatio >= 2.2) agreementGrade = 'Good';
    else if (cy7RidgeRecallPct >= 50 && cy7EnrichmentRatio >= 1.5) agreementGrade = 'Moderate';

    return {
      hasCy7: true,
      cy7MembraneMean,
      cy7CytoplasmMean,
      cy7BackgroundMean,
      cy7FlatMembraneMean,
      cy7FlatCytoplasmMean,
      cy7EnrichmentRatio,
      cy7RidgeRecallPct,
      cy7Dice,
      medianPeakOffsetPx,
      agreementGrade,
    };
  }

  return {
    DEFAULT_PARAMS,
    downsampleBox,
    gaussianBlur,
    otsuThreshold,
    percentile,
    fillHoles,
    euclideanDistanceTransform,
    segmentNuclei,
    computeCy7MembraneRidge,
    segmentMembranes,
  };
});
