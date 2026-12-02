/**
 * CrystalPlate — Crystal Violet Optical Extraction, Segmentation & Colony Quantification Engine
 *
 * Implements:
 *  - Crystal Violet Spectral Unmixing (Beer–Lambert 590 nm violet projection rejecting gray shadows)
 *  - Green Channel OD (590 nm), Grayscale OD, and Inverted Darkfield modes
 *  - Adaptive Hybrid / Per-Well / Blank-Well / Plate-Global background normalization
 *    (protects 100% confluent dark wells from self-normalizing to zero)
 *  - Plate-pooled Otsu, Triangle (Zack), Adaptive Local (integral image), and Manual OD thresholding
 *  - Connected-component labeling with physical mm² area filtering
 *  - Distance-transform watershed splitting for touching/overlapping clonogenic colonies
 *  - Whole-well ColonyArea metrics (% Area, Intensity %, Mean OD, Integrated OD) + colony metrics
 */
(function (root) {
  'use strict';

  const DEFAULT_PARAMS = {
    opticalMode: 'cv-spectral', // 'cv-spectral' | 'green-od' | 'gray-od' | 'darkfield'
    bgMode: 'adaptive-hybrid', // 'adaptive-hybrid' | 'per-well' | 'blank-wells' | 'plate-global'
    thresholdMethod: 'otsu', // 'otsu' | 'triangle' | 'adaptive' | 'manual'
    manualThreshold: 0.14,
    thresholdOffset: 0.0, // fine-tune offset applied to auto thresholds (-0.25..+0.25)
    adaptiveBlockRadius: 24,
    minColonyAreaMm2: 0.25,
    maxColonyAreaMm2: 0, // 0 = no upper limit (allows confluent sheets)
    despeckle: true,
    splitColonies: true,
    watershedSensitivity: 5, // 1 (conservative) .. 10 (aggressive)
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function quantileFromSorted(sorted, q) {
    if (!sorted.length) return 0;
    const pos = clamp(q, 0, 1) * (sorted.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(sorted.length - 1, lo + 1);
    const frac = pos - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  }

  /**
   * Computes pixel-level optical density / stain signal given RGB and background reference RGB.
   */
  function pixelSignal(r, g, b, bgR, bgG, bgB, opticalMode) {
    const eps = 0.004;
    if (opticalMode === 'darkfield') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const bgL = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
      const denom = Math.max(15, 255 - bgL);
      return Math.max(0, (lum - bgL) / denom) * 1.4;
    }

    if (opticalMode === 'gray-od') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const bgL = Math.max(10, 0.299 * bgR + 0.587 * bgG + 0.114 * bgB);
      const ratio = clamp(lum / bgL, eps, 1.0);
      return Math.max(0, -Math.log10(ratio));
    }

    if (opticalMode === 'green-od') {
      const ratioG = clamp(g / Math.max(10, bgG), eps, 1.0);
      return Math.max(0, -Math.log10(ratioG));
    }

    // Default: 'cv-spectral' — Beer–Lambert Crystal Violet spectral projection.
    // Crystal violet absorbs strongly at ~590 nm (Green) and moderately in Red, weakly in Blue.
    // Linear combination w = [0.10, 1.38, -1.05] is strictly linear in dye concentration:
    //   w · v_CV ≈ 1.00  while  w · v_gray ≈ 0.43 (cuts neutral rim shadows by >55%).
    const odR = Math.max(0, -Math.log10(clamp(r / Math.max(10, bgR), eps, 1.0)));
    const odG = Math.max(0, -Math.log10(clamp(g / Math.max(10, bgG), eps, 1.0)));
    const odB = Math.max(0, -Math.log10(clamp(b / Math.max(10, bgB), eps, 1.0)));
    const projected = 0.1 * odR + 1.38 * odG - 1.05 * odB;
    // Blend safety floor for ultra-dense black-violet cores where all RGB channels saturate low
    const denseFloor = Math.min(odR, odG, odB) > 0.75 ? odG * 0.85 : 0;
    return Math.max(0, projected, denseFloor);
  }

  /**
   * Estimates bright (or dark for darkfield) background RGB inside a circular well ROI.
   */
  function estimateWellBackgroundRGB(rgba, width, height, well, isDarkfield) {
    const r = well.innerRadius;
    const x0 = Math.max(0, Math.floor(well.cx - r));
    const x1 = Math.min(width - 1, Math.ceil(well.cx + r));
    const y0 = Math.max(0, Math.floor(well.cy - r));
    const y1 = Math.min(height - 1, Math.ceil(well.cy + r));
    const r2 = r * r;

    // Sample up to ~3000 pixels per well for fast deterministic quantile estimation
    const span = Math.max(1, x1 - x0 + 1);
    const step = Math.max(1, Math.floor(Math.sqrt((span * span) / 3000)));
    const samples = [];

    for (let y = y0; y <= y1; y += step) {
      const dy = y - well.cy;
      const dy2 = dy * dy;
      const rowOff = y * width;
      for (let x = x0; x <= x1; x += step) {
        const dx = x - well.cx;
        if (dx * dx + dy2 > r2) continue;
        const idx = (rowOff + x) * 4;
        const rv = rgba[idx];
        const gv = rgba[idx + 1];
        const bv = rgba[idx + 2];
        const lum = 0.299 * rv + 0.587 * gv + 0.114 * bv;
        samples.push({ lum, r: rv, g: gv, b: bv });
      }
    }

    if (!samples.length) {
      return { r: 235, g: 235, b: 235, lum: 235, p50Lum: 235 };
    }

    samples.sort((a, b) => a.lum - b.lum);
    const qIdx = isDarkfield
      ? Math.floor(samples.length * 0.1)
      : Math.min(samples.length - 1, Math.floor(samples.length * 0.92));

    // Average a small window around the quantile to reduce single-pixel noise
    const winLo = Math.max(0, qIdx - 6);
    const winHi = Math.min(samples.length - 1, qIdx + 6);
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let cnt = 0;
    for (let i = winLo; i <= winHi; i++) {
      sr += samples[i].r;
      sg += samples[i].g;
      sb += samples[i].b;
      cnt++;
    }
    const bgR = sr / cnt;
    const bgG = sg / cnt;
    const bgB = sb / cnt;
    const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
    const p50Lum = samples[Math.floor(samples.length * 0.5)].lum;

    return { r: bgR, g: bgG, b: bgB, lum: bgLum, p50Lum };
  }

  /**
   * Computes Otsu threshold from a 256-bin histogram covering [0, maxVal].
   */
  function computeOtsuThreshold(hist, totalCount, maxVal) {
    if (totalCount <= 0) return 0.12;
    let sumAll = 0;
    for (let i = 0; i < hist.length; i++) {
      sumAll += i * hist[i];
    }

    let sumB = 0;
    let wB = 0;
    let maxVar = -1;
    let bestBin = Math.floor(hist.length * 0.12);

    for (let i = 0; i < hist.length; i++) {
      wB += hist[i];
      if (wB === 0) continue;
      const wF = totalCount - wB;
      if (wF === 0) break;
      sumB += i * hist[i];
      const mB = sumB / wB;
      const mF = (sumAll - sumB) / wF;
      const diff = mB - mF;
      const betweenVar = wB * wF * diff * diff;
      if (betweenVar > maxVar) {
        maxVar = betweenVar;
        bestBin = i;
      }
    }

    return ((bestBin + 0.5) / hist.length) * maxVal;
  }

  /**
   * Computes Triangle (Zack) threshold on a 256-bin histogram (ideal for sparse colonies).
   */
  function computeTriangleThreshold(hist, maxVal) {
    const n = hist.length;
    let peakIdx = 0;
    let peakVal = -1;
    let lastNonZero = n - 1;

    for (let i = 0; i < n; i++) {
      if (hist[i] > peakVal) {
        peakVal = hist[i];
        peakIdx = i;
      }
      if (hist[i] > 0) lastNonZero = i;
    }

    if (peakVal <= 0 || lastNonZero <= peakIdx + 2) return 0.12;

    // Line from (peakIdx, peakVal) to (lastNonZero, hist[lastNonZero])
    const x1 = peakIdx;
    const y1 = peakVal;
    const x2 = lastNonZero;
    const y2 = hist[lastNonZero];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const norm = Math.hypot(dx, dy) || 1;

    let maxDist = -1;
    let bestBin = peakIdx + 1;
    for (let i = peakIdx + 1; i < lastNonZero; i++) {
      const dist = Math.abs(dy * (i - x1) - dx * (hist[i] - y1)) / norm;
      if (dist > maxDist) {
        maxDist = dist;
        bestBin = i;
      }
    }

    return ((bestBin + 0.5) / n) * maxVal;
  }

  /**
   * Removes isolated 1-pixel noise specks and fills 1-pixel pinholes inside a well mask.
   */
  function despeckleMask(mask, roiMask, bw, bh) {
    const out = new Uint8Array(mask);
    // Pass 1: Remove isolated foreground pixels with < 2 foreground 8-neighbors
    for (let y = 1; y < bh - 1; y++) {
      const r0 = (y - 1) * bw;
      const r1 = y * bw;
      const r2 = (y + 1) * bw;
      for (let x = 1; x < bw - 1; x++) {
        const idx = r1 + x;
        if (!roiMask[idx]) {
          out[idx] = 0;
          continue;
        }
        const n =
          mask[r0 + x - 1] +
          mask[r0 + x] +
          mask[r0 + x + 1] +
          mask[r1 + x - 1] +
          mask[r1 + x + 1] +
          mask[r2 + x - 1] +
          mask[r2 + x] +
          mask[r2 + x + 1];
        if (mask[idx] === 1 && n < 2) {
          out[idx] = 0;
        } else if (mask[idx] === 0 && n >= 7) {
          out[idx] = 1;
        }
      }
    }
    return out;
  }

  /**
   * Computes a fast 2-pass Chamfer distance transform inside a binary crop (value 1 = foreground).
   */
  function chamferDistanceTransform(bin, w, h) {
    const dist = new Float32Array(w * h);
    const INF = 1e6;
    for (let i = 0; i < w * h; i++) {
      dist[i] = bin[i] ? INF : 0;
    }

    // Forward pass
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        if (dist[idx] === 0) continue;
        let d = dist[idx];
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
          d = 1;
        } else {
          const dLeft = dist[idx - 1] + 1;
          const dUp = dist[idx - w] + 1;
          const dUL = dist[idx - w - 1] + 1.414;
          const dUR = dist[idx - w + 1] + 1.414;
          if (dLeft < d) d = dLeft;
          if (dUp < d) d = dUp;
          if (dUL < d) d = dUL;
          if (dUR < d) d = dUR;
        }
        dist[idx] = d;
      }
    }

    // Backward pass
    for (let y = h - 1; y >= 0; y--) {
      const row = y * w;
      for (let x = w - 1; x >= 0; x--) {
        const idx = row + x;
        if (dist[idx] === 0) continue;
        let d = dist[idx];
        if (x < w - 1) {
          const dR = dist[idx + 1] + 1;
          if (dR < d) d = dR;
        }
        if (y < h - 1) {
          const dD = dist[idx + w] + 1;
          if (dD < d) d = dD;
          if (x > 0) {
            const dDL = dist[idx + w - 1] + 1.414;
            if (dDL < d) d = dDL;
          }
          if (x < w - 1) {
            const dDR = dist[idx + w + 1] + 1.414;
            if (dDR < d) d = dDR;
          }
        }
        dist[idx] = d;
      }
    }

    return dist;
  }

  /**
   * Attempts distance-transform watershed splitting on a connected component that may
   * represent multiple touching colonies.
   * Returns a sub-label Uint16Array over the component's local bbox (0 = outside, 1..K = split basins),
   * or null if the component is a single unified colony/sheet.
   */
  function watershedSplitComponent(compPixels, compBbox, minColonyAreaPx, sensitivity) {
    const cw = compBbox.x1 - compBbox.x0 + 1;
    const ch = compBbox.y1 - compBbox.y0 + 1;
    // Pad by 1 pixel on all sides so boundary pixels have distance = 1
    const pw = cw + 2;
    const ph = ch + 2;
    const bin = new Uint8Array(pw * ph);

    for (let i = 0; i < compPixels.length; i++) {
      const lx = compPixels[i].x - compBbox.x0 + 1;
      const ly = compPixels[i].y - compBbox.y0 + 1;
      bin[ly * pw + lx] = 1;
    }

    const rawDist = chamferDistanceTransform(bin, pw, ph);

    // 3x3 smoothing to suppress micro-plateaus in distance field
    const dist = new Float32Array(pw * ph);
    let maxDist = 0;
    for (let y = 1; y < ph - 1; y++) {
      const r0 = (y - 1) * pw;
      const r1 = y * pw;
      const r2 = (y + 1) * pw;
      for (let x = 1; x < pw - 1; x++) {
        const idx = r1 + x;
        if (!bin[idx]) continue;
        const v =
          (rawDist[r0 + x - 1] +
            rawDist[r0 + x] +
            rawDist[r0 + x + 1] +
            rawDist[r1 + x - 1] +
            2 * rawDist[idx] +
            rawDist[r1 + x + 1] +
            rawDist[r2 + x - 1] +
            rawDist[r2 + x] +
            rawDist[r2 + x + 1]) /
          10;
        dist[idx] = v;
        if (v > maxDist) maxDist = v;
      }
    }

    const minRad = Math.max(1.8, Math.sqrt(minColonyAreaPx / Math.PI) * 0.72);
    if (maxDist < minRad * 1.15) return null;

    // Higher sensitivity => smaller peak separation & slightly lower prominence requirement
    const sens = clamp(sensitivity || 5, 1, 10);
    const minPeakSep = Math.max(3, minRad * (2.25 - sens * 0.13));
    const minPeakVal = Math.max(1.8, minRad * (1.15 - sens * 0.05));
    const searchR = Math.max(2, Math.min(5, Math.round(minPeakSep * 0.45)));

    // Find local maxima in distance transform
    const candidates = [];
    for (let y = 1; y < ph - 1; y++) {
      for (let x = 1; x < pw - 1; x++) {
        const idx = y * pw + x;
        const v = dist[idx];
        if (v < minPeakVal) continue;
        let isMax = true;
        for (let dy = -searchR; dy <= searchR && isMax; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= ph) continue;
          const rowOff = ny * pw;
          for (let dx = -searchR; dx <= searchR; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= pw) continue;
            const nv = dist[rowOff + nx];
            if (nv > v || (nv === v && (ny < y || (ny === y && nx < x)))) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) {
          candidates.push({ x, y, v, idx });
        }
      }
    }

    if (candidates.length < 2) return null;

    // Non-maximum suppression: keep strongest peaks separated by minPeakSep
    candidates.sort((a, b) => b.v - a.v);
    const peaks = [];
    const minSep2 = minPeakSep * minPeakSep;
    for (const c of candidates) {
      let tooClose = false;
      for (const p of peaks) {
        const dx = c.x - p.x;
        const dy = c.y - p.y;
        const adaptiveSep = Math.max(minPeakSep, Math.min(c.v, p.v) * (1.35 - sens * 0.06));
        if (dx * dx + dy * dy < Math.max(minSep2, adaptiveSep * adaptiveSep)) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        peaks.push(c);
        if (peaks.length >= 64) break;
      }
    }

    if (peaks.length < 2) return null;

    // Bucketed descending-distance watershed flooding
    const numBuckets = Math.max(32, Math.min(256, Math.ceil(maxDist * 4)));
    const buckets = Array.from({ length: numBuckets + 1 }, () => []);
    const labels = new Uint16Array(pw * ph);

    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[i];
      labels[p.idx] = i + 1;
      const b = clamp(Math.floor((p.v / maxDist) * numBuckets), 0, numBuckets);
      buckets[b].push(p.idx);
    }

    const dirs = [-pw, pw, -1, 1, -pw - 1, -pw + 1, pw - 1, pw + 1];
    for (let b = numBuckets; b >= 0; b--) {
      const q = buckets[b];
      for (let head = 0; head < q.length; head++) {
        const cur = q[head];
        const lbl = labels[cur];
        for (let d = 0; d < 8; d++) {
          const nxt = cur + dirs[d];
          if (nxt < 0 || nxt >= pw * ph) continue;
          if (!bin[nxt] || labels[nxt] !== 0) continue;
          labels[nxt] = lbl;
          const nb = clamp(Math.floor((dist[nxt] / maxDist) * numBuckets), 0, numBuckets);
          if (nb >= b) {
            q.push(nxt);
          } else {
            buckets[nb].push(nxt);
          }
        }
      }
    }

    return { labels, pw, ph, peakCount: peaks.length };
  }

  /**
   * Segments & quantifies all wells on a 6-well or 12-well Crystal Violet plate.
   *
   * Returns:
   *  - thresholdUsed (number)
   *  - plateRefBg ({ r, g, b, lum })
   *  - wells: array of detailed per-well quantification records (including local bbox mask & OD map for fast canvas rendering)
   *  - colonies: flattened catalog of every detected colony across all active wells
   *  - summary: plate-wide overview metrics
   */
  function analyzePlate(imageData, wells, plateMap, calibration, userParams) {
    const params = Object.assign({}, DEFAULT_PARAMS, userParams || {});
    const { data: rgba, width, height } = imageData;
    const isDarkfield = params.opticalMode === 'darkfield';
    const wellMetaMap = plateMap || {};

    // Step 1: Estimate raw background RGB per well
    const rawBgByWell = new Map();
    const blankBgs = [];
    const activeBgs = [];

    for (const w of wells) {
      const bg = estimateWellBackgroundRGB(rgba, width, height, w, isDarkfield);
      rawBgByWell.set(w.id, bg);
      const meta = wellMetaMap[w.id] || {};
      if (meta.role === 'blank' && !meta.excluded) {
        blankBgs.push(bg);
      }
      if (!meta.excluded) {
        activeBgs.push(bg);
      }
    }

    // Plate-wide bright background reference (or dark reference for darkfield)
    let plateRefBg = { r: 238, g: 238, b: 238, lum: 238 };
    if (blankBgs.length > 0) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (const b of blankBgs) {
        sr += b.r;
        sg += b.g;
        sb += b.b;
      }
      const n = blankBgs.length;
      plateRefBg = {
        r: sr / n,
        g: sg / n,
        b: sb / n,
        lum: (0.299 * sr + 0.587 * sg + 0.114 * sb) / n,
      };
    } else if (activeBgs.length > 0) {
      const sorted = activeBgs.slice().sort((a, b) => (isDarkfield ? a.lum - b.lum : b.lum - a.lum));
      const topN = Math.max(1, Math.ceil(sorted.length * 0.35));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let i = 0; i < topN; i++) {
        sr += sorted[i].r;
        sg += sorted[i].g;
        sb += sorted[i].b;
      }
      plateRefBg = {
        r: sr / topN,
        g: sg / topN,
        b: sb / topN,
        lum: (0.299 * sr + 0.587 * sg + 0.114 * sb) / topN,
      };
    }

    // Step 2: Compute optical signal maps inside each well's bounding box & build plate-pooled OD histogram
    const HIST_BINS = 256;
    const HIST_MAX_OD = 1.6;
    const pooledHist = new Uint32Array(HIST_BINS);
    let pooledCount = 0;
    const wellBuffers = [];

    for (const w of wells) {
      const meta = wellMetaMap[w.id] || {};
      const ownBg = rawBgByWell.get(w.id);
      let bg = ownBg;
      let usedPlateBgFallback = false;

      if (params.bgMode === 'plate-global' || params.bgMode === 'blank-wells') {
        bg = plateRefBg;
      } else if (params.bgMode === 'adaptive-hybrid') {
        // If a well is heavily confluent (>80% dark violet), its P92 brightness drops far below
        // the plate's unstained plastic reference; protect it from self-normalizing!
        if (!isDarkfield && ownBg.lum < plateRefBg.lum * 0.84) {
          bg = plateRefBg;
          usedPlateBgFallback = true;
        } else if (isDarkfield && ownBg.lum > plateRefBg.lum + 35) {
          bg = plateRefBg;
          usedPlateBgFallback = true;
        }
      }

      const r = w.innerRadius;
      const x0 = Math.max(0, Math.floor(w.cx - r));
      const x1 = Math.min(width - 1, Math.ceil(w.cx + r));
      const y0 = Math.max(0, Math.floor(w.cy - r));
      const y1 = Math.min(height - 1, Math.ceil(w.cy + r));
      const bw = Math.max(1, x1 - x0 + 1);
      const bh = Math.max(1, y1 - y0 + 1);
      const r2 = r * r;

      const odMap = new Float32Array(bw * bh);
      const roiMask = new Uint8Array(bw * bh);
      const wellHist64 = new Uint32Array(64);
      let roiPixels = 0;
      let saturatedPixels = 0;
      let maxWellOD = 0;

      for (let y = y0; y <= y1; y++) {
        const dy = y - w.cy;
        const dy2 = dy * dy;
        const rowSrc = y * width;
        const rowDst = (y - y0) * bw;
        for (let x = x0; x <= x1; x++) {
          const dx = x - w.cx;
          if (dx * dx + dy2 > r2) continue;
          const localIdx = rowDst + (x - x0);
          roiMask[localIdx] = 1;
          roiPixels++;

          const srcIdx = (rowSrc + x) * 4;
          const rv = rgba[srcIdx];
          const gv = rgba[srcIdx + 1];
          const bv = rgba[srcIdx + 2];
          if (rv <= 3 && gv <= 3 && bv <= 3) saturatedPixels++;

          const od = pixelSignal(rv, gv, bv, bg.r, bg.g, bg.b, params.opticalMode);
          odMap[localIdx] = od;
          if (od > maxWellOD) maxWellOD = od;

          const bin64 = clamp(Math.floor((od / HIST_MAX_OD) * 64), 0, 63);
          wellHist64[bin64]++;

          if (!meta.excluded) {
            const bin256 = clamp(Math.floor((od / HIST_MAX_OD) * HIST_BINS), 0, HIST_BINS - 1);
            pooledHist[bin256]++;
            pooledCount++;
          }
        }
      }

      wellBuffers.push({
        well: w,
        meta,
        bg,
        usedPlateBgFallback,
        bbox: { x0, y0, x1, y1, bw, bh },
        odMap,
        roiMask,
        wellHist64,
        roiPixels,
        saturatedPixels,
        maxWellOD,
      });
    }

    // Step 3: Determine global / base OD threshold
    const OD_FLOOR = 0.045;
    let baseThreshold = params.manualThreshold;
    if (params.thresholdMethod === 'otsu') {
      const otsu = computeOtsuThreshold(pooledHist, pooledCount, HIST_MAX_OD);
      baseThreshold = Math.max(OD_FLOOR, otsu);
    } else if (params.thresholdMethod === 'triangle') {
      const tri = computeTriangleThreshold(pooledHist, HIST_MAX_OD);
      baseThreshold = Math.max(OD_FLOOR, tri);
    } else if (params.thresholdMethod === 'adaptive') {
      const otsu = computeOtsuThreshold(pooledHist, pooledCount, HIST_MAX_OD);
      baseThreshold = Math.max(OD_FLOOR, otsu * 0.72);
    }

    const thresholdUsed =
      params.thresholdMethod === 'manual'
        ? clamp(params.manualThreshold, 0.01, 1.5)
        : clamp(baseThreshold + (params.thresholdOffset || 0), 0.02, 1.5);

    // Step 4: Segment each well, run CCL + optional watershed colony splitting, and compute metrics
    const mm2PerPx2 = calibration && calibration.mm2PerPx2 > 0 ? calibration.mm2PerPx2 : 0.01;
    const mmPerPx = calibration && calibration.mmPerPx > 0 ? calibration.mmPerPx : 0.1;
    const minColonyAreaPx = Math.max(4, Math.round((params.minColonyAreaMm2 || 0.25) / mm2PerPx2));
    const maxColonyAreaPx =
      params.maxColonyAreaMm2 && params.maxColonyAreaMm2 > 0
        ? Math.round(params.maxColonyAreaMm2 / mm2PerPx2)
        : Infinity;

    const wellResults = [];
    const allColonies = [];
    let globalColonySeq = 1;

    for (const wb of wellBuffers) {
      const { well, meta, bg, usedPlateBgFallback, bbox, odMap, roiMask, wellHist64, roiPixels, saturatedPixels } = wb;
      const { x0, y0, bw, bh } = bbox;
      let mask = new Uint8Array(bw * bh);

      if (params.thresholdMethod === 'adaptive') {
        // Summed-area table for fast local mean OD inside the well bbox
        const rad = clamp(Math.round(params.adaptiveBlockRadius || 24), 6, 80);
        const satSum = new Float64Array((bw + 1) * (bh + 1));
        const satCnt = new Uint32Array((bw + 1) * (bh + 1));
        const stride = bw + 1;
        for (let y = 0; y < bh; y++) {
          let rowS = 0;
          let rowC = 0;
          const rIdx = y * bw;
          const dstRow = (y + 1) * stride;
          const prevRow = y * stride;
          for (let x = 0; x < bw; x++) {
            const c = roiMask[rIdx + x];
            rowC += c;
            rowS += c ? odMap[rIdx + x] : 0;
            satSum[dstRow + x + 1] = satSum[prevRow + x + 1] + rowS;
            satCnt[dstRow + x + 1] = satCnt[prevRow + x + 1] + rowC;
          }
        }

        const localOffset = Math.max(0.025, 0.065 + (params.thresholdOffset || 0));
        for (let y = 0; y < bh; y++) {
          const ly0 = Math.max(0, y - rad);
          const ly1 = Math.min(bh - 1, y + rad);
          const r0 = ly0 * stride;
          const r1 = (ly1 + 1) * stride;
          const rowIdx = y * bw;
          for (let x = 0; x < bw; x++) {
            const idx = rowIdx + x;
            if (!roiMask[idx]) continue;
            const lx0 = Math.max(0, x - rad);
            const lx1 = Math.min(bw - 1, x + rad);
            const sum = satSum[r1 + lx1 + 1] - satSum[r0 + lx1 + 1] - satSum[r1 + lx0] + satSum[r0 + lx0];
            const cnt = satCnt[r1 + lx1 + 1] - satCnt[r0 + lx1 + 1] - satCnt[r1 + lx0] + satCnt[r0 + lx0];
            const localMean = cnt > 0 ? sum / cnt : 0;
            const od = odMap[idx];
            // Foreground if clearly above global threshold OR locally darker than surrounding background above floor
            if (od >= thresholdUsed || (od >= OD_FLOOR && od >= localMean + localOffset)) {
              mask[idx] = 1;
            }
          }
        }
      } else {
        for (let i = 0; i < bw * bh; i++) {
          if (roiMask[i] && odMap[i] >= thresholdUsed) {
            mask[i] = 1;
          }
        }
      }

      if (params.despeckle) {
        mask = despeckleMask(mask, roiMask, bw, bh);
      }

      // Connected Component Labeling (8-connected BFS) + Colony Extraction
      const visited = new Uint8Array(bw * bh);
      const colonyLabelMap = new Uint16Array(bw * bh);
      const cleanedMask = new Uint8Array(bw * bh);
      const wellColonies = [];
      let localLabelId = 0;
      const queueX = new Int32Array(bw * bh);
      const queueY = new Int32Array(bw * bh);

      const dx8 = [-1, 0, 1, -1, 1, -1, 0, 1];
      const dy8 = [-1, -1, -1, 0, 0, 1, 1, 1];

      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const startIdx = y * bw + x;
          if (!mask[startIdx] || visited[startIdx]) continue;

          visited[startIdx] = 1;
          let head = 0;
          let tail = 0;
          queueX[tail] = x;
          queueY[tail] = y;
          tail++;

          const compPixels = [];
          let bx0 = x;
          let bx1 = x;
          let by0 = y;
          let by1 = y;

          while (head < tail) {
            const cx = queueX[head];
            const cy = queueY[head];
            head++;
            compPixels.push({ x: cx, y: cy });
            if (cx < bx0) bx0 = cx;
            if (cx > bx1) bx1 = cx;
            if (cy < by0) by0 = cy;
            if (cy > by1) by1 = cy;

            for (let d = 0; d < 8; d++) {
              const nx = cx + dx8[d];
              const ny = cy + dy8[d];
              if (nx < 0 || nx >= bw || ny < 0 || ny >= bh) continue;
              const nIdx = ny * bw + nx;
              if (mask[nIdx] && !visited[nIdx]) {
                visited[nIdx] = 1;
                queueX[tail] = nx;
                queueY[tail] = ny;
                tail++;
              }
            }
          }

          if (compPixels.length < minColonyAreaPx) {
            // Too small: discard noise speckle from both colony count and cleaned mask
            continue;
          }

          // Check whether to apply watershed splitting on touching colonies
          // Skip watershed on massive confluent monolayers (>38% of well area) so sheets aren't over-shattered
          const isConfluentSheet = compPixels.length > roiPixels * 0.38;
          let subGroups = null;
          let wasSplit = false;

          if (
            params.splitColonies &&
            !isConfluentSheet &&
            compPixels.length >= Math.max(18, minColonyAreaPx * 2.1)
          ) {
            const ws = watershedSplitComponent(
              compPixels,
              { x0: bx0, y0: by0, x1: bx1, y1: by1 },
              minColonyAreaPx,
              params.watershedSensitivity
            );
            if (ws && ws.peakCount >= 2) {
              const groups = new Map();
              for (let i = 0; i < compPixels.length; i++) {
                const p = compPixels[i];
                const l = ws.labels[(p.y - by0 + 1) * ws.pw + (p.x - bx0 + 1)];
                if (l > 0) {
                  if (!groups.has(l)) groups.set(l, []);
                  groups.get(l).push(p);
                }
              }
              const validGroups = Array.from(groups.values()).filter((g) => g.length >= minColonyAreaPx * 0.65);
              if (validGroups.length >= 2) {
                subGroups = validGroups;
                wasSplit = true;
              }
            }
          }

          const finalGroups = subGroups || [compPixels];
          for (const grp of finalGroups) {
            if (grp.length < minColonyAreaPx * 0.65 || grp.length > maxColonyAreaPx) {
              // Still include confluent sheets in cleanedMask for biomass/% area, even if excluded from discrete colony count
              if (grp.length > maxColonyAreaPx) {
                for (let i = 0; i < grp.length; i++) {
                  cleanedMask[grp[i].y * bw + grp[i].x] = 1;
                }
              }
              continue;
            }

            localLabelId++;
            let sumX = 0;
            let sumY = 0;
            let sumOD = 0;
            let maxOD = 0;
            let perim = 0;

            for (let i = 0; i < grp.length; i++) {
              const p = grp[i];
              const lIdx = p.y * bw + p.x;
              cleanedMask[lIdx] = 1;
              colonyLabelMap[lIdx] = localLabelId;
              sumX += p.x;
              sumY += p.y;
              const od = odMap[lIdx];
              sumOD += od;
              if (od > maxOD) maxOD = od;
            }

            // Estimate perimeter for circularity
            for (let i = 0; i < grp.length; i++) {
              const p = grp[i];
              const isEdge =
                p.x === 0 ||
                p.x === bw - 1 ||
                p.y === 0 ||
                p.y === bh - 1 ||
                colonyLabelMap[p.y * bw + (p.x - 1)] !== localLabelId ||
                colonyLabelMap[p.y * bw + (p.x + 1)] !== localLabelId ||
                colonyLabelMap[(p.y - 1) * bw + p.x] !== localLabelId ||
                colonyLabelMap[(p.y + 1) * bw + p.x] !== localLabelId;
              if (isEdge) perim++;
            }

            const areaPx = grp.length;
            const areaMm2 = areaPx * mm2PerPx2;
            const equivDiameterMm = 2 * Math.sqrt(areaMm2 / Math.PI);
            const circularity = perim > 0 ? Math.min(1, (4 * Math.PI * areaPx) / (perim * perim)) : 0;

            const colony = {
              id: globalColonySeq++,
              wellId: well.id,
              localLabel: localLabelId,
              cx: x0 + sumX / areaPx,
              cy: y0 + sumY / areaPx,
              areaPx,
              areaMm2,
              equivDiameterMm,
              meanOD: sumOD / areaPx,
              integratedOD: sumOD,
              maxOD,
              circularity,
              wasSplit,
              isConfluentSheet,
            };
            wellColonies.push(colony);
            if (!meta.excluded) {
              allColonies.push(colony);
            }
          }
        }
      }

      // Compute Whole-Well Biomass & ColonyArea Metrics over cleanedMask
      let stainedPixels = 0;
      let integratedOD = 0;
      let totalWellOD = 0;
      let absorbanceWeightedSum = 0;

      for (let i = 0; i < bw * bh; i++) {
        if (!roiMask[i]) continue;
        const od = odMap[i];
        totalWellOD += od;
        if (cleanedMask[i]) {
          stainedPixels++;
          integratedOD += od;
          // 1 - 10^(-OD) is bounded in [0, 1] (true fraction of light absorbed)
          absorbanceWeightedSum += 1 - Math.pow(10, -od);
        }
      }

      const areaPct = roiPixels > 0 ? (stainedPixels / roiPixels) * 100 : 0;
      const meanStainedOD = stainedPixels > 0 ? integratedOD / stainedPixels : 0;
      const meanWellOD = roiPixels > 0 ? integratedOD / roiPixels : 0;
      const totalUnmaskedMeanOD = roiPixels > 0 ? totalWellOD / roiPixels : 0;
      const colonyIntensityPct = roiPixels > 0 ? (absorbanceWeightedSum / roiPixels) * 100 : 0;
      const stainedAreaMm2 = stainedPixels * mm2PerPx2;

      // Colony size summary
      const colAreas = wellColonies.map((c) => c.areaMm2);
      const colDiams = wellColonies.map((c) => c.equivDiameterMm).sort((a, b) => a - b);
      const meanColonyAreaMm2 = colAreas.length
        ? colAreas.reduce((a, b) => a + b, 0) / colAreas.length
        : 0;
      const medianColonyDiameterMm = colDiams.length ? quantileFromSorted(colDiams, 0.5) : 0;

      // QC Flags
      const qcFlags = [];
      if (meta.excluded) qcFlags.push('Excluded');
      if (usedPlateBgFallback) qcFlags.push('Confluent Bg-Protect');
      if (areaPct >= 88) qcFlags.push('High Confluency');
      if (areaPct < 0.3 && meta.role !== 'blank') qcFlags.push('Minimal/No Stain');
      if (roiPixels > 0 && saturatedPixels / roiPixels > 0.05) qcFlags.push('Dark Saturation');

      wellResults.push({
        id: well.id,
        row: well.row,
        col: well.col,
        cx: well.cx,
        cy: well.cy,
        outerRadius: well.outerRadius,
        innerRadius: well.innerRadius,
        role: meta.role || 'treatment',
        condition: meta.condition || well.id,
        dose: meta.dose != null && meta.dose !== '' ? Number(meta.dose) : null,
        doseUnit: meta.doseUnit || '',
        cellsSeeded: meta.cellsSeeded != null && meta.cellsSeeded !== '' ? Number(meta.cellsSeeded) : null,
        excluded: Boolean(meta.excluded),
        roiPixels,
        stainedPixels,
        areaPct,
        stainedAreaMm2,
        colonyIntensityPct,
        meanStainedOD,
        meanWellOD,
        totalUnmaskedMeanOD,
        integratedOD,
        colonyCount: wellColonies.length,
        meanColonyAreaMm2,
        medianColonyDiameterMm,
        colonies: wellColonies,
        bgRGB: { r: Math.round(bg.r), g: Math.round(bg.g), b: Math.round(bg.b) },
        usedPlateBgFallback,
        qcFlags,
        // Compact per-well spatial buffers for fast live canvas overlay & single-well inspector
        bbox,
        mask: cleanedMask,
        colonyLabelMap,
        odMap,
        roiMask,
        odHist64: wellHist64,
        histMaxOD: HIST_MAX_OD,
      });
    }

    // Plate-wide summary
    const includedWells = wellResults.filter((w) => !w.excluded && w.role !== 'blank');
    const meanAreaPct = includedWells.length
      ? includedWells.reduce((a, w) => a + w.areaPct, 0) / includedWells.length
      : 0;
    const totalColonies = includedWells.reduce((a, w) => a + w.colonyCount, 0);

    return {
      params,
      thresholdUsed,
      plateRefBg,
      mmPerPx,
      mm2PerPx2,
      minColonyAreaPx,
      wells: wellResults,
      colonies: allColonies,
      summary: {
        totalWells: wellResults.length,
        includedWells: includedWells.length,
        blankWells: wellResults.filter((w) => !w.excluded && w.role === 'blank').length,
        excludedWells: wellResults.filter((w) => w.excluded).length,
        meanAreaPct,
        totalColonies,
      },
    };
  }

  const api = {
    DEFAULT_PARAMS,
    pixelSignal,
    estimateWellBackgroundRGB,
    computeOtsuThreshold,
    computeTriangleThreshold,
    chamferDistanceTransform,
    analyzePlate,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.CVEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
