/**
 * BlotQuant — Core Western Blot Auto-Detection, Background Subtraction,
 * Densitometry Quantification, MW Calibration, and Statistical Engine
 *
 * Dual browser (window.BlotQuant.BlotEngine) and Node.js (module.exports) module.
 */
(function (root) {
  'use strict';

  const ROW_PALETTE = [
    '#0f766e',
    '#2563eb',
    '#d97706',
    '#dc2626',
    '#0891b2',
    '#65a30d',
    '#b45309',
    '#4f46e5',
  ];

  const DEFAULT_PARAMS = {
    bgMethod: 'rolling-ball', // 'rolling-ball' | 'local-flanking' | 'valley-envelope' | 'manual-roi'
    quantMode: 'linear', // 'linear' | 'od'
    rollingBallRadius: 34, // pixels (half-width of morphological opening structuring element)
    flankingMargin: 6, // pixels above & below band for local-flanking background
    flankingGap: 2, // pixels separating band edge from flanking strip
    smoothSigma: 1.6, // Gaussian sigma for 1D profile smoothing during peak finding
    snrThreshold: 3.5, // minimum peak height above baseline in multiples of noise sigma
    minPeakPct: 0.04, // minimum peak height as fraction of strongest peak across blot
    minProminencePct: 0.03, // minimum topographic prominence fraction
    minBandHeight: 5, // minimum vertical band height in pixels
    maxBandHeight: 72, // maximum single band height in pixels
    minBandSeparation: 8, // minimum vertical separation between peak centers in pixels
    laneCountMode: 'auto', // 'auto' | 'manual'
    manualLaneCount: 8,
    laneWidthRatio: 0.78, // fraction of inter-lane pitch used for lane integration width
    profileInnerWidth: 0.82, // central fraction of lane width averaged for 1D profile
    rowAlignTolerancePct: 0.055, // max vertical drift (fraction of ROI height) to group into same target row
  };

  const LADDER_PRESETS = {
    'biorad-dual-color': {
      name: 'Bio-Rad Precision Plus Dual Color',
      kda: [250, 150, 100, 75, 50, 37, 25, 20, 15, 10],
    },
    'thermo-pageruler-plus': {
      name: 'Thermo PageRuler Plus Prestained',
      kda: [250, 130, 100, 70, 55, 35, 25, 15, 10],
    },
    'thermo-seeblue-plus2': {
      name: 'Invitrogen SeeBlue Plus2',
      kda: [198, 98, 62, 49, 38, 28, 17, 14, 6],
    },
    'neb-broad-range': {
      name: 'NEB Color Prestained Broad Range',
      kda: [250, 180, 130, 95, 72, 55, 43, 34, 26, 17, 10],
    },
  };

  /* -------------------- Math & Signal Helpers -------------------- */

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function medianOfArray(arr) {
    if (!arr || !arr.length) return 0;
    const copy = Array.from(arr).sort((a, b) => a - b);
    const mid = copy.length >> 1;
    return copy.length % 2 === 1 ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid]);
  }

  function quantileOfArray(arr, q) {
    if (!arr || !arr.length) return 0;
    const copy = Array.from(arr).sort((a, b) => a - b);
    const idx = clamp(Math.floor(q * (copy.length - 1)), 0, copy.length - 1);
    return copy[idx];
  }

  function madNoise(arr) {
    if (!arr || arr.length < 3) return 0;
    // Donoho first-difference MAD estimator: immune to broad bands occupying most of a lane
    const diffs = new Float64Array(arr.length - 1);
    for (let i = 0; i < arr.length - 1; i++) {
      diffs[i] = Math.abs(arr[i + 1] - arr[i]);
    }
    const medDiff = medianOfArray(diffs);
    return medDiff / (0.67448975 * Math.SQRT2);
  }

  function gaussianSmooth1D(arr, sigma) {
    const n = arr.length;
    if (!n || sigma <= 0.25) return Float64Array.from(arr);
    const radius = Math.max(1, Math.ceil(sigma * 3));
    const kernel = new Float64Array(2 * radius + 1);
    let kSum = 0;
    const inv2s2 = 1 / (2 * sigma * sigma);
    for (let k = -radius; k <= radius; k++) {
      const w = Math.exp(-k * k * inv2s2);
      kernel[k + radius] = w;
      kSum += w;
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= kSum;

    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const idx = clamp(i + k, 0, n - 1);
        acc += arr[idx] * kernel[k + radius];
      }
      out[i] = acc;
    }
    return out;
  }

  /**
   * Converts raw pixel array into positive-going signal map `S(x, y)`:
   *  - dark-on-light: S = maxPossible - gray (so dark bands are positive peaks)
   *  - bright-on-dark: S = gray (so bright bands are positive peaks)
   */
  function toSignalMap(gray, polarity, maxPossible) {
    const n = gray.length;
    const signal = new Float64Array(n);
    const maxV = maxPossible || 255;
    if (polarity === 'dark-on-light') {
      for (let i = 0; i < n; i++) {
        signal[i] = maxV - gray[i];
      }
    } else {
      for (let i = 0; i < n; i++) {
        signal[i] = gray[i];
      }
    }
    return signal;
  }

  /* -------------------- 1D Baseline / Background Subtraction -------------------- */

  /**
   * Scale-invariant 1D Rolling-Ball / SNIP (Sensitive Nonlinear Iterative Peak-clipping) baseline.
   * Decreasing-window Morhac SNIP (`k = r..1`) achieves exact zero bias on linear background slopes,
   * tracks curved uneven illumination cleanly, and is 100% invariant across 8-bit, 12-bit, 14-bit,
   * and 16-bit dynamic ranges.
   */
  function computeRollingBallBaseline(profile, radius) {
    const n = profile.length;
    if (n === 0) return new Float64Array(0);
    if (n < 5) return Float64Array.from(profile);
    const r = Math.max(4, Math.min(Math.floor((n - 1) / 2), Math.round(radius || 30)));

    // Pre-smooth gently to prevent isolated single-pixel noise dips from pulling the envelope down
    const pre = gaussianSmooth1D(profile, 1.5);
    const base = Float64Array.from(pre);
    const tmp = new Float64Array(n);

    for (let k = r; k >= 1; k--) {
      for (let i = 0; i < n; i++) {
        const step = Math.min(k, i, n - 1 - i);
        if (step <= 0) {
          tmp[i] = base[i];
          continue;
        }
        const chord = 0.5 * (base[i - step] + base[i + step]);
        tmp[i] = base[i] < chord ? base[i] : chord;
      }
      base.set(tmp);
    }

    // Gentle final smoothing while staying <= pre-smoothed profile
    const smoothBase = gaussianSmooth1D(base, Math.max(1.0, Math.min(4.0, r * 0.1)));
    for (let i = 0; i < n; i++) {
      if (smoothBase[i] > pre[i]) smoothBase[i] = pre[i];
    }
    return smoothBase;
  }

  /**
   * 1D Rubber-Band / Valley Envelope Baseline (exact Lower Convex Hull over the smoothed profile).
   * Tracks sloped convex backgrounds accurately and draws straight baseline chords directly
   * from each band's left foot to its right foot (automated ImageJ Gel Analyzer straight-line tool).
   */
  function computeValleyEnvelopeBaseline(profile) {
    const n = profile.length;
    if (n === 0) return new Float64Array(0);
    if (n <= 3) return Float64Array.from(profile);

    const smooth = gaussianSmooth1D(profile, 2.0);

    // Andrew's monotone-chain lower convex hull over all (i, smooth[i]) points
    const hull = [];
    for (let i = 0; i < n; i++) {
      const p = { x: i, y: smooth[i] };
      while (hull.length >= 2) {
        const a = hull[hull.length - 2];
        const b = hull[hull.length - 1];
        const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        if (cross <= 0) hull.pop();
        else break;
      }
      hull.push(p);
    }

    const base = new Float64Array(n);
    for (let s = 0; s < hull.length - 1; s++) {
      const a = hull[s];
      const b = hull[s + 1];
      const dx = Math.max(1, b.x - a.x);
      for (let x = a.x; x <= b.x; x++) {
        const t = (x - a.x) / dx;
        base[x] = a.y + (b.y - a.y) * t;
      }
    }
    return base;
  }

  /**
   * Computes background median and noise sigma from a user-specified manual background ROI.
   */
  function computeManualBgStats(signal, width, height, bgRoi) {
    if (!bgRoi) return { median: 0, sigma: 0 };
    const x0 = clamp(Math.floor(bgRoi.x), 0, width - 1);
    const y0 = clamp(Math.floor(bgRoi.y), 0, height - 1);
    const x1 = clamp(Math.ceil(bgRoi.x + bgRoi.w), x0 + 1, width);
    const y1 = clamp(Math.ceil(bgRoi.y + bgRoi.h), y0 + 1, height);

    const vals = [];
    const stride = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 10000)));
    for (let y = y0; y < y1; y += stride) {
      const row = y * width;
      for (let x = x0; x < x1; x += stride) {
        vals.push(signal[row + x]);
      }
    }
    if (!vals.length) return { median: 0, sigma: 0 };
    const med = medianOfArray(vals);
    const absDev = vals.map((v) => Math.abs(v - med));
    const sigma = medianOfArray(absDev) / 0.67448975;
    return { median: med, sigma };
  }

  /* -------------------- Auto Lane Detection -------------------- */

  /**
   * Creates evenly distributed lanes across the analysis ROI (used in manual lane count mode or fallback).
   */
  function createUniformLanes(roi, count, widthRatio) {
    const n = Math.max(1, Math.min(36, Math.round(count || 8)));
    const ratio = clamp(widthRatio || 0.78, 0.35, 0.96);
    const pitch = roi.w / n;
    const laneW = Math.max(6, Math.round(pitch * ratio));
    const lanes = [];
    for (let i = 0; i < n; i++) {
      const cx = roi.x + (i + 0.5) * pitch;
      const x1 = Math.max(roi.x, Math.round(cx - laneW * 0.5));
      const x2 = Math.min(roi.x + roi.w, Math.round(cx + laneW * 0.5));
      lanes.push({
        id: `lane-${i + 1}`,
        index: i,
        name: `Lane ${i + 1}`,
        group: 'Sample',
        isLadder: false,
        excluded: false,
        x1,
        x2,
        centerX: (x1 + x2) * 0.5,
      });
    }
    return lanes;
  }

  /**
   * Automatically detects vertical gel lanes inside the analysis ROI.
   * Subtracts per-column baseline before integrating so horizontal illumination gradients
   * do not bias lane localization, and interpolates empty lanes if spacing is periodic.
   */
  function detectLanes(signal, width, height, roi, params) {
    const p = Object.assign({}, DEFAULT_PARAMS, params);
    const activeRoi = roi || { x: 0, y: 0, w: width, h: height };
    const x0 = clamp(Math.floor(activeRoi.x), 0, width - 1);
    const y0 = clamp(Math.floor(activeRoi.y), 0, height - 1);
    const x1 = clamp(Math.ceil(activeRoi.x + activeRoi.w), x0 + 4, width);
    const y1 = clamp(Math.ceil(activeRoi.y + activeRoi.h), y0 + 4, height);
    const rw = x1 - x0;
    const rh = y1 - y0;

    if (p.laneCountMode === 'manual') {
      return {
        lanes: createUniformLanes({ x: x0, y: y0, w: rw, h: rh }, p.manualLaneCount, p.laneWidthRatio),
        horizontalProfile: new Float64Array(rw),
      };
    }

    // Step 1: Build per-column vertical excess signal profile (background-free horizontal projection)
    const horizProfile = new Float64Array(rw);
    const colSampleStep = Math.max(1, Math.floor(rh / 240));
    const colVals = [];

    for (let dx = 0; dx < rw; dx++) {
      const x = x0 + dx;
      colVals.length = 0;
      for (let y = y0; y < y1; y += colSampleStep) {
        colVals.push(signal[y * width + x]);
      }
      // 25th percentile represents clean membrane background along this column
      const colBg = quantileOfArray(colVals, 0.25);
      // Integrate top excess above background (squared-root or linear top-excess emphasizes real bands)
      let excessSum = 0;
      for (let i = 0; i < colVals.length; i++) {
        const diff = colVals[i] - colBg;
        if (diff > 0) excessSum += diff;
      }
      horizProfile[dx] = excessSum / Math.max(1, colVals.length);
    }

    // Smooth horizontal projection
    const smoothSigma = Math.max(2.0, Math.min(9.0, rw * 0.011));
    const smoothH = gaussianSmooth1D(horizProfile, smoothSigma);

    // Subtract smooth inter-lane lower floor across columns using local sliding minimum
    // (preserves faint outer lanes in dilution series where SNIP could clip edge lanes)
    const minWin = Math.max(8, Math.round(rw * 0.09));
    const hFloorRaw = new Float64Array(rw);
    for (let i = 0; i < rw; i++) {
      const lo = Math.max(0, i - minWin);
      const hi = Math.min(rw - 1, i + minWin);
      let m = Infinity;
      for (let j = lo; j <= hi; j++) {
        if (smoothH[j] < m) m = smoothH[j];
      }
      hFloorRaw[i] = m;
    }
    const hBase = gaussianSmooth1D(hFloorRaw, Math.max(2, minWin * 0.25));
    const netH = new Float64Array(rw);
    let maxH = 0;
    for (let i = 0; i < rw; i++) {
      const v = Math.max(0, smoothH[i] - hBase[i]);
      netH[i] = v;
      if (v > maxH) maxH = v;
    }

    if (maxH <= 1e-6) {
      return {
        lanes: createUniformLanes({ x: x0, y: y0, w: rw, h: rh }, p.manualLaneCount || 6, p.laneWidthRatio),
        horizontalProfile: netH,
      };
    }

    // Step 2: Find candidate lane peaks in netH
    const minPeakHeight = maxH * 0.14;
    const minSepPx = Math.max(12, Math.round(rw / 28));
    const rawPeaks = [];

    for (let i = 2; i < rw - 2; i++) {
      if (netH[i] >= minPeakHeight && netH[i] >= netH[i - 1] && netH[i] > netH[i + 1]) {
        // Compute local topographic prominence
        let leftMin = netH[i];
        for (let l = i - 1; l >= 0; l--) {
          if (netH[l] < leftMin) leftMin = netH[l];
          if (netH[l] > netH[i]) break;
        }
        let rightMin = netH[i];
        for (let r = i + 1; r < rw; r++) {
          if (netH[r] < rightMin) rightMin = netH[r];
          if (netH[r] > netH[i]) break;
        }
        const prom = netH[i] - Math.max(leftMin, rightMin);
        if (prom >= maxH * 0.08) {
          rawPeaks.push({ x: i, val: netH[i], prom });
        }
      }
    }

    // Non-maximum suppression using prominence/value ordering
    rawPeaks.sort((a, b) => b.val - a.val);
    const kept = [];
    for (const pk of rawPeaks) {
      if (kept.every((k) => Math.abs(k.x - pk.x) >= minSepPx)) {
        kept.push(pk);
      }
    }
    kept.sort((a, b) => a.x - b.x);

    if (kept.length === 0) {
      return {
        lanes: createUniformLanes({ x: x0, y: y0, w: rw, h: rh }, 6, p.laneWidthRatio),
        horizontalProfile: netH,
      };
    }

    // Step 3: Estimate inter-lane pitch and refine suppression / interpolate empty gaps
    const diffs = [];
    for (let i = 1; i < kept.length; i++) {
      diffs.push(kept[i].x - kept[i - 1].x);
    }
    let pitch = diffs.length ? quantileOfArray(diffs, 0.4) : rw / Math.max(1, kept.length);

    // Second-pass NMS if two peaks are too close (< 0.55 * pitch)
    const merged = [];
    for (const pk of kept) {
      if (merged.length && pk.x - merged[merged.length - 1].x < pitch * 0.55) {
        if (pk.val > merged[merged.length - 1].val) {
          merged[merged.length - 1] = pk;
        }
      } else {
        merged.push(pk);
      }
    }

    // Recompute pitch after merging split peaks
    const diffs2 = [];
    for (let i = 1; i < merged.length; i++) diffs2.push(merged[i].x - merged[i - 1].x);
    if (diffs2.length) pitch = quantileOfArray(diffs2, 0.45);

    // Interpolate missing blank/knockout lanes if a gap is ~2x or ~3x pitch
    const finalCenters = [];
    for (let i = 0; i < merged.length; i++) {
      if (i > 0 && pitch > 10) {
        const gap = merged[i].x - merged[i - 1].x;
        const multiple = Math.round(gap / pitch);
        if (multiple >= 2 && multiple <= 4 && Math.abs(gap / multiple - pitch) < pitch * 0.24) {
          for (let m = 1; m < multiple; m++) {
            finalCenters.push(merged[i - 1].x + (gap * m) / multiple);
          }
        }
      }
      finalCenters.push(merged[i].x);
    }

    // Compute clean lane boundaries around each center
    const laneHalfW = Math.max(4, Math.round(pitch * clamp(p.laneWidthRatio, 0.35, 0.94) * 0.5));
    const lanes = finalCenters.map((cxRel, idx) => {
      const cx = x0 + cxRel;
      const prevBound = idx > 0 ? x0 + 0.5 * (finalCenters[idx - 1] + cxRel) : x0;
      const nextBound = idx < finalCenters.length - 1 ? x0 + 0.5 * (cxRel + finalCenters[idx + 1]) : x1;
      const lx1 = Math.max(x0, Math.round(Math.max(prevBound + 1, cx - laneHalfW)));
      const lx2 = Math.min(x1, Math.round(Math.min(nextBound - 1, cx + laneHalfW)));
      return {
        id: `lane-${idx + 1}`,
        index: idx,
        name: `Lane ${idx + 1}`,
        group: 'Sample',
        isLadder: false,
        excluded: false,
        x1: lx1,
        x2: Math.max(lx1 + 4, lx2),
        centerX: (lx1 + Math.max(lx1 + 4, lx2)) * 0.5,
      };
    });

    return { lanes, horizontalProfile: netH };
  }

  /* -------------------- Per-Lane 1D Profile & Band Detection -------------------- */

  /**
   * Computes the 1D vertical densitometry profile for a lane inside the analysis ROI.
   */
  function extractLaneProfile(signal, width, height, lane, roi, innerWidthFraction) {
    const y0 = clamp(Math.floor(roi.y), 0, height - 1);
    const y1 = clamp(Math.ceil(roi.y + roi.h), y0 + 2, height);
    const rh = y1 - y0;

    const frac = clamp(innerWidthFraction || 0.82, 0.3, 1.0);
    const fullW = Math.max(1, lane.x2 - lane.x1);
    const margin = Math.floor((fullW * (1 - frac)) * 0.5);
    const lx0 = clamp(Math.floor(lane.x1 + margin), 0, width - 1);
    const lx1 = clamp(Math.ceil(lane.x2 - margin), lx0 + 1, width);
    const span = Math.max(1, lx1 - lx0);

    const profile = new Float64Array(rh);
    for (let dy = 0; dy < rh; dy++) {
      const row = (y0 + dy) * width;
      let sum = 0;
      for (let x = lx0; x < lx1; x++) {
        sum += signal[row + x];
      }
      profile[dy] = sum / span;
    }

    return { profile, y0, y1, lx0, lx1 };
  }

  /**
   * Computes baseline for a lane profile according to the selected background method.
   * Note: for 'local-flanking', uses rolling-ball baseline for initial peak discovery,
   * while quantification uses the exact per-band top/bottom flanking strips!
   */
  function computeLaneBaseline(profile, bgMethod, params, manualBgStats) {
    const p = Object.assign({}, DEFAULT_PARAMS, params);
    if (bgMethod === 'valley-envelope') {
      return computeValleyEnvelopeBaseline(profile);
    }
    if (bgMethod === 'manual-roi' && manualBgStats) {
      const out = new Float64Array(profile.length);
      out.fill(manualBgStats.median);
      return out;
    }
    return computeRollingBallBaseline(profile, p.rollingBallRadius);
  }

  /**
   * Automatically identifies bands within a single lane's 1D vertical profile.
   * Uses adaptive noise sigma + prominence + valley-splitting for close doublets.
   */
  function detectBandsInLane(lane, profile, baseline, y0, globalMaxNet, params) {
    const p = Object.assign({}, DEFAULT_PARAMS, params);
    const n = profile.length;
    if (n < 8) return [];

    const net = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      net[i] = Math.max(0, profile[i] - baseline[i]);
    }
    const smoothNet = gaussianSmooth1D(net, p.smoothSigma);

    // Robust noise sigma on raw profile (first-difference MAD) + lower-half MAD of net
    const diffSigma = madNoise(profile);
    const sortedNet = Array.from(net).sort((a, b) => a - b);
    const lowerHalf = sortedNet.slice(0, Math.max(4, Math.floor(sortedNet.length * 0.55)));
    const lowMed = medianOfArray(lowerHalf);
    const lowMad = medianOfArray(lowerHalf.map((v) => Math.abs(v - lowMed))) / 0.67448975;
    const noiseSigma = Math.max(diffSigma, lowMad, 1e-4);

    const minHeight = Math.max(p.snrThreshold * noiseSigma, p.minPeakPct * globalMaxNet);
    const minProm = Math.max(p.snrThreshold * 0.6 * noiseSigma, p.minProminencePct * globalMaxNet);

    // Step 1: Locate local maxima with sufficient height and prominence
    const candidates = [];
    for (let i = 2; i < n - 2; i++) {
      const v = smoothNet[i];
      if (v < minHeight) continue;
      if (v >= smoothNet[i - 1] && v > smoothNet[i + 1]) {
        // Topographic prominence
        let leftMin = v;
        for (let l = i - 1; l >= 0; l--) {
          if (smoothNet[l] < leftMin) leftMin = smoothNet[l];
          if (smoothNet[l] > v) break;
        }
        let rightMin = v;
        for (let r = i + 1; r < n; r++) {
          if (smoothNet[r] < rightMin) rightMin = smoothNet[r];
          if (smoothNet[r] > v) break;
        }
        const prom = v - Math.max(leftMin, rightMin);
        if (prom >= minProm) {
          candidates.push({ yIdx: i, height: v, prom });
        }
      }
    }

    // Step 2: Enforce minimum peak separation (keep stronger peak)
    candidates.sort((a, b) => b.height - a.height);
    const peaks = [];
    for (const c of candidates) {
      if (peaks.every((pk) => Math.abs(pk.yIdx - c.yIdx) >= p.minBandSeparation)) {
        peaks.push(c);
      }
    }
    peaks.sort((a, b) => a.yIdx - b.yIdx);

    // Step 3: Determine clean top & bottom boundaries for each peak, splitting cleanly at valleys
    const maxHalf = Math.max(4, Math.round(p.maxBandHeight * 0.5));
    const bands = [];

    for (let idx = 0; idx < peaks.length; idx++) {
      const pk = peaks[idx];
      const yp = pk.yIdx;
      const hp = pk.height;
      const footThresh = Math.max(hp * 0.06, noiseSigma * 0.75);

      // Upper limit cannot cross the minimum valley between this peak and the previous peak
      let upperLimit = Math.max(0, yp - maxHalf);
      if (idx > 0) {
        let minVal = Infinity;
        let minPos = Math.floor((peaks[idx - 1].yIdx + yp) * 0.5);
        for (let j = peaks[idx - 1].yIdx + 1; j < yp; j++) {
          if (smoothNet[j] < minVal) {
            minVal = smoothNet[j];
            minPos = j;
          }
        }
        upperLimit = Math.max(upperLimit, minPos);
      }

      // Lower limit cannot cross the minimum valley between this peak and the next peak
      let lowerLimit = Math.min(n - 1, yp + maxHalf);
      if (idx < peaks.length - 1) {
        let minVal = Infinity;
        let minPos = Math.floor((yp + peaks[idx + 1].yIdx) * 0.5);
        for (let j = yp + 1; j < peaks[idx + 1].yIdx; j++) {
          if (smoothNet[j] < minVal) {
            minVal = smoothNet[j];
            minPos = j;
          }
        }
        lowerLimit = Math.min(lowerLimit, minPos);
      }

      // Walk upward to foot or local valley
      let topIdx = yp;
      for (let j = yp - 1; j >= upperLimit; j--) {
        topIdx = j;
        if (smoothNet[j] <= footThresh) break;
        // Stop at a valley turn-up if we've descended at least 20% from peak
        if (smoothNet[j] < hp * 0.8 && j > upperLimit && smoothNet[j - 1] > smoothNet[j] + noiseSigma * 0.25) {
          break;
        }
      }

      // Walk downward to foot or local valley
      let botIdx = yp;
      for (let j = yp + 1; j <= lowerLimit; j++) {
        botIdx = j;
        if (smoothNet[j] <= footThresh) break;
        if (smoothNet[j] < hp * 0.8 && j < lowerLimit && smoothNet[j + 1] > smoothNet[j] + noiseSigma * 0.25) {
          break;
        }
      }

      const hPx = botIdx - topIdx + 1;
      if (hPx < p.minBandHeight) continue;

      bands.push({
        id: `${lane.id}-b${bands.length + 1}`,
        laneId: lane.id,
        laneIndex: lane.index,
        rowId: null,
        x1: lane.x1,
        x2: lane.x2,
        y1: y0 + topIdx,
        y2: y0 + botIdx + 1,
        peakY: y0 + yp,
        manual: false,
      });
    }

    return bands;
  }

  /* -------------------- Cross-Lane Band Row Alignment -------------------- */

  /**
   * Aligns detected bands across lanes into Band Rows (representing the same target protein / MW),
   * preventing two bands from the same lane from being merged into one row (preserves doublets!).
   */
  function groupBandsIntoRows(bands, lanes, roi, params) {
    const p = Object.assign({}, DEFAULT_PARAMS, params);
    const ladderSet = new Set(lanes.filter((l) => l.isLadder || l.excluded).map((l) => l.id));
    const tolerance = Math.max(10, Math.round((roi ? roi.h : 400) * p.rowAlignTolerancePct));

    // Only cluster sample bands into target rows; ladder bands get tagged 'ladder'
    const sampleBands = bands.filter((b) => !ladderSet.has(b.laneId));
    const ladderBands = bands.filter((b) => ladderSet.has(b.laneId));
    ladderBands.forEach((b) => {
      b.rowId = 'row-ladder';
    });

    // Sort sample bands top-to-bottom by peakY / centerY
    const sorted = sampleBands.slice().sort((a, b) => {
      const cyA = a.peakY != null ? a.peakY : 0.5 * (a.y1 + a.y2);
      const cyB = b.peakY != null ? b.peakY : 0.5 * (b.y1 + b.y2);
      return cyA - cyB;
    });

    const clusters = [];
    for (const band of sorted) {
      const cy = band.peakY != null ? band.peakY : 0.5 * (band.y1 + band.y2);
      let bestCluster = null;
      let bestDist = Infinity;

      for (const cl of clusters) {
        if (cl.laneIds.has(band.laneId)) continue; // never merge doublet in same lane
        const dist = Math.abs(cy - cl.meanY);
        if (dist <= tolerance && dist < bestDist) {
          bestDist = dist;
          bestCluster = cl;
        }
      }

      if (bestCluster) {
        bestCluster.bands.push(band);
        bestCluster.laneIds.add(band.laneId);
        const n = bestCluster.bands.length;
        bestCluster.meanY = bestCluster.meanY + (cy - bestCluster.meanY) / n;
      } else {
        clusters.push({
          meanY: cy,
          bands: [band],
          laneIds: new Set([band.laneId]),
        });
      }
    }

    // Sort clusters top to bottom and assign Row IDs & clean colors
    clusters.sort((a, b) => a.meanY - b.meanY);

    const rows = clusters.map((cl, idx) => {
      const rowId = `row-${idx + 1}`;
      cl.bands.forEach((b) => {
        b.rowId = rowId;
      });
      return {
        id: rowId,
        index: idx,
        name: `Target ${idx + 1}`,
        color: ROW_PALETTE[idx % ROW_PALETTE.length],
        meanY: cl.meanY,
        isLoadingControl: false,
      };
    });

    return rows;
  }

  /* -------------------- MW Ladder Calibration -------------------- */

  /**
   * Fits log10(MW_kDa) = a + b * Rf from calibrated ladder bands and predicts MW for any Rf.
   */
  function fitMwCalibration(ladderBands, kdaValues, roi) {
    if (!ladderBands || ladderBands.length < 2 || !kdaValues || kdaValues.length < 2) {
      return null;
    }
    const sortedBands = ladderBands
      .slice()
      .sort((a, b) => (a.peakY || (a.y1 + a.y2) * 0.5) - (b.peakY || (b.y1 + b.y2) * 0.5));
    const sortedKda = kdaValues
      .filter((v) => Number.isFinite(v) && v > 0)
      .slice()
      .sort((a, b) => b - a); // High MW at top (small y / small Rf)

    const m = Math.min(sortedBands.length, sortedKda.length);
    if (m < 2) return null;

    const rfs = [];
    const logMws = [];
    const roiY = roi ? roi.y : 0;
    const roiH = Math.max(1, roi ? roi.h : 1);

    for (let i = 0; i < m; i++) {
      const cy = sortedBands[i].peakY != null ? sortedBands[i].peakY : 0.5 * (sortedBands[i].y1 + sortedBands[i].y2);
      const rf = (cy - roiY) / roiH;
      rfs.push(rf);
      logMws.push(Math.log10(sortedKda[i]));
    }

    // Simple OLS linear regression: log10(MW) = intercept + slope * Rf
    let meanX = 0;
    let meanY = 0;
    for (let i = 0; i < m; i++) {
      meanX += rfs[i];
      meanY += logMws[i];
    }
    meanX /= m;
    meanY /= m;

    let ssXX = 0;
    let ssXY = 0;
    let ssYY = 0;
    for (let i = 0; i < m; i++) {
      const dx = rfs[i] - meanX;
      const dy = logMws[i] - meanY;
      ssXX += dx * dx;
      ssXY += dx * dy;
      ssYY += dy * dy;
    }

    if (ssXX < 1e-12) return null;
    const slope = ssXY / ssXX;
    const intercept = meanY - slope * meanX;
    const r2 = ssYY > 1e-12 ? (ssXY * ssXY) / (ssXX * ssYY) : 1;

    return {
      slope,
      intercept,
      r2,
      points: rfs.map((rf, i) => ({ rf, kda: sortedKda[i], y: sortedBands[i].peakY || 0.5 * (sortedBands[i].y1 + sortedBands[i].y2) })),
      predict(rf) {
        return Math.pow(10, intercept + slope * rf);
      },
    };
  }

  /* -------------------- Background-Subtracted Band Quantification -------------------- */

  /**
   * Computes exact background-subtracted densitometry metrics for every band.
   * Uses unbiased signed subtraction (`rawSum - bgTotal`, clamped at 0 for positive net volume)
   * so Gaussian background noise averages to zero instead of adding positive rectification bias.
   */
  function quantifyAllBands(gray, signal, width, height, lanes, bands, laneProfiles, roi, params, opts) {
    const p = Object.assign({}, DEFAULT_PARAMS, params);
    const o = opts || {};
    const polarity = o.polarity || 'dark-on-light';
    const maxPossible = o.maxPossible || 255;
    const manualBgStats = o.manualBgStats || { median: 0, sigma: 0 };
    const mwCalibration = o.mwCalibration || null;

    const satLowThresh = maxPossible * 0.004;
    const satHighThresh = maxPossible * 0.996;
    const roiY = roi ? roi.y : 0;
    const roiH = Math.max(1, roi ? roi.h : height);

    // Index bands per lane so local-flanking strips can avoid sampling neighboring bands
    const bandsByLane = new Map();
    for (const b of bands) {
      if (!bandsByLane.has(b.laneId)) bandsByLane.set(b.laneId, []);
      bandsByLane.get(b.laneId).push(b);
    }

    const quantified = bands.map((band) => {
      const lp = laneProfiles.get(band.laneId);
      const x1 = clamp(Math.floor(band.x1), 0, width - 1);
      const x2 = clamp(Math.ceil(band.x2), x1 + 1, width);
      const y1 = clamp(Math.floor(band.y1), 0, height - 1);
      const y2 = clamp(Math.ceil(band.y2), y1 + 1, height);
      const bw = x2 - x1;
      const bh = y2 - y1;
      const area = bw * bh;

      // Determine row-wise background level B(y) across [y1 .. y2-1]
      const bgPerRow = new Float64Array(bh);
      let bgSigma = 0;
      let flankingMeta = null;

      if (p.bgMethod === 'local-flanking') {
        const margin = Math.max(2, Math.round(p.flankingMargin));
        const gap = Math.max(0, Math.round(p.flankingGap));
        const sameLaneBands = (bandsByLane.get(band.laneId) || []).filter((ob) => ob.id !== band.id);

        const isInsideOtherBand = (y) => sameLaneBands.some((ob) => y >= ob.y1 && y < ob.y2);

        const topVals = [];
        const topStart = Math.max(roiY, y1 - gap - margin);
        const topEnd = Math.max(roiY, y1 - gap);
        for (let y = topStart; y < topEnd; y++) {
          if (isInsideOtherBand(y)) continue;
          const rowOff = y * width;
          for (let x = x1; x < x2; x++) topVals.push(signal[rowOff + x]);
        }

        const botVals = [];
        const botStart = Math.min(roiY + roiH, y2 + gap);
        const botEnd = Math.min(roiY + roiH, y2 + gap + margin);
        for (let y = botStart; y < botEnd; y++) {
          if (isInsideOtherBand(y)) continue;
          const rowOff = y * width;
          for (let x = x1; x < x2; x++) botVals.push(signal[rowOff + x]);
        }

        let bgTop = topVals.length ? medianOfArray(topVals) : null;
        let bgBot = botVals.length ? medianOfArray(botVals) : null;

        if (bgTop === null && bgBot === null) {
          // Fallback to lane rolling-ball baseline if completely boxed in
          for (let dy = 0; dy < bh; dy++) {
            const profIdx = lp ? clamp(y1 + dy - lp.y0, 0, lp.baseline.length - 1) : 0;
            bgPerRow[dy] = lp ? lp.baseline[profIdx] : 0;
          }
          bgSigma = lp ? madNoise(lp.profile) : 0;
        } else {
          if (bgTop === null) bgTop = bgBot;
          if (bgBot === null) bgBot = bgTop;
          for (let dy = 0; dy < bh; dy++) {
            const t = bh > 1 ? dy / (bh - 1) : 0.5;
            bgPerRow[dy] = bgTop + (bgBot - bgTop) * t;
          }
          const combined = topVals.concat(botVals);
          const med = medianOfArray(combined);
          bgSigma = medianOfArray(combined.map((v) => Math.abs(v - med))) / 0.67448975;
        }

        flankingMeta = { topStart, topEnd, botStart, botEnd, bgTop, bgBot };
      } else if (p.bgMethod === 'manual-roi') {
        bgPerRow.fill(manualBgStats.median);
        bgSigma = manualBgStats.sigma;
      } else {
        // 'rolling-ball' or 'valley-envelope': use the computed 1D baseline per row
        for (let dy = 0; dy < bh; dy++) {
          const profIdx = lp ? clamp(y1 + dy - lp.y0, 0, lp.baseline.length - 1) : 0;
          bgPerRow[dy] = lp ? lp.baseline[profIdx] : 0;
        }
        bgSigma = lp ? madNoise(lp.profile) : 0;
      }

      // Accumulate exact 2D pixel intensities
      let rawSum = 0;
      let bgTotal = 0;
      let odSum = 0;
      let peakSignal = -Infinity;
      let weightedY = 0;
      let weightSum = 0;
      let saturatedPixels = 0;

      for (let dy = 0; dy < bh; dy++) {
        const y = y1 + dy;
        const rowOff = y * width;
        const rowBg = bgPerRow[dy];
        bgTotal += rowBg * bw;
        let rowNet = 0;

        for (let x = x1; x < x2; x++) {
          const idx = rowOff + x;
          const s = signal[idx];
          const rawVal = gray[idx];
          rawSum += s;
          if (s > peakSignal) peakSignal = s;
          rowNet += Math.max(0, s - rowBg);

          if (p.quantMode === 'od') {
            // Optical density OD = log10(I_bg / I_pixel) for transmissive/film blots
            const iBg = polarity === 'dark-on-light' ? Math.max(1, maxPossible - rowBg) : Math.max(1, rowBg);
            const iPx = Math.max(1, rawVal);
            const od = polarity === 'dark-on-light' ? Math.log10(iBg / iPx) : Math.log10(iPx / iBg);
            if (od > 0) odSum += od;
          }

          if (
            (polarity === 'dark-on-light' && rawVal <= satLowThresh) ||
            (polarity === 'bright-on-dark' && rawVal >= satHighThresh)
          ) {
            saturatedPixels++;
          }
        }

        weightedY += y * rowNet;
        weightSum += rowNet;
      }

      const signedNetVolume = p.quantMode === 'od' ? odSum : rawSum - bgTotal;
      const netVolume = Math.max(0, signedNetVolume);
      const rawMean = rawSum / area;
      const bgMean = bgTotal / area;
      const meanNetIntensity = netVolume / area;
      const centroidY = weightSum > 1e-9 ? weightedY / weightSum : 0.5 * (y1 + y2);
      const rf = clamp((centroidY - roiY) / roiH, 0, 1);
      const estimatedMwKda = mwCalibration ? mwCalibration.predict(rf) : null;
      const snr = bgSigma > 1e-6 ? Math.max(0, (peakSignal - bgMean) / bgSigma) : 0;
      const saturatedPct = (saturatedPixels / area) * 100;
      const isSaturated = saturatedPixels >= Math.max(3, Math.ceil(area * 0.01));

      return Object.assign({}, band, {
        x1,
        x2,
        y1,
        y2,
        width: bw,
        height: bh,
        area,
        rawVolume: rawSum,
        rawMean,
        bgTotal,
        bgMean,
        signedNetVolume,
        netVolume,
        meanNetIntensity,
        peakSignal,
        peakNet: Math.max(0, peakSignal - bgMean),
        bgSigma,
        snr,
        centroidY,
        rf,
        estimatedMwKda,
        saturatedPixels,
        saturatedPct,
        isSaturated,
        flankingMeta,
      });
    });

    return quantified;
  }

  /**
   * Computes total background-subtracted lane signal (for Stain-Free / Ponceau total-protein normalization).
   */
  function computeTotalLaneSignals(lanes, laneProfiles) {
    const totals = new Map();
    for (const lane of lanes) {
      const lp = laneProfiles.get(lane.id);
      if (!lp) {
        totals.set(lane.id, 0);
        continue;
      }
      const bw = Math.max(1, lane.x2 - lane.x1);
      let sum = 0;
      for (let i = 0; i < lp.profile.length; i++) {
        sum += Math.max(0, lp.profile[i] - lp.baseline[i]);
      }
      totals.set(lane.id, sum * bw);
    }
    return totals;
  }

  /* -------------------- Statistics (Welch's Two-Sample t-test) -------------------- */

  function logGamma(z) {
    // Lanczos approximation (accurate to ~1e-12)
    const p = [
      676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
      12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
    ];
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    let x = 0.99999999999980993;
    const zm1 = z - 1;
    for (let i = 0; i < p.length; i++) {
      x += p[i] / (zm1 + i + 1);
    }
    const t = zm1 + p.length - 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
  }

  function betacf(a, b, x) {
    const MAXIT = 200;
    const EPS = 3e-12;
    const FPMIN = 1e-30;
    let qab = a + b;
    let qap = a + 1;
    let qam = a - 1;
    let c = 1;
    let d = 1 - (qab * x) / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= MAXIT; m++) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      h *= d * c;
      aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < EPS) break;
    }
    return h;
  }

  function regularizedIncompleteBeta(a, b, x) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) {
      return (bt * betacf(a, b, x)) / a;
    }
    return 1 - (bt * betacf(b, a, 1 - x)) / b;
  }

  /**
   * Computes Welch's two-sample t-test (two-tailed p-value).
   */
  function welchTTest(arr1, arr2) {
    const n1 = arr1.length;
    const n2 = arr2.length;
    if (n1 < 2 || n2 < 2) return { t: null, df: null, pValue: null };

    const m1 = arr1.reduce((s, v) => s + v, 0) / n1;
    const m2 = arr2.reduce((s, v) => s + v, 0) / n2;
    const v1 = arr1.reduce((s, v) => s + (v - m1) * (v - m1), 0) / (n1 - 1);
    const v2 = arr2.reduce((s, v) => s + (v - m2) * (v - m2), 0) / (n2 - 1);

    const se2 = v1 / n1 + v2 / n2;
    if (se2 <= 1e-18) {
      return { t: m1 === m2 ? 0 : Infinity, df: n1 + n2 - 2, pValue: m1 === m2 ? 1 : 0 };
    }

    const t = (m1 - m2) / Math.sqrt(se2);
    const num = se2 * se2;
    const den = (v1 * v1) / (n1 * n1 * (n1 - 1)) + (v2 * v2) / (n2 * n2 * (n2 - 1));
    const df = den > 1e-18 ? num / den : n1 + n2 - 2;
    const x = df / (df + t * t);
    const pValue = clamp(regularizedIncompleteBeta(df * 0.5, 0.5, x), 0, 1);

    return { t, df, pValue };
  }

  /**
   * Computes housekeeping normalization, relative fold-change vs reference control,
   * and per-group summary statistics (Mean, SD, SEM, %CV, Welch's t-test p-value).
   */
  function computeNormalizationAndStats(lanes, rows, quantifiedBands, laneTotals, normConfig) {
    const cfg = Object.assign(
      {
        mode: 'none', // 'none' | 'row' | 'total-lane'
        loadingRowId: null,
        referenceType: 'group', // 'group' | 'lane'
        referenceGroup: null,
        referenceLaneId: null,
      },
      normConfig || {}
    );

    const sampleLanes = lanes.filter((l) => !l.isLadder && !l.excluded);

    // Clear any prior normalization fields (ensures ladder/excluded bands show null)
    for (const b of quantifiedBands) {
      b.normalizedSignal = null;
      b.foldChange = null;
    }

    // Map (rowId, laneId) -> band
    const bandLookup = new Map();
    for (const b of quantifiedBands) {
      if (!b.rowId || b.rowId === 'row-ladder') continue;
      bandLookup.set(`${b.rowId}::${b.laneId}`, b);
    }

    // Build denominator per lane
    const laneDenom = new Map();
    for (const lane of sampleLanes) {
      if (cfg.mode === 'row' && cfg.loadingRowId) {
        const lcBand = bandLookup.get(`${cfg.loadingRowId}::${lane.id}`);
        laneDenom.set(lane.id, lcBand && lcBand.netVolume > 0 ? lcBand.netVolume : null);
      } else if (cfg.mode === 'total-lane') {
        const tot = laneTotals ? laneTotals.get(lane.id) : 0;
        laneDenom.set(lane.id, tot > 0 ? tot : null);
      } else {
        laneDenom.set(lane.id, 1);
      }
    }

    const perRowResults = [];
    const groupStats = [];

    for (const row of rows) {
      const isLoadingRow = cfg.mode === 'row' && cfg.loadingRowId === row.id;

      // Compute raw & normalized value for each sample lane
      const laneEntries = sampleLanes.map((lane) => {
        const b = bandLookup.get(`${row.id}::${lane.id}`) || null;
        const netVol = b ? b.netVolume : 0;
        const denom = laneDenom.get(lane.id);
        const normalized =
          b && denom && denom > 0
            ? cfg.mode === 'none'
              ? netVol
              : netVol / denom
            : null;
        return {
          rowId: row.id,
          rowName: row.name,
          rowColor: row.color,
          laneId: lane.id,
          laneIndex: lane.index,
          laneName: lane.name,
          group: lane.group || 'Sample',
          band: b,
          netVolume: netVol,
          loadingVolume: cfg.mode === 'none' ? null : denom,
          normalized,
          foldChange: null,
        };
      });

      // Reference mean for Fold Change = 1.00
      let refValues = [];
      if (cfg.referenceType === 'lane' && cfg.referenceLaneId) {
        const match = laneEntries.find((e) => e.laneId === cfg.referenceLaneId && e.normalized != null);
        if (match) refValues = [match.normalized];
      } else if (cfg.referenceGroup) {
        refValues = laneEntries
          .filter((e) => e.group === cfg.referenceGroup && e.normalized != null)
          .map((e) => e.normalized);
      }
      if (!refValues.length) {
        const firstValid = laneEntries.find((e) => e.normalized != null && e.normalized > 0);
        if (firstValid) refValues = [firstValid.normalized];
      }

      const refMean = refValues.length ? refValues.reduce((s, v) => s + v, 0) / refValues.length : null;
      for (const entry of laneEntries) {
        if (entry.normalized != null && refMean && refMean > 0) {
          entry.foldChange = entry.normalized / refMean;
        }
        if (entry.band) {
          entry.band.normalizedSignal = entry.normalized;
          entry.band.foldChange = entry.foldChange;
        }
      }

      perRowResults.push({
        row,
        isLoadingRow,
        refMean,
        entries: laneEntries,
      });

      // Group summary statistics
      const groupOrder = [];
      const groupMap = new Map();
      for (const entry of laneEntries) {
        if (!groupMap.has(entry.group)) {
          groupOrder.push(entry.group);
          groupMap.set(entry.group, []);
        }
        groupMap.get(entry.group).push(entry);
      }

      const refGroupName =
        cfg.referenceType === 'group' && cfg.referenceGroup && groupMap.has(cfg.referenceGroup)
          ? cfg.referenceGroup
          : groupOrder[0] || null;
      const refGroupNormVals = refGroupName
        ? groupMap
            .get(refGroupName)
            .filter((e) => e.normalized != null)
            .map((e) => e.normalized)
        : [];

      for (const gName of groupOrder) {
        const entries = groupMap.get(gName);
        const validNorm = entries.filter((e) => e.normalized != null).map((e) => e.normalized);
        const validFold = entries.filter((e) => e.foldChange != null).map((e) => e.foldChange);
        const n = validNorm.length;
        const mean = n ? validNorm.reduce((s, v) => s + v, 0) / n : null;
        const sd =
          n >= 2 ? Math.sqrt(validNorm.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (n - 1)) : 0;
        const sem = n >= 2 ? sd / Math.sqrt(n) : 0;
        const cvPct = mean && mean > 0 ? (sd / mean) * 100 : null;

        const meanFold = validFold.length
          ? validFold.reduce((s, v) => s + v, 0) / validFold.length
          : null;
        const sdFold =
          validFold.length >= 2
            ? Math.sqrt(
                validFold.reduce((s, v) => s + (v - meanFold) * (v - meanFold), 0) / (validFold.length - 1)
              )
            : 0;
        const semFold = validFold.length >= 2 ? sdFold / Math.sqrt(validFold.length) : 0;

        let pValue = null;
        if (gName !== refGroupName && validNorm.length >= 2 && refGroupNormVals.length >= 2) {
          pValue = welchTTest(validNorm, refGroupNormVals).pValue;
        }

        groupStats.push({
          rowId: row.id,
          rowName: row.name,
          rowColor: row.color,
          isLoadingRow,
          group: gName,
          isReference: gName === refGroupName,
          n,
          mean,
          sd,
          sem,
          cvPct,
          meanFold,
          sdFold,
          semFold,
          pValue,
        });
      }
    }

    return { perRowResults, groupStats };
  }

  /* -------------------- End-to-End Pipeline Runner -------------------- */

  /**
   * Runs the full automatic Western blot detection & quantification pipeline:
   *  1. Positive-going signal map
   *  2. Auto (or user-provided) lane detection
   *  3. Per-lane 1D profiles & baselines
   *  4. Auto band detection in every lane
   *  5. Cross-lane Target Row alignment
   *  6. Exact background-subtracted quantification
   */
  function runFullAnalysis(gray, width, height, opts) {
    const o = opts || {};
    const params = Object.assign({}, DEFAULT_PARAMS, o.params || {});
    const polarity = o.polarity || 'dark-on-light';
    const maxPossible = o.maxPossible || 255;
    const roi = o.roi || { x: 0, y: 0, w: width, h: height };
    const bgRoi = o.bgRoi || null;

    const signal = toSignalMap(gray, polarity, maxPossible);
    const manualBgStats = computeManualBgStats(signal, width, height, bgRoi);

    // Lanes: use existing user-edited lanes if supplied, otherwise auto-detect
    let lanes;
    let horizontalProfile;
    if (o.existingLanes && o.existingLanes.length) {
      lanes = o.existingLanes.map((l, idx) => Object.assign({}, l, { index: idx }));
      horizontalProfile = new Float64Array(Math.max(1, Math.round(roi.w)));
    } else {
      const laneRes = detectLanes(signal, width, height, roi, params);
      lanes = laneRes.lanes;
      horizontalProfile = laneRes.horizontalProfile;
    }

    // Extract 1D profiles & baselines for all lanes
    const laneProfiles = new Map();
    let globalMaxNet = 0;

    for (const lane of lanes) {
      const lp = extractLaneProfile(signal, width, height, lane, roi, params.profileInnerWidth);
      const baseline = computeLaneBaseline(lp.profile, params.bgMethod, params, manualBgStats);
      let laneMaxNet = 0;
      for (let i = 0; i < lp.profile.length; i++) {
        const d = lp.profile[i] - baseline[i];
        if (d > laneMaxNet) laneMaxNet = d;
      }
      if (!lane.excluded && laneMaxNet > globalMaxNet) {
        globalMaxNet = laneMaxNet;
      }
      laneProfiles.set(lane.id, {
        profile: lp.profile,
        baseline,
        y0: lp.y0,
        y1: lp.y1,
        lx0: lp.lx0,
        lx1: lp.lx1,
        maxNet: laneMaxNet,
      });
    }

    // Detect bands (or reuse user-edited bands if re-quantifying only)
    let rawBands;
    let rows;
    if (o.existingBands) {
      rawBands = o.existingBands.slice();
      rows = o.existingRows && o.existingRows.length ? o.existingRows.slice() : groupBandsIntoRows(rawBands, lanes, roi, params);
    } else {
      rawBands = [];
      for (const lane of lanes) {
        if (lane.excluded) continue;
        const lp = laneProfiles.get(lane.id);
        const found = detectBandsInLane(lane, lp.profile, lp.baseline, lp.y0, globalMaxNet, params);
        rawBands.push(...found);
      }
      rows = groupBandsIntoRows(rawBands, lanes, roi, params);
    }

    // Optional MW ladder calibration
    let mwCalibration = null;
    if (o.ladderKda && o.ladderKda.length >= 2) {
      const ladderLane = lanes.find((l) => l.isLadder);
      if (ladderLane) {
        const ladderBands = rawBands.filter((b) => b.laneId === ladderLane.id);
        mwCalibration = fitMwCalibration(ladderBands, o.ladderKda, roi);
      }
    }

    const quantifiedBands = quantifyAllBands(
      gray,
      signal,
      width,
      height,
      lanes,
      rawBands,
      laneProfiles,
      roi,
      params,
      { polarity, maxPossible, manualBgStats, mwCalibration }
    );

    const laneTotals = computeTotalLaneSignals(lanes, laneProfiles);
    const statsResult = computeNormalizationAndStats(lanes, rows, quantifiedBands, laneTotals, o.normConfig);

    return {
      signal,
      roi,
      lanes,
      horizontalProfile,
      laneProfiles,
      rows,
      bands: quantifiedBands,
      laneTotals,
      manualBgStats,
      mwCalibration,
      perRowResults: statsResult.perRowResults,
      groupStats: statsResult.groupStats,
    };
  }

  const api = {
    DEFAULT_PARAMS,
    ROW_PALETTE,
    LADDER_PRESETS,
    toSignalMap,
    gaussianSmooth1D,
    madNoise,
    medianOfArray,
    quantileOfArray,
    computeRollingBallBaseline,
    computeValleyEnvelopeBaseline,
    computeManualBgStats,
    createUniformLanes,
    detectLanes,
    extractLaneProfile,
    computeLaneBaseline,
    detectBandsInLane,
    groupBandsIntoRows,
    fitMwCalibration,
    quantifyAllBands,
    computeTotalLaneSignals,
    welchTTest,
    computeNormalizationAndStats,
    runFullAnalysis,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BlotQuant = root.BlotQuant || {};
    root.BlotQuant.BlotEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
