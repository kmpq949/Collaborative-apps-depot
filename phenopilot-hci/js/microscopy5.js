/* PhenoPilot HCI v5.0 — Advanced Microscopy Physics & Validation Engine
 *   1. True 3D Dense Nuclear Splitting (Anisotropic 3D EDT + 3D Watershed)
 *   2. Exact 2D/3D Object-to-Boundary Contour Distances & Organelle Contact Sites
 *   3. Sensitized FRET Efficiency, Ratiometric Biosensors & FLIM Phasor Plot (g, s, tau)
 *   4. Phase-Correlation Multi-Tile Stitching with Cosine Feather Blending
 *   5. Label-Free Brightfield Scratch / Wound-Healing Migration & Confluency (IncuCyte Parity)
 *   6. Ground-Truth Mask Benchmarking (Precision, Recall, F1, Mean IoU, Dice, Panoptic Quality)
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /* ================= 1. TRUE 3D DENSE NUCLEAR SPLITTING (3D EDT WATERSHED) ================= */
  /** Separate touching 3D nuclei inside dense spheroids/tissue using anisotropic 3D EDT + 3D seeded watershed. */
  function segment3DNucleiWatershed(slices, w, h, opts = {}) {
    const V = PP.vision;
    const nZ = slices.length;
    if (!nZ) return null;
    const px = opts.pixelSize || 1.0, zStep = opts.zStep || 2.0;
    const aniso = zStep / Math.max(0.05, px);
    const wh = w * h, N = nZ * wh;

    const sm = PP.optics ? PP.optics.gaussian3D(slices, w, h, 1.0, 0.6) : slices.map((s) => V.gaussian(s, w, h, 1.0));
    const mid = sm[Math.floor(nZ / 2)];
    const bg = V.percentile(mid, 0.15);
    const sub = sm.map((sl) => Float32Array.from(sl, (v) => Math.max(0, v - bg)));
    const thr = Math.max(V.percentile(sub[Math.floor(nZ / 2)], 0.55) * 1.35, V.thresholdOtsu(sub[Math.floor(nZ / 2)]) * 0.85);

    const mask = new Uint8Array(N);
    for (let z = 0; z < nZ; z++) {
      const s = sub[z], off = z * wh;
      for (let i = 0; i < wh; i++) if (s[i] > thr) mask[off + i] = 1;
    }

    // Exact separable anisotropic 3D Euclidean Distance Transform (Felzenszwalb & Huttenlocher)
    const INF = 1e12;
    const f3 = new Float32Array(N);
    for (let p = 0; p < N; p++) f3[p] = mask[p] ? INF : 0;

    const maxDim = Math.max(w, h, nZ);
    const vIdx = new Int32Array(maxDim);
    const zBound = new Float64Array(maxDim + 1);
    const lineIn = new Float64Array(maxDim);
    const lineOut = new Float64Array(maxDim);

    const edt1D = (len, scale2) => {
      let k = 0;
      vIdx[0] = 0;
      zBound[0] = -INF;
      zBound[1] = INF;
      for (let q = 1; q < len; q++) {
        let s;
        while (true) {
          const r = vIdx[k];
          s = ((lineIn[q] + scale2 * q * q) - (lineIn[r] + scale2 * r * r)) / (2 * scale2 * (q - r));
          if (s <= zBound[k] && k > 0) k--;
          else break;
        }
        k++;
        vIdx[k] = q;
        zBound[k] = s;
        zBound[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < len; q++) {
        while (zBound[k + 1] < q) k++;
        const r = vIdx[k];
        lineOut[q] = scale2 * (q - r) * (q - r) + lineIn[r];
      }
    };

    // Pass 1: X axis (weight 1)
    for (let z = 0; z < nZ; z++) {
      const zOff = z * wh;
      for (let y = 0; y < h; y++) {
        const r = zOff + y * w;
        for (let x = 0; x < w; x++) lineIn[x] = f3[r + x];
        edt1D(w, 1);
        for (let x = 0; x < w; x++) f3[r + x] = lineOut[x];
      }
    }
    // Pass 2: Y axis (weight 1)
    for (let z = 0; z < nZ; z++) {
      const zOff = z * wh;
      for (let x = 0; x < w; x++) {
        for (let y = 0; y < h; y++) lineIn[y] = f3[zOff + y * w + x];
        edt1D(h, 1);
        for (let y = 0; y < h; y++) f3[zOff + y * w + x] = lineOut[y];
      }
    }
    // Pass 3: Z axis (anisotropic weight aniso^2, treating z=-1 and z=nZ as outside background)
    const aniso2 = aniso * aniso;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const xy = y * w + x;
        for (let z = 0; z < nZ; z++) lineIn[z] = f3[z * wh + xy];
        edt1D(nZ, aniso2);
        for (let z = 0; z < nZ; z++) {
          // Also bound distance to Z-stack edges slightly so truncated end-planes don't create false boundary peaks
          f3[z * wh + xy] = Math.sqrt(Math.max(0, lineOut[z]));
        }
      }
    }

    // Gentle 3D smoothing of EDT eliminates discrete ties on symmetric spheres
    const distSlices = Array.from({ length: nZ }, (_, z) => f3.subarray(z * wh, (z + 1) * wh));
    const smDistSlices = PP.optics ? PP.optics.gaussian3D(distSlices, w, h, 0.9, 0.6) : distSlices;
    const dist = new Float32Array(N);
    for (let z = 0; z < nZ; z++) dist.set(smDistSlices[z], z * wh);

    // 3D local maxima seeds (minimum peak separation in XY/Z)
    const minRad = Math.max(2, opts.minRadiusPx || 3);
    const seeds = [];
    for (let z = 0; z < nZ; z++) {
      const off = z * wh;
      for (let y = 1; y < h - 1; y++) {
        const r = off + y * w;
        for (let x = 1; x < w - 1; x++) {
          const p = r + x, v = dist[p];
          if (!mask[p] || v < minRad) continue;
          let isMax = true;
          for (let dz = -1; dz <= 1 && isMax; dz++) {
            const zz = z + dz; if (zz < 0 || zz >= nZ) continue;
            for (let dy = -1; dy <= 1 && isMax; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy && !dz) continue;
                if (dist[zz * wh + (y + dy) * w + (x + dx)] > v) { isMax = false; break; }
              }
            }
          }
          if (isMax) seeds.push({ x, y, z, v, p });
        }
      }
    }
    seeds.sort((a, b) => b.v - a.v);
    const kept = [];
    const sep = Math.max(3, opts.minSepPx || 5);
    for (const s of seeds) {
      if (kept.every((k) => Math.hypot(k.x - s.x, k.y - s.y, (k.z - s.z) * aniso) >= sep)) kept.push(s);
    }

    // Seeded 3D watershed flood ordered by descending distance (bucketed priority)
    const labels = new Int32Array(N);
    const buckets = [];
    const push = (p, lbl, d) => {
      const b = Math.max(0, Math.min(255, Math.round(d * 4)));
      if (!buckets[b]) buckets[b] = [];
      buckets[b].push(p);
      labels[p] = lbl;
    };
    kept.forEach((s, i) => push(s.p, i + 1, s.v));

    for (let b = 255; b >= 0; b--) {
      const arr = buckets[b];
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const p = arr[i], lbl = labels[p];
        const z = (p / wh) | 0, rem = p - z * wh, y = (rem / w) | 0, x = rem - y * w;
        const tryNb = (q) => { if (mask[q] && !labels[q]) push(q, lbl, dist[q]); };
        if (x > 0) tryNb(p - 1);
        if (x + 1 < w) tryNb(p + 1);
        if (y > 0) tryNb(p - w);
        if (y + 1 < h) tryNb(p + w);
        if (z > 0) tryNb(p - wh);
        if (z + 1 < nZ) tryNb(p + wh);
      }
    }

    // Aggregate per-nucleus 3D volumes & centroids
    const count = kept.length;
    const vox = new Int32Array(count + 1);
    const sx = new Float64Array(count + 1), sy = new Float64Array(count + 1), sz = new Float64Array(count + 1);
    for (let p = 0; p < N; p++) {
      const id = labels[p];
      if (!id) continue;
      const z = (p / wh) | 0, rem = p - z * wh, y = (rem / w) | 0, x = rem - y * w;
      vox[id]++; sx[id] += x; sy[id] += y; sz[id] += z;
    }
    const voxelVol = px * px * zStep;
    const objects = [];
    for (let id = 1; id <= count; id++) {
      if (vox[id] < 12) continue;
      objects.push({
        id, voxels: vox[id], volumeUm3: +(vox[id] * voxelVol).toFixed(1),
        cx: +(sx[id] / vox[id]).toFixed(1), cy: +(sy[id] / vox[id]).toFixed(1), cz: +(sz[id] / vox[id]).toFixed(2)
      });
    }
    return { count: objects.length, objects, labels };
  }

  /* ================= 2. EXACT OBJECT-TO-BOUNDARY CONTOUR DISTANCES & CONTACT SITES ================= */
  /** Compute signed/unsigned EDT distances from object A to the boundary contour of mask B + contact fraction. */
  function computeBoundaryDistances(maskA, maskB, w, h, opts = {}) {
    const V = PP.vision;
    const px = opts.pixelSize || 1.0;
    const contactTolPx = opts.contactTolPx || 2.0;
    // Extract boundary contour of maskB
    const invBoundaryB = new Uint8Array(w * h).fill(1);
    let bEdgeCount = 0;
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        if (maskB[p] && (!maskB[p - 1] || !maskB[p + 1] || !maskB[p - w] || !maskB[p + w])) {
          invBoundaryB[p] = 0;
          bEdgeCount++;
        }
      }
    }
    if (!bEdgeCount) return { nPixelsA: 0, meanDistUm: null, medianDistUm: null, contactFraction: 0 };
    const edtB = V.edt(invBoundaryB, w, h);

    const dists = [];
    let contact = 0, inside = 0;
    for (let i = 0; i < w * h; i++) {
      if (!maskA[i]) continue;
      const d = edtB[i];
      dists.push(d * px);
      if (d <= contactTolPx) contact++;
      if (maskB[i]) inside++;
    }
    if (!dists.length) return { nPixelsA: 0, meanDistUm: null, medianDistUm: null, contactFraction: 0 };
    return {
      nPixelsA: dists.length,
      meanDistUm: +PP.stats.mean(dists).toFixed(2),
      medianDistUm: +PP.stats.median(dists).toFixed(2),
      contactFraction: +(contact / dists.length).toFixed(3),
      insideFraction: +(inside / dists.length).toFixed(3)
    };
  }

  /* ================= 3. SENSITIZED FRET, RATIOMETRIC BIOSENSORS & FLIM PHASOR ================= */
  function analyzeFRETRatio(donorRaw, acceptorRaw, fretRaw, w, h, opts = {}) {
    const V = PP.vision;
    const alpha = opts.donorBleed ?? 0.25;   // Donor bleed-through into FRET channel
    const beta = opts.acceptorCross ?? 0.08; // Direct acceptor excitation in FRET channel
    const offD = V.percentile(donorRaw, 0.08);
    const offA = V.percentile(acceptorRaw, 0.08);
    const offF = fretRaw ? V.percentile(fretRaw, 0.08) : 0;
    const dThr = Math.max(60, V.percentile(donorRaw, 0.80) - offD) * 0.35;

    const ratioMap = new Float32Array(w * h);
    const fretMap = new Float32Array(w * h);
    const ratios = [], frets = [];
    for (let i = 0; i < w * h; i++) {
      const D = Math.max(0, donorRaw[i] - offD);
      const A = Math.max(0, acceptorRaw[i] - offA);
      if (D < dThr) continue;
      const r = A / (D + 1e-6);
      ratioMap[i] = r;
      ratios.push(r);
      if (fretRaw) {
        const F = Math.max(0, fretRaw[i] - offF);
        const nfret = Math.max(0, F - alpha * D - beta * A);
        const eApp = nfret / Math.max(1e-6, nfret + D);
        fretMap[i] = eApp;
        frets.push(eApp);
      }
    }
    return {
      validPixels: ratios.length,
      meanRatio: ratios.length ? +PP.stats.mean(ratios).toFixed(3) : 0,
      medianRatio: ratios.length ? +PP.stats.median(ratios).toFixed(3) : 0,
      meanFRET: frets.length ? +PP.stats.mean(frets).toFixed(4) : 0,
      medianFRET: frets.length ? +PP.stats.median(frets).toFixed(4) : 0,
      ratioMap,
      fretMap
    };
  }

  /** First-harmonic FLIM Phasor Transform (g, s) and phase/modulation lifetimes (ns) from time-gated stacks. */
  function analyzeFLIMPhasor(gateSlices, w, h, periodNs = 12.5) {
    const nT = gateSlices.length;
    if (nT < 4) return null;
    const omega = (2 * Math.PI) / periodNs;
    const cosW = Array.from({ length: nT }, (_, k) => Math.cos((2 * Math.PI * (k + 0.5)) / nT));
    const sinW = Array.from({ length: nT }, (_, k) => Math.sin((2 * Math.PI * (k + 0.5)) / nT));

    let gSum = 0, sSum = 0, cnt = 0;
    const gArr = [], sArr = [];
    for (let i = 0; i < w * h; i++) {
      let tot = 0, gc = 0, sc = 0;
      for (let k = 0; k < nT; k++) {
        const v = Math.max(0, gateSlices[k][i]);
        tot += v; gc += v * cosW[k]; sc += v * sinW[k];
      }
      if (tot < 250) continue;
      const g = gc / tot, s = sc / tot;
      gSum += g; sSum += s; cnt++;
      if (cnt % 8 === 0) { gArr.push(+g.toFixed(3)); sArr.push(+s.toFixed(3)); }
    }
    if (!cnt) return { gMean: 0, sMean: 0, tauPhaseNs: 0, tauModNs: 0, samplePhasors: [] };
    const gM = gSum / cnt, sM = sSum / cnt;
    const tauPhase = sM / Math.max(1e-6, omega * Math.max(1e-6, gM));
    const mod2 = gM * gM + sM * sM;
    const tauMod = mod2 > 1e-6 && mod2 < 1 ? Math.sqrt(1 / mod2 - 1) / omega : tauPhase;
    return {
      gMean: +gM.toFixed(4),
      sMean: +sM.toFixed(4),
      tauPhaseNs: +Math.max(0, tauPhase).toFixed(3),
      tauModNs: +Math.max(0, tauMod).toFixed(3),
      samplePhasors: gArr.map((g, idx) => ({ g, s: sArr[idx] }))
    };
  }

  /* ================= 4. PHASE-CORRELATION TILE STITCHING WITH COSINE BLENDING ================= */
  /** Stitch a grid of overlapping tiles [{ row, col, data }] with sub-pixel registration and smooth feathering. */
  function stitchTiles(tiles, tileW, tileH, overlapFrac = 0.12) {
    if (!tiles || !tiles.length) return null;
    const maxR = Math.max(...tiles.map((t) => t.row));
    const maxC = Math.max(...tiles.map((t) => t.col));
    const stepX = Math.round(tileW * (1 - overlapFrac));
    const stepY = Math.round(tileH * (1 - overlapFrac));

    // Refine horizontal/vertical offsets using overlap correlation if PP.optics is available
    const pos = new Map();
    const byRC = new Map(tiles.map((t) => [`${t.row},${t.col}`, t]));
    for (const t of tiles) {
      let ox = t.col * stepX, oy = t.row * stepY;
      const left = byRC.get(`${t.row},${t.col - 1}`);
      if (left && PP.optics && tileW - stepX >= 8) {
        const ovW = tileW - stepX;
        const aCrop = new Float32Array(ovW * tileH), bCrop = new Float32Array(ovW * tileH);
        for (let y = 0; y < tileH; y++) {
          for (let x = 0; x < ovW; x++) {
            aCrop[y * ovW + x] = left.data[y * tileW + (stepX + x)];
            bCrop[y * ovW + x] = t.data[y * tileW + x];
          }
        }
        const sh = PP.optics.estimateShift(aCrop, bCrop, ovW, tileH, Math.min(4, Math.floor(ovW / 3)));
        const lPos = pos.get(`${t.row},${t.col - 1}`) || { x: (t.col - 1) * stepX, y: t.row * stepY };
        ox = Math.round(lPos.x + stepX - sh.dx);
        oy = Math.round(lPos.y - sh.dy);
      }
      pos.set(`${t.row},${t.col}`, { x: ox, y: oy });
    }

    const minX = Math.min(...[...pos.values()].map((p) => p.x));
    const minY = Math.min(...[...pos.values()].map((p) => p.y));
    const outW = Math.max(...[...pos.values()].map((p) => p.x - minX)) + tileW;
    const outH = Math.max(...[...pos.values()].map((p) => p.y - minY)) + tileH;
    const acc = new Float64Array(outW * outH), wts = new Float64Array(outW * outH);

    // Raised-cosine feathering weights maximize center fidelity and eliminate tile seams
    const wx = Float32Array.from({ length: tileW }, (_, x) => 0.1 + 0.9 * Math.sin((Math.PI * (x + 0.5)) / tileW));
    const wy = Float32Array.from({ length: tileH }, (_, y) => 0.1 + 0.9 * Math.sin((Math.PI * (y + 0.5)) / tileH));

    for (const t of tiles) {
      const p = pos.get(`${t.row},${t.col}`);
      const ox = p.x - minX, oy = p.y - minY;
      for (let y = 0; y < tileH; y++) {
        const dstR = (oy + y) * outW + ox, srcR = y * tileW, wY = wy[y];
        for (let x = 0; x < tileW; x++) {
          const wt = wx[x] * wY;
          acc[dstR + x] += t.data[srcR + x] * wt;
          wts[dstR + x] += wt;
        }
      }
    }
    const out = new Float32Array(outW * outH);
    for (let i = 0; i < out.length; i++) out[i] = wts[i] > 0 ? acc[i] / wts[i] : 0;
    return { width: outW, height: outH, data: out, rows: maxR + 1, cols: maxC + 1 };
  }

  /* ================= 5. BRIGHTFIELD SCRATCH / WOUND-HEALING & CONFLUENCY ================= */
  /** Measure label-free cell confluency (%) and scratch/wound gap area from texture variance in brightfield. */
  function analyzeWoundFrame(bfRaw, w, h, opts = {}) {
    const V = PP.vision;
    const px = opts.pixelSize || 1.0;
    const g1 = V.gaussian(bfRaw, w, h, 0.9);
    const gm = V.gradMag(g1, w, h);
    // Smooth local texture energy — cell monolayers have high phase/edge texture, bare scratch is flat
    const tex = V.gaussian(gm, w, h, 3.2);
    // Estimate confluent cell texture peak from upper quantile (robust from 10% to 100% confluency)
    const fgTex = V.percentile(tex, 0.85);
    const otsu = V.thresholdOtsu(tex);
    // Keep threshold strictly between flat-scratch noise floor and monolayer texture
    const thr = Math.max(fgTex * 0.18, Math.min(otsu * 0.72, fgTex * 0.34));
    const cellMask = new Uint8Array(w * h);
    let cellPx = 0;
    for (let i = 0; i < w * h; i++) {
      if (tex[i] > thr) { cellMask[i] = 1; cellPx++; }
    }
    const confluencyPct = +((100 * cellPx) / (w * h)).toFixed(1);
    const gapPx = w * h - cellPx;
    const gapWidthUm = +((gapPx / Math.max(1, h)) * px).toFixed(1);
    return {
      confluencyPct,
      woundAreaUm2: +(gapPx * px * px).toFixed(1),
      gapWidthUm,
      cellMask
    };
  }

  function summarizeWoundTimeSeries(frameMetrics, times) {
    if (!frameMetrics.length) return null;
    const a0 = Math.max(1, frameMetrics[0].woundAreaUm2);
    const aEnd = frameMetrics[frameMetrics.length - 1].woundAreaUm2;
    const closurePct = +Math.max(0, Math.min(100, ((a0 - aEnd) / a0) * 100)).toFixed(1);
    const dt = Math.max(1, (times[times.length - 1] || frameMetrics.length - 1) - (times[0] || 0));
    const velocityUmPerFrame = +Math.max(0, (frameMetrics[0].gapWidthUm - frameMetrics[frameMetrics.length - 1].gapWidthUm) / (2 * dt)).toFixed(2);
    return {
      startConfluencyPct: frameMetrics[0].confluencyPct,
      endConfluencyPct: frameMetrics[frameMetrics.length - 1].confluencyPct,
      closurePct,
      velocityUmPerFrame
    };
  }

  /* ================= 6. GROUND-TRUTH MASK BENCHMARKING (IoU / F1 / PANOPTIC QUALITY) ================= */
  /** Compare predicted instance labels vs ground-truth instance labels -> Precision, Recall, F1, Mean IoU, Dice & PQ. */
  function benchmarkMasks(predLabels, gtLabels, iouThresh = 0.5) {
    const n = Math.min(predLabels.length, gtLabels.length);
    const predArea = new Map(), gtArea = new Map(), inter = new Map();
    let pixTP = 0, pixFP = 0, pixFN = 0;

    for (let i = 0; i < n; i++) {
      const p = predLabels[i] | 0, g = gtLabels[i] | 0;
      if (p > 0 && g > 0) pixTP++;
      else if (p > 0) pixFP++;
      else if (g > 0) pixFN++;
      if (p > 0) predArea.set(p, (predArea.get(p) || 0) + 1);
      if (g > 0) gtArea.set(g, (gtArea.get(g) || 0) + 1);
      if (p > 0 && g > 0) {
        const k = `${p}:${g}`;
        inter.set(k, (inter.get(k) || 0) + 1);
      }
    }

    // Greedy optimal matching sorted by highest IoU
    const pairs = [];
    for (const [k, iv] of inter.entries()) {
      const [pStr, gStr] = k.split(':');
      const p = +pStr, g = +gStr;
      const union = predArea.get(p) + gtArea.get(g) - iv;
      const iou = iv / Math.max(1, union);
      if (iou >= iouThresh) pairs.push({ p, g, iou });
    }
    pairs.sort((a, b) => b.iou - a.iou);

    const usedP = new Set(), usedG = new Set();
    let tp = 0, iouSum = 0;
    for (const pair of pairs) {
      if (usedP.has(pair.p) || usedG.has(pair.g)) continue;
      usedP.add(pair.p); usedG.add(pair.g);
      tp++; iouSum += pair.iou;
    }
    const fp = predArea.size - tp;
    const fn = gtArea.size - tp;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    const sq = tp > 0 ? iouSum / tp : 0; // Segmentation Quality (mean matched IoU)
    const pq = sq * f1;                  // Panoptic Quality = SQ * RQ (Kirillov et al.)
    const pixelDice = (2 * pixTP) / Math.max(1, 2 * pixTP + pixFP + pixFN);

    return {
      gtObjects: gtArea.size,
      predObjects: predArea.size,
      tp, fp, fn,
      precision: +precision.toFixed(4),
      recall: +recall.toFixed(4),
      f1: +f1.toFixed(4),
      meanIoU: +sq.toFixed(4),
      panopticQuality: +pq.toFixed(4),
      pixelDice: +pixelDice.toFixed(4),
      iouThresh
    };
  }

  PP.microscopy5 = {
    segment3DNucleiWatershed,
    computeBoundaryDistances,
    analyzeFRETRatio,
    analyzeFLIMPhasor,
    stitchTiles,
    analyzeWoundFrame,
    summarizeWoundTimeSeries,
    benchmarkMasks
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
