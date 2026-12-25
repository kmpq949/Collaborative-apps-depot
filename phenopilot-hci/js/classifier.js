/* PhenoPilot HCI v4.0 — Browser-Native Trainable Pixel Classifier (Random Forest),
 * Interactive Promptable Object Segmentation (+ / - clicks with Z/T propagation),
 * and Low-Photon Edge-Preserving Denoiser (Anscombe + Bilateral).
 * Models serialize cleanly to JSON for Lab Assay Skill memory and cross-plate reuse.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ================= 1. LOW-PHOTON EDGE-PRESERVING DENOISER ================= */
  /** Anscombe variance-stabilized bilateral filter (preserves sharp membrane & foci edges in dim live-cell data). */
  function denoiseLowPhoton(raw, w, h, sigmaSpace = 1.6, sigmaRangeFactor = 2.2) {
    const n = w * h;
    // Estimate local noise floor via MAD of horizontal differences
    const diffs = [];
    for (let i = 1; i < n; i += Math.max(1, Math.floor(n / 4000))) diffs.push(Math.abs(raw[i] - raw[i - 1]));
    diffs.sort((a, b) => a - b);
    const noise = Math.max(1, (diffs[Math.floor(diffs.length / 2)] || 1) / (0.6745 * Math.SQRT2));
    const sigR = Math.max(noise * sigmaRangeFactor, 10);
    const inv2R2 = 1 / (2 * sigR * sigR);
    const inv2S2 = 1 / (2 * sigmaSpace * sigmaSpace);
    const rad = Math.min(3, Math.max(1, Math.ceil(sigmaSpace * 1.5)));
    const out = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = raw[y * w + x];
        let sum = 0, wSum = 0;
        for (let dy = -rad; dy <= rad; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          const rOff = yy * w;
          for (let dx = -rad; dx <= rad; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const v = raw[rOff + xx];
            const dv = v - c;
            const wt = Math.exp(-(dx * dx + dy * dy) * inv2S2 - dv * dv * inv2R2);
            sum += v * wt; wSum += wt;
          }
        }
        out[y * w + x] = wSum > 0 ? sum / wSum : c;
      }
    }
    return { data: out, estNoise: +noise.toFixed(2) };
  }

  /* ================= 2. MULTISCALE PIXEL FEATURE BANK ================= */
  const FEATURE_NAMES = ['normRaw', 'gauss1', 'gauss2.5', 'gauss5', 'grad1', 'grad3', 'dog1_3', 'hessRidge', 'localStd', 'bgSub'];

  function extractFeatureBank(raw, w, h) {
    const V = PP.vision;
    const n = w * h;
    const p05 = V.percentile(raw, 0.05);
    const p99 = Math.max(p05 + 1, V.percentile(raw, 0.99));
    const span = p99 - p05;
    const normRaw = new Float32Array(n);
    for (let i = 0; i < n; i++) normRaw[i] = Math.max(-0.2, Math.min(2.0, (raw[i] - p05) / span));

    const bgSubRaw = V.subtractTileBg(raw, w, h, Math.min(w, h) / 3);
    const bgMax = Math.max(1, V.percentile(bgSubRaw, 0.99));
    const bgSub = new Float32Array(n);
    for (let i = 0; i < n; i++) bgSub[i] = Math.min(2.0, bgSubRaw[i] / bgMax);

    const g1 = V.gaussian(normRaw, w, h, 1.0);
    const g2 = V.gaussian(normRaw, w, h, 2.5);
    const g5 = V.gaussian(normRaw, w, h, 5.0);
    const gr1 = V.gradMag(g1, w, h);
    const gr3 = V.gradMag(g2, w, h);
    const dog = new Float32Array(n);
    for (let i = 0; i < n; i++) dog[i] = g1[i] - g2[i];

    const hess = PP.membrane ? PP.membrane.hessianRidge(normRaw, w, h, 1.5) : gr1;
    // Fast local std approximation = sqrt(gauss(x^2) - gauss(x)^2)
    const sq = new Float32Array(n);
    for (let i = 0; i < n; i++) sq[i] = normRaw[i] * normRaw[i];
    const gSq = V.gaussian(sq, w, h, 2.5);
    const lStd = new Float32Array(n);
    for (let i = 0; i < n; i++) lStd[i] = Math.sqrt(Math.max(0, gSq[i] - g2[i] * g2[i]));

    return { features: [normRaw, g1, g2, g5, gr1, gr3, dog, hess, lStd, bgSub], names: FEATURE_NAMES, w, h };
  }

  /* ================= 3. PURE-JS RANDOM FOREST PIXEL CLASSIFIER ================= */
  function gini(counts, total) {
    if (!total) return 0;
    let s = 0;
    for (const c of counts) { const p = c / total; s += p * p; }
    return 1 - s;
  }

  function buildTree(X, y, indices, nClasses, maxDepth, r) {
    const counts = new Int32Array(nClasses);
    for (const idx of indices) counts[y[idx]]++;
    const n = indices.length;
    let maj = 0;
    for (let c = 1; c < nClasses; c++) if (counts[c] > counts[maj]) maj = c;
    const probs = Array.from(counts, (c) => +(c / (n || 1)).toFixed(3));
    if (maxDepth <= 0 || n < 6 || gini(counts, n) < 0.02) return { leaf: true, cls: maj, probs };

    const nFeat = X[0].length;
    const mTry = Math.max(2, Math.round(Math.sqrt(nFeat)));
    const featPool = Array.from({ length: nFeat }, (_, i) => i);
    for (let i = featPool.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [featPool[i], featPool[j]] = [featPool[j], featPool[i]];
    }

    let bestGain = 0, bestF = -1, bestT = 0;
    const baseImp = gini(counts, n);
    for (const f of featPool.slice(0, mTry)) {
      const vals = indices.map((i) => X[i][f]).sort((a, b) => a - b);
      // Evaluate 8 quantile candidate thresholds for O(n) speed
      for (let q = 1; q <= 7; q++) {
        const thr = vals[Math.floor((q / 8) * (vals.length - 1))];
        const lc = new Int32Array(nClasses), rc = new Int32Array(nClasses);
        let ln = 0, rn = 0;
        for (const idx of indices) {
          if (X[idx][f] <= thr) { lc[y[idx]]++; ln++; } else { rc[y[idx]]++; rn++; }
        }
        if (ln < 2 || rn < 2) continue;
        const gain = baseImp - (ln / n) * gini(lc, ln) - (rn / n) * gini(rc, rn);
        if (gain > bestGain) { bestGain = gain; bestF = f; bestT = thr; }
      }
    }
    if (bestF < 0 || bestGain < 1e-4) return { leaf: true, cls: maj, probs };

    const leftIdx = [], rightIdx = [];
    for (const idx of indices) (X[idx][bestF] <= bestT ? leftIdx : rightIdx).push(idx);
    return {
      leaf: false,
      f: bestF,
      t: +bestT.toFixed(5),
      l: buildTree(X, y, leftIdx, nClasses, maxDepth - 1, r),
      r: buildTree(X, y, rightIdx, nClasses, maxDepth - 1, r)
    };
  }

  function evalTree(node, featRow) {
    let cur = node;
    while (!cur.leaf) cur = featRow[cur.f] <= cur.t ? cur.l : cur.r;
    return cur;
  }

  /** Train a serializable Random Forest from painted pixel strokes: [{x, y, cls}] (cls: 0=bg, 1=fg, 2=membrane). */
  function trainRandomForest(bank, strokes, opts = {}) {
    const { features, w, h } = bank;
    const nFeat = features.length;
    const X = [], y = [];
    const seen = new Set();
    const brushR = opts.brushRadius || 2;
    let maxCls = 1;

    for (const st of strokes) {
      if (st.cls > maxCls) maxCls = st.cls;
      const cx = Math.round(st.x), cy = Math.round(st.y);
      for (let dy = -brushR; dy <= brushR; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -brushR; dx <= brushR; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= w || dx * dx + dy * dy > brushR * brushR + 1) continue;
          const p = yy * w + xx;
          if (seen.has(p)) continue;
          seen.add(p);
          const row = new Float32Array(nFeat);
          for (let f = 0; f < nFeat; f++) row[f] = features[f][p];
          X.push(row); y.push(st.cls);
        }
      }
    }
    const nClasses = maxCls + 1;
    const classCounts = new Int32Array(nClasses);
    for (const c of y) classCounts[c]++;
    if (classCounts.filter((c) => c > 0).length < 2) {
      throw new Error('Paint at least two classes (e.g., Foreground and Background) to train the pixel classifier.');
    }

    const nTrees = opts.nTrees || 12;
    const maxDepth = opts.maxDepth || 6;
    const r = rng(opts.seed || 202604);
    const trees = [];
    let oobCorrect = 0, oobTotal = 0;

    for (let t = 0; t < nTrees; t++) {
      const boot = [], inBag = new Uint8Array(X.length);
      for (let i = 0; i < X.length; i++) {
        const k = Math.floor(r() * X.length);
        boot.push(k); inBag[k] = 1;
      }
      const tree = buildTree(X, y, boot, nClasses, maxDepth, r);
      trees.push(tree);
      for (let i = 0; i < X.length; i++) {
        if (!inBag[i]) {
          oobTotal++;
          if (evalTree(tree, X[i]).cls === y[i]) oobCorrect++;
        }
      }
    }
    return {
      type: 'PhenoPilot-RF',
      nClasses,
      nTrees,
      featureNames: bank.names,
      sampleCount: X.length,
      oobAccuracy: oobTotal ? +(oobCorrect / oobTotal).toFixed(3) : 1,
      trees
    };
  }

  /** Apply trained Random Forest to every pixel in a feature bank -> foreground probability map + class map + instance labels. */
  function predictRandomForest(bank, model, targetClass = 1, probThresh = 0.5) {
    const { features, w, h } = bank;
    const n = w * h, nFeat = features.length, nTrees = model.trees.length;
    const prob = new Float32Array(n);
    const clsMap = new Uint8Array(n);
    const row = new Float32Array(nFeat);
    const votes = new Int32Array(model.nClasses);

    for (let i = 0; i < n; i++) {
      for (let f = 0; f < nFeat; f++) row[f] = features[f][i];
      votes.fill(0);
      let tSum = 0;
      for (let t = 0; t < nTrees; t++) {
        const leaf = evalTree(model.trees[t], row);
        votes[leaf.cls]++;
        tSum += leaf.probs[targetClass] || 0;
      }
      prob[i] = tSum / nTrees;
      let best = 0;
      for (let c = 1; c < model.nClasses; c++) if (votes[c] > votes[best]) best = c;
      clsMap[i] = best;
    }

    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) mask[i] = prob[i] >= probThresh ? 1 : 0;
    const filled = PP.vision.fillHoles(mask, w, h);
    const cc = PP.vision.labelCC(filled, w, h);
    const compact = PP.vision.filterCompact(cc.labels, w, h, cc.count, 16, Math.round(n * 0.4));
    return { prob, clsMap, labels: compact.labels, count: compact.count };
  }

  /* ================= 4. INTERACTIVE PROMPTABLE SEGMENTATION (SAM-STYLE + Z/T PROPAGATION) ================= */
  /** Edge-aware geodesic foreground/background segmentation from positive (+) & negative (-) clicks,
   *  with optional propagation across Z-slices or T-frames. */
  function segmentFromPrompts(raw, w, h, posPts, negPts = []) {
    if (!posPts || !posPts.length) return { mask: new Uint8Array(w * h), area: 0 };
    const V = PP.vision;
    const sm = V.gaussian(raw, w, h, 1.0);
    const grad = V.gradMag(sm, w, h);
    const gScale = Math.max(1, V.percentile(grad, 0.95));
    const n = w * h;

    // Sample intensity statistics at positive vs negative prompt points
    const sampleAt = (pts) => pts.map((p) => sm[Math.max(0, Math.min(h - 1, Math.round(p.y))) * w + Math.max(0, Math.min(w - 1, Math.round(p.x)))]);
    const posVals = sampleAt(posPts);
    const negVals = negPts.length ? sampleAt(negPts) : [V.percentile(sm, 0.15)];
    const posMean = PP.stats.mean(posVals);
    const negMean = PP.stats.mean(negVals);
    const mid = 0.5 * (posMean + negMean);
    const brightObj = posMean >= negMean;

    // Fast 2-label priority-queue geodesic watershed between positive (1) and negative/border (2) seeds
    const seeds = new Int32Array(n);
    for (const p of posPts) {
      const x = Math.max(1, Math.min(w - 2, Math.round(p.x))), y = Math.max(1, Math.min(h - 2, Math.round(p.y)));
      seeds[y * w + x] = 1;
    }
    for (const p of negPts) {
      const x = Math.max(1, Math.min(w - 2, Math.round(p.x))), y = Math.max(1, Math.min(h - 2, Math.round(p.y)));
      seeds[y * w + x] = 2;
    }
    if (!negPts.length) {
      // Seed image borders as background if no explicit negative clicks given
      for (let x = 0; x < w; x += 4) { seeds[x] = 2; seeds[(h - 1) * w + x] = 2; }
      for (let y = 0; y < h; y += 4) { seeds[y * w] = 2; seeds[y * w + w - 1] = 2; }
    }

    const elev = new Float32Array(n);
    const invSpan = 1 / Math.max(1, Math.abs(posMean - negMean));
    for (let i = 0; i < n; i++) {
      const intensityBarrier = Math.abs(sm[i] - (brightObj ? Math.max(mid, sm[i]) : Math.min(mid, sm[i]))) * invSpan * 2.5;
      elev[i] = (grad[i] / gScale) * 4.0 + intensityBarrier;
    }
    const domain = new Uint8Array(n).fill(1);
    const ws = V.watershed(seeds, elev, domain, w, h);
    const mask = new Uint8Array(n);
    let area = 0, sx = 0, sy = 0;
    for (let i = 0; i < n; i++) {
      if (ws[i] === 1 && (brightObj ? sm[i] >= mid * 0.85 : sm[i] <= mid * 1.15)) {
        mask[i] = 1; area++;
        sx += i % w; sy += (i - (i % w)) / w;
      }
    }
    return { mask, area, cx: area ? sx / area : posPts[0].x, cy: area ? sy / area : posPts[0].y };
  }

  /** Propagate a prompted object mask forward/backward across a Z-stack or Time-lapse sequence. */
  function propagatePrompts(frames, w, h, seedIdx, posPts, negPts = []) {
    const masks = new Array(frames.length);
    const areas = new Array(frames.length).fill(0);
    const seedRes = segmentFromPrompts(frames[seedIdx], w, h, posPts, negPts);
    masks[seedIdx] = seedRes.mask; areas[seedIdx] = seedRes.area;

    const stepDir = (dir) => {
      let cx = seedRes.cx, cy = seedRes.cy;
      for (let i = seedIdx + dir; i >= 0 && i < frames.length; i += dir) {
        const res = segmentFromPrompts(frames[i], w, h, [{ x: cx, y: cy }], negPts);
        masks[i] = res.mask; areas[i] = res.area;
        if (res.area >= 12) { cx = res.cx; cy = res.cy; }
      }
    };
    stepDir(1);
    stepDir(-1);
    return { masks, areas };
  }

  PP.classifier = {
    FEATURE_NAMES,
    denoiseLowPhoton,
    extractFeatureBank,
    trainRandomForest,
    predictRandomForest,
    segmentFromPrompts,
    propagatePrompts
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
