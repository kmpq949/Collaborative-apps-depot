/*
 * MembraneColoc Studio — Publication-Grade Colocalization & Subcellular Partitioning Engine
 * Zero external dependencies. Dual browser / Node.js module.
 *
 * Metrics:
 *   - Pearson's r (overall & above Costes threshold)
 *   - Spearman's rank correlation (rho)
 *   - Costes automatic threshold (T_A, T_B) + seeded PSF-block spatial randomization P-value
 *   - Manders' split coefficients (M1, M2) and thresholded (tM1, tM2) + Manders Overlap R
 *   - Li's Intensity Correlation Quotient (ICQ, -0.5 to +0.5)
 *   - Subcellular POI partitioning (Membrane %, Cytoplasm %, Nucleus %, Membrane/Cytoplasm MLI)
 *   - 2D Cytofluorogram & 4-channel Line Profile with segmented membrane shading
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.Colocalization = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Compute Pearson correlation r, regression slope/intercept (B = slope * A + intercept),
   * Manders Overlap R, and Li's ICQ on paired arrays.
   */
  function computePairStats(aArr, bArr) {
    const n = aArr.length;
    if (n < 3) {
      return { n, meanA: 0, meanB: 0, pearsonR: 0, slope: 1, intercept: 0, overlapR: 0, liICQ: 0 };
    }

    let sumA = 0;
    let sumB = 0;
    for (let i = 0; i < n; i++) {
      sumA += aArr[i];
      sumB += bArr[i];
    }
    const meanA = sumA / n;
    const meanB = sumB / n;

    let cov = 0;
    let varA = 0;
    let varB = 0;
    let dotAB = 0;
    let sumA2 = 0;
    let sumB2 = 0;
    let posPdm = 0;

    for (let i = 0; i < n; i++) {
      const av = aArr[i];
      const bv = bArr[i];
      const da = av - meanA;
      const db = bv - meanB;
      cov += da * db;
      varA += da * da;
      varB += db * db;
      dotAB += av * bv;
      sumA2 += av * av;
      sumB2 += bv * bv;
      if (da * db > 0) posPdm++;
    }

    const denom = Math.sqrt(varA * varB);
    const pearsonR = denom > 1e-12 ? Math.max(-1, Math.min(1, cov / denom)) : 0;
    const slope = varA > 1e-12 ? cov / varA : 1;
    const intercept = meanB - slope * meanA;
    const oDenom = Math.sqrt(sumA2 * sumB2);
    const overlapR = oDenom > 1e-12 ? Math.max(0, Math.min(1, dotAB / oDenom)) : 0;
    const liICQ = posPdm / n - 0.5;

    return { n, meanA, meanB, pearsonR, slope, intercept, overlapR, liICQ };
  }

  /**
   * Spearman's rank correlation (downsamples uniformly if > 15,000 points for instant UI latency).
   */
  function computeSpearmanRho(aArr, bArr) {
    const len = aArr.length;
    if (len < 3) return 0;
    const maxPts = 12000;
    const step = len > maxPts ? Math.ceil(len / maxPts) : 1;
    const pairs = [];
    for (let i = 0; i < len; i += step) pairs.push({ a: aArr[i], b: bArr[i] });
    const n = pairs.length;
    if (n < 3) return 0;

    function getRanks(values) {
      const idx = values.map((v, i) => ({ v, i })).sort((x, y) => x.v - y.v);
      const ranks = new Float64Array(n);
      let i = 0;
      while (i < n) {
        let j = i;
        while (j + 1 < n && idx[j + 1].v === idx[i].v) j++;
        const avgRank = 0.5 * (i + j) + 1;
        for (let k = i; k <= j; k++) ranks[idx[k].i] = avgRank;
        i = j + 1;
      }
      return ranks;
    }

    const rA = getRanks(pairs.map((p) => p.a));
    const rB = getRanks(pairs.map((p) => p.b));
    return computePairStats(rA, rB).pearsonR;
  }

  /**
   * Costes Automatic Thresholding (Costes et al., Biophysical Journal 2004).
   * Finds threshold pair (T_A, T_B = slope * T_A + intercept) where pixels strictly below
   * (A < T_A && B < T_B) have Pearson r <= 0.
   */
  function computeCostesThresholds(aArr, bArr) {
    const n = aArr.length;
    if (n < 10) {
      return { costesTA: 0, costesTB: 0, rAboveCostes: 0, tM1: 0, tM2: 0, M1: 0, M2: 0, converged: false };
    }

    const stats = computePairStats(aArr, bArr);
    let minA = Infinity;
    let maxA = -Infinity;
    let minB = Infinity;
    let maxB = -Infinity;
    for (let i = 0; i < n; i++) {
      if (aArr[i] < minA) minA = aArr[i];
      if (aArr[i] > maxA) maxA = aArr[i];
      if (bArr[i] < minB) minB = bArr[i];
      if (bArr[i] > maxB) maxB = bArr[i];
    }

    // Orthogonal (Deming) slope when positive correlation exists, else robust variance ratio
    let slope = stats.slope;
    let intercept = stats.intercept;
    if (slope <= 0.05 || !Number.isFinite(slope)) {
      const rangeA = Math.max(1e-6, maxA - minA);
      const rangeB = Math.max(1e-6, maxB - minB);
      slope = rangeB / rangeA;
      intercept = stats.meanB - slope * stats.meanA;
    }

    function pearsonBelow(tA, tB) {
      let cnt = 0;
      let sA = 0;
      let sB = 0;
      let sA2 = 0;
      let sB2 = 0;
      let sAB = 0;
      for (let i = 0; i < n; i++) {
        const av = aArr[i];
        const bv = bArr[i];
        if (av < tA && bv < tB) {
          cnt++;
          sA += av;
          sB += bv;
          sA2 += av * av;
          sB2 += bv * bv;
          sAB += av * bv;
        }
      }
      if (cnt < 8) return -1;
      const num = cnt * sAB - sA * sB;
      const den = Math.sqrt(Math.max(0, cnt * sA2 - sA * sA) * Math.max(0, cnt * sB2 - sB * sB));
      return den > 1e-12 ? num / den : 0;
    }

    // Search from high down to background floor via 32 steps + bisection refinement
    const steps = 32;
    let bestTA = Math.max(minA, stats.meanA);
    let bestTB = Math.max(minB, slope * bestTA + intercept);
    let converged = false;

    let prevT = maxA;
    for (let s = 1; s <= steps; s++) {
      const candA = s === steps ? minA + 1e-4 : maxA - ((maxA - minA) * s) / steps;
      const candB = slope * candA + intercept;
      const rBelow = pearsonBelow(candA, candB);
      if (rBelow <= 0) {
        // Refine between candA and prevT via 10 bisection steps
        let lo = candA;
        let hi = prevT;
        for (let iter = 0; iter < 10; iter++) {
          const mid = 0.5 * (lo + hi);
          const rm = pearsonBelow(mid, slope * mid + intercept);
          if (rm <= 0) lo = mid;
          else hi = mid;
        }
        bestTA = lo;
        bestTB = Math.max(minB, slope * bestTA + intercept);
        converged = true;
        break;
      }
      prevT = candA;
    }

    // Fallback: if data is uncorrelated everywhere, use mean + 0.5*sd as practical positive gate
    if (!converged) {
      let varA = 0;
      let varB = 0;
      for (let i = 0; i < n; i++) {
        varA += (aArr[i] - stats.meanA) ** 2;
        varB += (bArr[i] - stats.meanB) ** 2;
      }
      bestTA = stats.meanA + 0.5 * Math.sqrt(varA / n);
      bestTB = stats.meanB + 0.5 * Math.sqrt(varB / n);
    }

    // Compute Manders raw M1/M2 (above zero) & Costes-thresholded tM1/tM2 & r_above
    let sumAAll = 0;
    let sumBAll = 0;
    let sumAColocRaw = 0;
    let sumBColocRaw = 0;
    let sumAColocThresh = 0;
    let sumBColocThresh = 0;

    let abCnt = 0;
    let abSA = 0;
    let abSB = 0;
    let abSA2 = 0;
    let abSB2 = 0;
    let abSAB = 0;

    for (let i = 0; i < n; i++) {
      const av = Math.max(0, aArr[i]);
      const bv = Math.max(0, bArr[i]);
      sumAAll += av;
      sumBAll += bv;
      if (bv > 0) sumAColocRaw += av;
      if (av > 0) sumBColocRaw += bv;
      if (bv >= bestTB) sumAColocThresh += av;
      if (av >= bestTA) sumBColocThresh += bv;
      if (av >= bestTA && bv >= bestTB) {
        abCnt++;
        abSA += av;
        abSB += bv;
        abSA2 += av * av;
        abSB2 += bv * bv;
        abSAB += av * bv;
      }
    }

    let rAboveCostes = 0;
    if (abCnt >= 3) {
      const num = abCnt * abSAB - abSA * abSB;
      const den = Math.sqrt(Math.max(0, abCnt * abSA2 - abSA * abSA) * Math.max(0, abCnt * abSB2 - abSB * abSB));
      rAboveCostes = den > 1e-12 ? Math.max(-1, Math.min(1, num / den)) : 0;
    }

    return {
      costesTA: bestTA,
      costesTB: bestTB,
      rAboveCostes,
      M1: sumAAll > 1e-9 ? sumAColocRaw / sumAAll : 0,
      M2: sumBAll > 1e-9 ? sumBColocRaw / sumBAll : 0,
      tM1: sumAAll > 1e-9 ? sumAColocThresh / sumAAll : 0,
      tM2: sumBAll > 1e-9 ? sumBColocThresh / sumBAll : 0,
      converged,
    };
  }

  /**
   * Seeded Costes PSF-Block Spatial Randomization Test.
   * Shuffles blockSize x blockSize patches of Channel B inside the ROI mask and compares observed r
   * against the null distribution of shuffled r values.
   */
  function computeCostesPValue(chanA, chanB, roiMask, w, h, options) {
    const opts = Object.assign({ blockSize: 4, iterations: 50, seed: 42 }, options || {});
    const bs = Math.max(2, opts.blockSize);
    const iters = Math.max(10, opts.iterations);

    // Collect valid blocks (blocks containing at least 25% ROI pixels)
    const blocksA = [];
    const blocksB = [];
    for (let by = 0; by < h; by += bs) {
      const bh = Math.min(bs, h - by);
      for (let bx = 0; bx < w; bx += bs) {
        const bw = Math.min(bs, w - bx);
        let roiCnt = 0;
        for (let dy = 0; dy < bh; dy++) {
          const row = (by + dy) * w + bx;
          for (let dx = 0; dx < bw; dx++) {
            if (roiMask[row + dx]) roiCnt++;
          }
        }
        if (roiCnt < Math.max(1, Math.floor(bw * bh * 0.25))) continue;
        // Store mean or compact pixel vector per block (exact pixel-level block permutation for full bs x bs blocks)
        if (bw === bs && bh === bs) {
          const aBlock = new Float32Array(bs * bs);
          const bBlock = new Float32Array(bs * bs);
          let k = 0;
          for (let dy = 0; dy < bs; dy++) {
            const row = (by + dy) * w + bx;
            for (let dx = 0; dx < bs; dx++) {
              aBlock[k] = chanA[row + dx];
              bBlock[k] = chanB[row + dx];
              k++;
            }
          }
          blocksA.push(aBlock);
          blocksB.push(bBlock);
        }
      }
    }

    const numBlocks = blocksA.length;
    if (numBlocks < 6) {
      return { pValue: 0, meanRandR: 0, sdRandR: 0, zScore: 0, iterations: 0, observedBlockR: 0 };
    }

    const bLen = bs * bs;
    const totalPts = numBlocks * bLen;

    // Precompute sums & variances of A and B (invariant under permutation!)
    let sumA = 0;
    let sumB = 0;
    let sumA2 = 0;
    let sumB2 = 0;
    let obsAB = 0;
    for (let bi = 0; bi < numBlocks; bi++) {
      const ba = blocksA[bi];
      const bb = blocksB[bi];
      for (let k = 0; k < bLen; k++) {
        const av = ba[k];
        const bv = bb[k];
        sumA += av;
        sumB += bv;
        sumA2 += av * av;
        sumB2 += bv * bv;
        obsAB += av * bv;
      }
    }
    const den = Math.sqrt(Math.max(0, totalPts * sumA2 - sumA * sumA) * Math.max(0, totalPts * sumB2 - sumB * sumB));
    const obsR = den > 1e-12 ? (totalPts * obsAB - sumA * sumB) / den : 0;

    const rng = mulberry32(opts.seed);
    const perm = new Int32Array(numBlocks);
    for (let i = 0; i < numBlocks; i++) perm[i] = i;

    const randRs = new Float64Array(iters);
    let greaterCount = 0;
    let sumRand = 0;

    for (let it = 0; it < iters; it++) {
      // Fisher-Yates shuffle
      for (let i = numBlocks - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = perm[i];
        perm[i] = perm[j];
        perm[j] = tmp;
      }
      let dot = 0;
      for (let bi = 0; bi < numBlocks; bi++) {
        const ba = blocksA[bi];
        const bb = blocksB[perm[bi]];
        for (let k = 0; k < bLen; k++) dot += ba[k] * bb[k];
      }
      const rRand = den > 1e-12 ? (totalPts * dot - sumA * sumB) / den : 0;
      randRs[it] = rRand;
      sumRand += rRand;
      if (obsR > rRand) greaterCount++;
    }

    const meanRandR = sumRand / iters;
    let varRand = 0;
    for (let it = 0; it < iters; it++) varRand += (randRs[it] - meanRandR) ** 2;
    const sdRandR = Math.sqrt(varRand / iters);
    const zScore = sdRandR > 1e-9 ? (obsR - meanRandR) / sdRandR : 0;

    return {
      pValue: greaterCount / iters, // Costes P-value: 1.00 = 100% of randomizations had lower r than observed
      meanRandR,
      sdRandR,
      zScore,
      iterations: iters,
      observedBlockR: obsR,
    };
  }

  /**
   * Compute 2D Cytofluorogram density grid (bins x bins) for plotting Channel A vs Channel B.
   */
  function computeCytofluorogram(aArr, bArr, bins) {
    const B = bins || 64;
    const grid = new Uint32Array(B * B);
    const n = aArr.length;
    if (n === 0) return { bins: B, grid, maxBin: 0, maxA: 1, maxB: 1 };

    let maxA = 1;
    let maxB = 1;
    for (let i = 0; i < n; i++) {
      if (aArr[i] > maxA) maxA = aArr[i];
      if (bArr[i] > maxB) maxB = bArr[i];
    }

    const sA = (B - 1) / maxA;
    const sB = (B - 1) / maxB;
    let maxBin = 0;
    for (let i = 0; i < n; i++) {
      const ix = Math.min(B - 1, Math.max(0, Math.floor(aArr[i] * sA)));
      const iy = Math.min(B - 1, Math.max(0, Math.floor(bArr[i] * sB)));
      const idx = iy * B + ix;
      grid[idx]++;
      if (grid[idx] > maxBin) maxBin = grid[idx];
    }

    return { bins: B, grid, maxBin, maxA, maxB };
  }

  /**
   * Estimate robust extracellular background median for each channel (compartmentMap === 0).
   */
  function estimateBackground(arr, compartmentMap, validMask) {
    const vals = [];
    const step = Math.max(1, Math.floor(arr.length / 25000));
    for (let i = 0; i < arr.length; i += step) {
      if (validMask && !validMask[i]) continue;
      if (compartmentMap[i] === 0) vals.push(arr[i]);
    }
    if (vals.length < 20) {
      // Fallback to 10th percentile of entire valid image if cells are 100% confluent
      for (let i = 0; i < arr.length; i += step) {
        if (validMask && !validMask[i]) continue;
        vals.push(arr[i]);
      }
      vals.sort((a, b) => a - b);
      return vals.length ? vals[Math.floor(vals.length * 0.1)] : 0;
    }
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.5)];
  }

  /**
   * Run complete FOV + Regional + Single-Cell colocalization and subcellular partitioning analysis.
   *
   * @param {Object} workChannels - { hoechst, poi, cellmask, cy7 } Float32Arrays on segmentation working grid
   * @param {Object} seg - Output of Segmentation.segmentMembranes
   * @param {Object} options - { channelA: 'poi', channelB: 'cy7', roiMode: 'membrane' | 'cells' | 'cytoplasm' | 'nucleus', subtractBackground: true, excludedCellIds: Set, costasIterations: 50, umPerPixel: 0.069 }
   */
  function analyzeColocalization(workChannels, seg, options) {
    const opts = Object.assign(
      {
        channelA: 'poi',
        channelB: 'cy7',
        roiMode: 'cells', // 'cells' | 'membrane' | 'cytoplasm' | 'nucleus'
        subtractBackground: true,
        excludedCellIds: new Set(),
        costesIterations: 50,
        umPerPixel: 0.069,
      },
      options || {}
    );

    const w = seg.workWidth;
    const h = seg.workHeight;
    const N = w * h;
    const rawA = workChannels[opts.channelA];
    const rawB = workChannels[opts.channelB];
    const rawPoi = workChannels.poi || rawA;
    const rawCy7 = workChannels.cy7 || rawB;
    const rawCm = workChannels.cellmask || null;
    const rawHoe = workChannels.hoechst || null;

    if (!rawA || !rawB) {
      throw new Error(`Missing required channels for colocalization (${opts.channelA}, ${opts.channelB}).`);
    }

    // Background estimation (strictly recorded and optional subtraction)
    const bg = {
      hoechst: rawHoe ? estimateBackground(rawHoe, seg.compartmentMap, seg.validMask) : 0,
      poi: rawPoi ? estimateBackground(rawPoi, seg.compartmentMap, seg.validMask) : 0,
      cellmask: rawCm ? estimateBackground(rawCm, seg.compartmentMap, seg.validMask) : 0,
      cy7: rawCy7 ? estimateBackground(rawCy7, seg.compartmentMap, seg.validMask) : 0,
    };

    const bgA = opts.subtractBackground ? bg[opts.channelA] || 0 : 0;
    const bgB = opts.subtractBackground ? bg[opts.channelB] || 0 : 0;
    const bgPoi = opts.subtractBackground ? bg.poi : 0;
    const bgCy7 = opts.subtractBackground ? bg.cy7 : 0;

    // Build adjusted working arrays without ever mutating raw inputs
    const adjA = new Float32Array(N);
    const adjB = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      adjA[i] = Math.max(0, rawA[i] - bgA);
      adjB[i] = Math.max(0, rawB[i] - bgB);
    }

    const excluded = opts.excludedCellIds instanceof Set ? opts.excludedCellIds : new Set(opts.excludedCellIds || []);

    // Helper to extract paired arrays for any ROI predicate
    function evaluateRegion(predicateMask, runShuffle) {
      let count = 0;
      for (let i = 0; i < N; i++) if (predicateMask[i]) count++;
      const aArr = new Float32Array(count);
      const bArr = new Float32Array(count);
      let k = 0;
      for (let i = 0; i < N; i++) {
        if (predicateMask[i]) {
          aArr[k] = adjA[i];
          bArr[k] = adjB[i];
          k++;
        }
      }
      const pair = computePairStats(aArr, bArr);
      const spearmanRho = computeSpearmanRho(aArr, bArr);
      const costes = computeCostesThresholds(aArr, bArr);
      const shuffle = runShuffle
        ? computeCostesPValue(adjA, adjB, predicateMask, w, h, { blockSize: 4, iterations: opts.costesIterations, seed: 1337 })
        : null;
      const cytofluorogram = runShuffle ? computeCytofluorogram(aArr, bArr, 64) : null;

      return {
        pixelCount: count,
        meanA: pair.meanA,
        meanB: pair.meanB,
        pearsonR: pair.pearsonR,
        spearmanRho,
        overlapR: pair.overlapR,
        liICQ: pair.liICQ,
        slope: pair.slope,
        intercept: pair.intercept,
        ...costes,
        costesShuffle: shuffle,
        cytofluorogram,
      };
    }

    // Build compartment ROI masks (respecting excludedCellIds & validMask)
    const cellsMask = new Uint8Array(N);
    const memRoiMask = new Uint8Array(N);
    const cytoRoiMask = new Uint8Array(N);
    const nucRoiMask = new Uint8Array(N);

    for (let i = 0; i < N; i++) {
      if (seg.validMask && !seg.validMask[i]) continue;
      const cid = seg.cellLabels[i];
      if (cid <= 0 || excluded.has(cid)) continue;
      const comp = seg.compartmentMap[i];
      if (comp > 0) cellsMask[i] = 1;
      if (comp === 3) memRoiMask[i] = 1;
      else if (comp === 2) cytoRoiMask[i] = 1;
      else if (comp === 1) nucRoiMask[i] = 1;
    }

    const activeMask =
      opts.roiMode === 'membrane'
        ? memRoiMask
        : opts.roiMode === 'cytoplasm'
        ? cytoRoiMask
        : opts.roiMode === 'nucleus'
        ? nucRoiMask
        : cellsMask;

    const activeRoi = evaluateRegion(activeMask, true);
    const regions = {
      cells: opts.roiMode === 'cells' ? activeRoi : evaluateRegion(cellsMask, false),
      membrane: opts.roiMode === 'membrane' ? activeRoi : evaluateRegion(memRoiMask, false),
      cytoplasm: opts.roiMode === 'cytoplasm' ? activeRoi : evaluateRegion(cytoRoiMask, false),
      nucleus: opts.roiMode === 'nucleus' ? activeRoi : evaluateRegion(nucRoiMask, false),
    };

    // Per-Cell Single-Cell Analysis (both Colocalization AND Subcellular POI Partitioning!)
    const maxCid = seg.cells.reduce((m, c) => Math.max(m, c.id), 0);
    const cellA = Array.from({ length: maxCid + 1 }, () => []);
    const cellB = Array.from({ length: maxCid + 1 }, () => []);
    const cellMemA = Array.from({ length: maxCid + 1 }, () => []);
    const cellMemB = Array.from({ length: maxCid + 1 }, () => []);

    const acc = Array.from({ length: maxCid + 1 }, () => ({
      memPx: 0,
      cytoPx: 0,
      nucPx: 0,
      poiMemSum: 0,
      poiCytoSum: 0,
      poiNucSum: 0,
      poiMemPosPx: 0,
      cy7MemSum: 0,
      cy7CytoSum: 0,
      cmMemSum: 0,
      cmCytoSum: 0,
      hoeNucSum: 0,
    }));

    const poiPosThresh = Math.max(2, activeRoi.costesTA * 0.65);

    for (let i = 0; i < N; i++) {
      if (seg.validMask && !seg.validMask[i]) continue;
      const cid = seg.cellLabels[i];
      if (cid <= 0 || cid > maxCid) continue;
      const comp = seg.compartmentMap[i];
      if (comp <= 0) continue;

      const a = adjA[i];
      const b = adjB[i];
      const poiVal = Math.max(0, rawPoi[i] - bgPoi);
      const cy7Val = Math.max(0, rawCy7[i] - bgCy7);
      const st = acc[cid];

      cellA[cid].push(a);
      cellB[cid].push(b);

      if (comp === 3) {
        st.memPx++;
        st.poiMemSum += poiVal;
        if (poiVal >= poiPosThresh) st.poiMemPosPx++;
        st.cy7MemSum += cy7Val;
        if (rawCm) st.cmMemSum += Math.max(0, rawCm[i] - (opts.subtractBackground ? bg.cellmask : 0));
        cellMemA[cid].push(a);
        cellMemB[cid].push(b);
      } else if (comp === 2) {
        st.cytoPx++;
        st.poiCytoSum += poiVal;
        st.cy7CytoSum += cy7Val;
        if (rawCm) st.cmCytoSum += Math.max(0, rawCm[i] - (opts.subtractBackground ? bg.cellmask : 0));
      } else if (comp === 1) {
        st.nucPx++;
        st.poiNucSum += poiVal;
        if (rawHoe) st.hoeNucSum += Math.max(0, rawHoe[i] - (opts.subtractBackground ? bg.hoechst : 0));
      }
    }

    const um2PerPx = opts.umPerPixel * opts.umPerPixel;
    const perCell = seg.cells.map((cell) => {
      const cid = cell.id;
      const st = acc[cid];
      const isExcluded = excluded.has(cid);
      const aArr = Float32Array.from(cellA[cid]);
      const bArr = Float32Array.from(cellB[cid]);
      const cellPair = computePairStats(aArr, bArr);
      const cellCostes = computeCostesThresholds(aArr, bArr);

      const memPair =
        cellMemA[cid].length >= 5
          ? computePairStats(Float32Array.from(cellMemA[cid]), Float32Array.from(cellMemB[cid]))
          : { pearsonR: 0, liICQ: 0 };

      const poiTotalInt = st.poiMemSum + st.poiCytoSum + st.poiNucSum;
      const poiMemMean = st.memPx > 0 ? st.poiMemSum / st.memPx : 0;
      const poiCytoMean = st.cytoPx > 0 ? st.poiCytoSum / st.cytoPx : 0;
      const poiNucMean = st.nucPx > 0 ? st.poiNucSum / st.nucPx : 0;
      const poiCellMean = st.memPx + st.cytoPx + st.nucPx > 0 ? poiTotalInt / (st.memPx + st.cytoPx + st.nucPx) : 0;

      const poiMemFracPct = poiTotalInt > 1e-6 ? (100 * st.poiMemSum) / poiTotalInt : 0;
      const poiCytoFracPct = poiTotalInt > 1e-6 ? (100 * st.poiCytoSum) / poiTotalInt : 0;
      const poiNucFracPct = poiTotalInt > 1e-6 ? (100 * st.poiNucSum) / poiTotalInt : 0;
      const mli = poiCytoMean > 0.05 ? poiMemMean / poiCytoMean : poiMemMean > 0 ? 10 : 0;
      const internalInt = st.poiCytoSum + st.poiNucSum;
      const memToInternalRatio = internalInt > 1e-6 ? st.poiMemSum / internalInt : 0;

      return {
        id: cid,
        excluded: isExcluded,
        centroidX: cell.centroidX,
        centroidY: cell.centroidY,
        areaUm2: cell.areaPx * um2PerPx,
        membraneAreaUm2: cell.membraneAreaPx * um2PerPx,
        cytoplasmAreaUm2: cell.cytoplasmAreaPx * um2PerPx,
        nucleusAreaUm2: cell.nucleusAreaPx * um2PerPx,
        nucleiCount: cell.nucleiCount,
        touchesBorder: cell.touchesBorder,
        cy7Enrichment: cell.cy7Enrichment,
        cy7SupportPct: cell.cy7SupportPct,
        cy7MemMean: st.memPx > 0 ? st.cy7MemSum / st.memPx : 0,
        cy7CytoMean: st.cytoPx > 0 ? st.cy7CytoSum / st.cytoPx : 0,
        // POI Subcellular Compartmentalization
        poiCellMean,
        poiMemMean,
        poiCytoMean,
        poiNucMean,
        poiMemFracPct,
        poiCytoFracPct,
        poiNucFracPct,
        membraneLocalizationIndex: mli,
        memToInternalRatio,
        poiMemCoveragePct: st.memPx > 0 ? (100 * st.poiMemPosPx) / st.memPx : 0,
        // Pairwise Colocalization (Channel A vs Channel B)
        pearsonR: cellPair.pearsonR,
        membranePearsonR: memPair.pearsonR,
        overlapR: cellPair.overlapR,
        liICQ: cellPair.liICQ,
        tM1: cellCostes.tM1,
        tM2: cellCostes.tM2,
        costesTA: cellCostes.costesTA,
        costesTB: cellCostes.costesTB,
      };
    });

    // Aggregate summary across included cells
    const includedCells = perCell.filter((c) => !c.excluded);
    const meanOf = (fn) => (includedCells.length ? includedCells.reduce((s, c) => s + fn(c), 0) / includedCells.length : 0);
    const sdOf = (fn, m) =>
      includedCells.length > 1
        ? Math.sqrt(includedCells.reduce((s, c) => s + (fn(c) - m) ** 2, 0) / (includedCells.length - 1))
        : 0;

    const meanPearson = meanOf((c) => c.pearsonR);
    const meanTM1 = meanOf((c) => c.tM1);
    const meanTM2 = meanOf((c) => c.tM2);
    const meanPoiMemFrac = meanOf((c) => c.poiMemFracPct);
    const meanMLI = meanOf((c) => c.membraneLocalizationIndex);

    return {
      options: opts,
      backgrounds: bg,
      activeRoi,
      regions,
      perCell,
      summary: {
        totalCells: perCell.length,
        includedCells: includedCells.length,
        excludedCells: perCell.length - includedCells.length,
        meanCellPearsonR: meanPearson,
        sdCellPearsonR: sdOf((c) => c.pearsonR, meanPearson),
        meanCellTM1: meanTM1,
        sdCellTM1: sdOf((c) => c.tM1, meanTM1),
        meanCellTM2: meanTM2,
        sdCellTM2: sdOf((c) => c.tM2, meanTM2),
        meanPoiMemFracPct: meanPoiMemFrac,
        sdPoiMemFracPct: sdOf((c) => c.poiMemFracPct, meanPoiMemFrac),
        meanPoiCytoFracPct: meanOf((c) => c.poiCytoFracPct),
        meanPoiNucFracPct: meanOf((c) => c.poiNucFracPct),
        meanMLI,
        sdMLI: sdOf((c) => c.membraneLocalizationIndex, meanMLI),
        meanCy7Enrichment: meanOf((c) => c.cy7Enrichment),
      },
    };
  }

  /**
   * Sample a 4-channel intensity line profile + segmented membrane mask between two full-res coordinates.
   */
  function extractLineProfile(fullChannels, seg, x0, y0, x1, y1, umPerPixel) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const distPx = Math.hypot(dx, dy);
    const steps = Math.max(2, Math.min(400, Math.round(distPx)));
    const W = seg.fullWidth;
    const H = seg.fullHeight;
    const w = seg.workWidth;
    const h = seg.workHeight;
    const wf = seg.workFactor;
    const cal = umPerPixel || 0.069;

    const points = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const fx = Math.min(W - 1, Math.max(0, Math.round(x0 + dx * t)));
      const fy = Math.min(H - 1, Math.max(0, Math.round(y0 + dy * t)));
      const fi = fy * W + fx;

      const wx = Math.min(w - 1, Math.max(0, Math.floor(fx / wf)));
      const wy = Math.min(h - 1, Math.max(0, Math.floor(fy / wf)));
      const wi = wy * w + wx;

      points.push({
        distPx: t * distPx,
        distUm: t * distPx * cal,
        hoechst: fullChannels.hoechst ? fullChannels.hoechst[fi] : 0,
        poi: fullChannels.poi ? fullChannels.poi[fi] : 0,
        cellmask: fullChannels.cellmask ? fullChannels.cellmask[fi] : 0,
        cy7: fullChannels.cy7 ? fullChannels.cy7[fi] : 0,
        cy7Ridge: seg.cy7RidgeNorm ? seg.cy7RidgeNorm[wi] : 0,
        isMembrane: seg.compartmentMap[wi] === 3 ? 1 : 0,
        compartment: seg.compartmentMap[wi],
      });
    }
    return { x0, y0, x1, y1, lengthPx: distPx, lengthUm: distPx * cal, points };
  }

  return {
    computePairStats,
    computeSpearmanRho,
    computeCostesThresholds,
    computeCostesPValue,
    computeCytofluorogram,
    estimateBackground,
    analyzeColocalization,
    extractLineProfile,
  };
});
