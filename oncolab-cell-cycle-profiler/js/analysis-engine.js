/**
 * OncoLab Studio — Core Scientific Analysis Engine (QC, Reference DNA Calibration,
 * 6-Method Thresholding, Biologically Constrained Classification, Well/Treatment Summaries,
 * 3D Organoid Spatial Profiling & Local Deterministic Scientific Brief).
 */
(function (root) {
  'use strict';

  const POPULATION_COLORS = {
    'G0/G1': '#2563eb',
    S: '#16a34a',
    'Early S': '#22c55e',
    'Mid S': '#16a34a',
    'Late S': '#15803d',
    G2: '#ea580c',
    M: '#9333ea',
    'Sub-G1': '#64748b',
    Polyploid: '#dc2626',
    Intermediate_DNA_EdU_Neg: '#0891b2',
    Marker_Conflict: '#be123c',
    Ambiguous: '#ca8a04',
    QC_Failed: '#cbd5e1',
    'Apoptotic (CC3+)': '#e11d48',
  };

  const SCIENTIFIC_LIMITATIONS = [
    'Fixed-endpoint microscopy provides a snapshot in time and cannot directly measure cell-cycle kinetics, progression rate, or fate transitions without live-cell tracking or pulse-chase assays.',
    'Early/Mid/Late S subdivisions are approximate DNA-content intervals within EdU+ cells, not true replication timing measurements.',
    'Sub-G1 nuclear fragments and Cleaved Caspase-3+ events may not coincide temporally; apoptosis is always quantified independently of DNA-content phase.',
    'Single-cell DNA calibration relies on designated reference wells (Vehicle/DMSO or Untreated); treated wells are never independently normalized.',
    'GI50 and Hafner GR50/GRmax require explicit Time-Zero (T0) measurements and are never inferred from endpoint DMSO normalization alone.',
    'Research Use Only (RUO): Not intended for clinical diagnosis or therapeutic decision-making.',
  ];

  function quantile(sortedArr, q) {
    if (!sortedArr.length) return NaN;
    const pos = (sortedArr.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sortedArr[base + 1] !== undefined) {
      return sortedArr[base] + rest * (sortedArr[base + 1] - sortedArr[base]);
    }
    return sortedArr[base];
  }

  function mean(arr) {
    if (!arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function std(arr, m) {
    if (arr.length < 2) return 0;
    const mu = m != null ? m : mean(arr);
    let ss = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - mu;
      ss += d * d;
    }
    return Math.sqrt(ss / (arr.length - 1));
  }

  function transformValue(val, mode, cofactor) {
    if (!Number.isFinite(val)) return NaN;
    const cf = cofactor && cofactor > 0 ? cofactor : 150;
    if (mode === 'arcsinh') return Math.asinh(val / cf);
    if (mode === 'log10') return Math.log10(Math.max(1e-3, val + 1));
    return val;
  }

  function inverseTransform(tVal, mode, cofactor) {
    const cf = cofactor && cofactor > 0 ? cofactor : 150;
    if (mode === 'arcsinh') return Math.sinh(tVal) * cf;
    if (mode === 'log10') return Math.pow(10, tVal) - 1;
    return tVal;
  }

  function extractRawDna(row, mapping) {
    if (mapping.dapiSum) return Number(row[mapping.dapiSum]);
    if (mapping.dapiMean && mapping.area && mapping.reconstructFromPxArea && mapping.areaUnit === 'px') {
      return Number(row[mapping.dapiMean]) * Number(row[mapping.area]);
    }
    if (mapping.dapiMean && mapping.allowMeanDapiFallback) {
      return Number(row[mapping.dapiMean]);
    }
    return NaN;
  }

  /**
   * Non-destructive Single-Cell Quality Control.
   * Preserves every cell record with qcPassed & qcReason; never blindly discards sub-G1 or >4C.
   */
  function evaluateQC(rows, mapping, plateMap, qcConfig) {
    const cfg = Object.assign(
      {
        flagDoublets: true,
        doubletAreaIqrFactor: 3.0,
        flagFragments: true,
        fragmentAreaPercentile: 0.01,
        minCircularity: 0.35,
        minCellsPerWell: 25,
        maxSaturation: null,
        excludedWells: [],
      },
      qcConfig || {}
    );
    const excludedSet = new Set((cfg.excludedWells || []).map((w) => String(w).toUpperCase()));

    // Compute robust area thresholds if morphology column is mapped
    const validAreas = [];
    if (mapping.area) {
      for (let i = 0; i < rows.length; i++) {
        const a = Number(rows[i][mapping.area]);
        if (Number.isFinite(a) && a > 0) validAreas.push(a);
      }
      validAreas.sort((a, b) => a - b);
    }
    const q1Area = validAreas.length ? quantile(validAreas, 0.25) : null;
    const q3Area = validAreas.length ? quantile(validAreas, 0.75) : null;
    const iqrArea = q1Area != null ? Math.max(1, q3Area - q1Area) : null;
    const doubletCutoff = iqrArea != null ? q3Area + cfg.doubletAreaIqrFactor * iqrArea : null;
    const fragmentCutoff = validAreas.length ? Math.min(32, quantile(validAreas, cfg.fragmentAreaPercentile)) : null;

    const reasonCounts = {};
    const wellTotal = {};
    const wellPassed = {};
    const records = new Array(rows.length);

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const wid = r._wellId || 'UNK';
      const ann = (plateMap && plateMap[wid]) || null;
      const dnaRaw = extractRawDna(r, mapping);
      const eduRaw = mapping.edu ? Number(r[mapping.edu]) : NaN;
      const ph3Raw = mapping.ph3 ? Number(r[mapping.ph3]) : NaN;
      const cc3Raw = mapping.cc3 ? Number(r[mapping.cc3]) : NaN;
      const area = mapping.area ? Number(r[mapping.area]) : NaN;
      const circ = mapping.circularity ? Number(r[mapping.circularity]) : NaN;

      const reasons = [];
      if (excludedSet.has(wid) || (ann && ann.controlType === 'excluded')) {
        reasons.push('excluded_well');
      }
      if (!Number.isFinite(dnaRaw) || dnaRaw <= 0) {
        reasons.push('invalid_dna');
      }
      if (cfg.maxSaturation && Number.isFinite(cfg.maxSaturation)) {
        if (eduRaw >= cfg.maxSaturation || ph3Raw >= cfg.maxSaturation || cc3Raw >= cfg.maxSaturation) {
          reasons.push('saturated_signal');
        }
      }
      if (cfg.flagDoublets && doubletCutoff != null && Number.isFinite(area) && area > doubletCutoff) {
        if (!Number.isFinite(circ) || circ < 0.72) {
          reasons.push('potential_doublet');
        }
      }
      if (cfg.flagFragments && fragmentCutoff != null && Number.isFinite(area) && area < fragmentCutoff) {
        reasons.push('tiny_debris_fragment');
      }
      if (Number.isFinite(circ) && cfg.minCircularity != null && circ < cfg.minCircularity) {
        reasons.push('abnormal_morphology');
      }

      const qcPassed = reasons.length === 0;
      const qcReason = qcPassed ? 'pass' : reasons.join(';');
      if (!qcPassed) {
        for (const rs of reasons) reasonCounts[rs] = (reasonCounts[rs] || 0) + 1;
      }

      wellTotal[wid] = (wellTotal[wid] || 0) + 1;
      if (qcPassed) wellPassed[wid] = (wellPassed[wid] || 0) + 1;

      records[i] = {
        idx: i,
        cellId: r._cellId || `C_${i + 1}`,
        wellId: wid,
        field: mapping.field ? r[mapping.field] : 1,
        dnaRaw,
        eduRaw,
        ph3Raw,
        cc3Raw,
        area,
        circ,
        organoidId: mapping.organoidId ? String(r[mapping.organoidId] || '') : '',
        xPos: mapping.xPos ? Number(r[mapping.xPos]) : NaN,
        yPos: mapping.yPos ? Number(r[mapping.yPos]) : NaN,
        zPos: mapping.zPos ? Number(r[mapping.zPos]) : NaN,
        qcPassed,
        qcReason,
      };
    }

    // Low-cell well flags & plate edge-effect diagnostic
    const lowCellWells = [];
    const edgeCounts = [];
    const innerCounts = [];
    for (const wid of Object.keys(wellTotal)) {
      const p = wellPassed[wid] || 0;
      if (p < cfg.minCellsPerWell) lowCellWells.push(wid);
      const rowIdx = 'ABCDEFGHIJKLMNOP'.indexOf(wid[0]) + 1;
      const colIdx = parseInt(wid.slice(1), 10);
      const isEdge = rowIdx === 1 || rowIdx === 8 || rowIdx === 16 || colIdx === 1 || colIdx === 12 || colIdx === 24;
      if (isEdge) edgeCounts.push(p);
      else innerCounts.push(p);
    }

    const totalCells = records.length;
    const passedCells = Object.values(wellPassed).reduce((a, b) => a + b, 0);
    const edgeRatio =
      edgeCounts.length && innerCounts.length && mean(innerCounts) > 0
        ? Math.round((mean(edgeCounts) / mean(innerCounts)) * 1000) / 1000
        : null;

    return {
      records,
      summary: {
        totalCells,
        qcPassedCells: passedCells,
        qcFailedCells: totalCells - passedCells,
        qcPassRatePct: totalCells > 0 ? Math.round((passedCells / totalCells) * 10000) / 100 : 0,
        reasonCounts,
        lowCellWells,
        edgeToInnerRatio: edgeRatio,
        morphologyAvailable: Boolean(mapping.area || mapping.circularity),
        doubletCutoff: doubletCutoff != null ? Math.round(doubletCutoff * 10) / 10 : null,
      },
    };
  }

  /**
   * Reference-Well DNA-Content Calibration Engine.
   * Uses designated Vehicle/DMSO or Untreated wells ONLY; normalizes G0/G1 peak to 1.0.
   * Combines Scott-bandwidth KDE peak finding with constrained 3-component (G1 + S bridge + G2/M) GMM.
   */
  function calibrateDNA(qcRecords, plateMap, options) {
    const opts = options || {};
    let refWells = (opts.referenceWells || []).map((w) => String(w).toUpperCase());
    if (!refWells.length && plateMap) {
      refWells = Object.values(plateMap)
        .filter((w) => w.controlType === 'vehicle' || w.controlType === 'untreated')
        .map((w) => w.wellId);
    }
    const refSet = new Set(refWells);
    let refVals = [];
    for (let i = 0; i < qcRecords.length; i++) {
      const r = qcRecords[i];
      if (!r.qcPassed || !Number.isFinite(r.dnaRaw) || r.dnaRaw <= 0) continue;
      if (!refSet.size || refSet.has(r.wellId)) refVals.push(r.dnaRaw);
    }
    const warnings = [];
    if (refVals.length < 30) {
      warnings.push('Fewer than 30 QC-passed reference cells found; falling back to all QC-passed cells.');
      refVals = qcRecords.filter((r) => r.qcPassed && r.dnaRaw > 0).map((r) => r.dnaRaw);
    }
    if (!refVals.length) {
      return {
        modelStatus: 'failed',
        warnings: ['No valid positive DNA measurements available for calibration.'],
      };
    }

    refVals.sort((a, b) => a - b);
    const lo = quantile(refVals, 0.005);
    const hi = quantile(refVals, 0.992);
    const clipped = refVals.filter((v) => v >= lo && v <= hi);
    const n = clipped.length;
    const sd = Math.max(1e-6, std(clipped));
    const iqr = quantile(clipped, 0.75) - quantile(clipped, 0.25);
    const bw = Math.max(1e-6, 0.9 * Math.min(sd, iqr / 1.34 || sd) * Math.pow(n, -0.2));

    // Evaluate KDE on 180-point grid
    const gridN = 180;
    const xMin = lo;
    const xMax = Math.max(hi, lo + 1);
    const step = (xMax - xMin) / (gridN - 1);
    const gridX = new Array(gridN);
    const kdeY = new Array(gridN).fill(0);

    // Subsample evenly up to 3,500 reference cells for instant browser KDE
    const stride = Math.max(1, Math.floor(n / 3500));
    const sub = [];
    for (let i = 0; i < n; i += stride) sub.push(clipped[i]);
    const invBw = 1 / bw;
    const normFactor = 1 / (sub.length * bw * Math.sqrt(2 * Math.PI));

    for (let g = 0; g < gridN; g++) {
      const xg = xMin + g * step;
      gridX[g] = xg;
      let acc = 0;
      for (let i = 0; i < sub.length; i++) {
        const z = (xg - sub[i]) * invBw;
        if (z > -4.5 && z < 4.5) acc += Math.exp(-0.5 * z * z);
      }
      kdeY[g] = acc * normFactor;
    }

    // Find local maxima in KDE
    const peaks = [];
    for (let g = 1; g < gridN - 1; g++) {
      if (kdeY[g] > kdeY[g - 1] && kdeY[g] >= kdeY[g + 1]) {
        peaks.push({ x: gridX[g], y: kdeY[g], g });
      }
    }
    peaks.sort((a, b) => b.y - a.y);

    // Primary G1 peak = tallest peak in lower 60% of range (or overall tallest)
    const lowerPeaks = peaks.filter((p) => p.x <= xMin + 0.62 * (xMax - xMin));
    const g1Auto = lowerPeaks.length ? lowerPeaks[0].x : peaks.length ? peaks[0].x : quantile(clipped, 0.35);

    // Look for G2 peak near 1.7x - 2.3x G1
    const g2Candidates = peaks.filter((p) => p.x >= g1Auto * 1.65 && p.x <= g1Auto * 2.35 && p.y >= (lowerPeaks[0]?.y || 0) * 0.06);
    const twoPeakSupported = g2Candidates.length > 0;
    const g2Auto = twoPeakSupported ? g2Candidates[0].x : g1Auto * 2.0;

    if (!twoPeakSupported) {
      warnings.push('Reference DNA distribution appears unimodal — G2/M peak was not clearly resolved. Check reference wells or apply manual override.');
    }

    // 3-component constrained EM-GMM (G1, S bridge, G2/M) for smooth component curves & G1 CV
    let mu = [g1Auto, g1Auto * 1.48, g2Auto];
    let sig = [g1Auto * 0.08, g1Auto * 0.25, g1Auto * 0.12];
    let w = [0.5, 0.28, 0.22];
    const gmmSample = sub.length > 2000 ? sub.filter((_, idx) => idx % Math.ceil(sub.length / 2000) === 0) : sub;

    for (let iter = 0; iter < 25; iter++) {
      const respSum = [1e-9, 1e-9, 1e-9];
      const muNum = [0, 0, 0];
      const varNum = [0, 0, 0];
      for (let i = 0; i < gmmSample.length; i++) {
        const x = gmmSample[i];
        const p = [0, 0, 0];
        let tot = 1e-18;
        for (let k = 0; k < 3; k++) {
          const z = (x - mu[k]) / sig[k];
          p[k] = w[k] * (Math.exp(-0.5 * z * z) / (sig[k] * Math.sqrt(2 * Math.PI)));
          tot += p[k];
        }
        for (let k = 0; k < 3; k++) {
          const r = p[k] / tot;
          respSum[k] += r;
          muNum[k] += r * x;
          varNum[k] += r * (x - mu[k]) * (x - mu[k]);
        }
      }
      const mTotal = gmmSample.length;
      for (let k = 0; k < 3; k++) {
        w[k] = Math.max(0.03, respSum[k] / mTotal);
        const nextMu = muNum[k] / respSum[k];
        // Constrain peaks near KDE biological anchors so S-phase plateau doesn't bias G1/G2
        if (k === 0) mu[k] = Math.min(g1Auto * 1.08, Math.max(g1Auto * 0.92, nextMu));
        else if (k === 2) mu[k] = Math.min(g2Auto * 1.1, Math.max(g1Auto * 1.78, nextMu));
        else mu[k] = Math.min(mu[2] * 0.9, Math.max(mu[0] * 1.15, nextMu));
        sig[k] = Math.max(g1Auto * 0.03, Math.min(g1Auto * 0.35, Math.sqrt(varNum[k] / respSum[k])));
      }
    }

    const g1PeakRaw = opts.manualG1 && opts.manualG1 > 0 ? Number(opts.manualG1) : mu[0];
    const g2PeakRaw = opts.manualG2 && opts.manualG2 > 0 ? Number(opts.manualG2) : twoPeakSupported ? mu[2] : g1PeakRaw * 2.0;
    const g1CvPct = Math.round((sig[0] / g1PeakRaw) * 10000) / 100;
    const g2ToG1Ratio = Math.round((g2PeakRaw / g1PeakRaw) * 1000) / 1000;

    // Normalized histogram + KDE + GMM curves on relative DNA scale (G1 = 1.0)
    const normBins = 90;
    const normMax = 3.2;
    const binW = normMax / normBins;
    const histX = new Array(normBins);
    const histCounts = new Array(normBins).fill(0);
    for (let i = 0; i < refVals.length; i++) {
      const dn = refVals[i] / g1PeakRaw;
      const b = Math.floor(dn / binW);
      if (b >= 0 && b < normBins) histCounts[b]++;
    }
    const histDensity = histCounts.map((c) => c / (refVals.length * binW));
    const gmmG1 = new Array(normBins);
    const gmmG2 = new Array(normBins);
    const kdeNorm = new Array(normBins);
    const normBw = bw / g1PeakRaw;

    let ssRes = 0;
    let ssTot = 0;
    const meanDens = mean(histDensity);
    for (let b = 0; b < normBins; b++) {
      const xn = (b + 0.5) * binW;
      histX[b] = Math.round(xn * 1000) / 1000;
      const s0 = sig[0] / g1PeakRaw;
      const s1 = sig[1] / g1PeakRaw;
      const s2 = sig[2] / g1PeakRaw;
      const m0 = mu[0] / g1PeakRaw;
      const m1 = mu[1] / g1PeakRaw;
      const m2 = mu[2] / g1PeakRaw;
      gmmG1[b] = w[0] * (Math.exp(-0.5 * Math.pow((xn - m0) / s0, 2)) / (s0 * Math.sqrt(2 * Math.PI)));
      const gmmS = w[1] * (Math.exp(-0.5 * Math.pow((xn - m1) / s1, 2)) / (s1 * Math.sqrt(2 * Math.PI)));
      gmmG2[b] = w[2] * (Math.exp(-0.5 * Math.pow((xn - m2) / s2, 2)) / (s2 * Math.sqrt(2 * Math.PI)));
      const totalMix = gmmG1[b] + gmmS + gmmG2[b];
      ssRes += Math.pow(histDensity[b] - totalMix, 2);
      ssTot += Math.pow(histDensity[b] - meanDens, 2);

      // Map KDE onto normalized scale
      const rawPos = xn * g1PeakRaw;
      const gIdx = Math.round((rawPos - xMin) / step);
      kdeNorm[b] = gIdx >= 0 && gIdx < gridN ? kdeY[gIdx] * g1PeakRaw : 0;
    }

    const histogramR2 = ssTot > 1e-12 ? Math.max(0, Math.round((1 - ssRes / ssTot) * 1000) / 1000) : 0;

    return {
      referenceWellsUsed: refWells,
      referenceCellCount: refVals.length,
      g1PeakAuto: Math.round(g1Auto),
      g2PeakAuto: Math.round(g2Auto),
      g1PeakRaw: Math.round(g1PeakRaw),
      g2PeakRaw: Math.round(g2PeakRaw),
      g1CvPct,
      g2ToG1Ratio,
      twoPeakSupported,
      modelStatus: opts.manualG1 ? 'manual_override' : twoPeakSupported ? 'bimodal_gmm_kde' : 'unimodal_fallback',
      histogramR2,
      normBw,
      warnings,
      suggestedBoundaries: {
        subG1Max: 0.65,
        g1Min: 0.7,
        g1Max: 1.32,
        g2Min: Math.max(1.62, Math.round((g2ToG1Ratio - 0.34) * 100) / 100),
        g2Max: Math.min(2.5, Math.round((g2ToG1Ratio + 0.44) * 100) / 100),
        polyploidMin: Math.min(2.6, Math.round((g2ToG1Ratio + 0.48) * 100) / 100),
        sDnaMin: 0.7,
        sDnaMax: 2.48,
        mDnaMin: 1.48,
        mDnaMax: 2.6,
      },
      curve: { x: histX, density: histDensity, kde: kdeNorm, gmmG1, gmmG2 },
    };
  }

  /**
   * 6-method marker threshold estimator (Otsu, 2-component GMM, Negative-Control 99th Percentile,
   * MAD, Supervised Controls, and Manual) under consistent transform (arcsinh / log10 / linear).
   */
  function estimateMarkerThreshold(qcRecords, markerKey, plateMap, options) {
    const opts = options || {};
    const transform = opts.transform || 'arcsinh';
    const cofactor = opts.cofactor || 150;
    const field = markerKey === 'edu' ? 'eduRaw' : markerKey === 'ph3' ? 'ph3Raw' : 'cc3Raw';

    const vals = [];
    const negVals = [];
    const posVals = [];
    for (let i = 0; i < qcRecords.length; i++) {
      const r = qcRecords[i];
      if (!r.qcPassed || !Number.isFinite(r[field])) continue;
      const tv = transformValue(r[field], transform, cofactor);
      vals.push(tv);
      const ann = plateMap && plateMap[r.wellId];
      if (ann) {
        if (
          (markerKey === 'edu' && (ann.controlType === 'edu_neg' || ann.controlType === 'g1_control')) ||
          (markerKey === 'ph3' && (ann.controlType === 'vehicle' || ann.controlType === 'g1_control')) ||
          (markerKey === 'cc3' && (ann.controlType === 'vehicle' || ann.controlType === 'untreated'))
        ) {
          negVals.push(tv);
        }
        if (
          (markerKey === 'ph3' && ann.controlType === 'mitotic_control') ||
          (markerKey === 'cc3' && ann.controlType === 'apoptosis_control')
        ) {
          posVals.push(tv);
        }
      }
    }
    if (!vals.length) {
      return { marker: markerKey, transform, cofactor, recommendedMethod: 'manual', candidates: { manual: { thresholdTransformed: 2.0, thresholdRaw: inverseTransform(2.0, transform, cofactor) } } };
    }

    vals.sort((a, b) => a - b);
    negVals.sort((a, b) => a - b);
    posVals.sort((a, b) => a - b);

    // 1. Otsu on 128-bin histogram
    const lo = quantile(vals, 0.005);
    const hi = quantile(vals, 0.995);
    const bins = 128;
    const bw = Math.max(1e-6, (hi - lo) / bins);
    const hist = new Array(bins).fill(0);
    for (let i = 0; i < vals.length; i++) {
      const b = Math.min(bins - 1, Math.max(0, Math.floor((vals[i] - lo) / bw)));
      hist[b]++;
    }
    const total = vals.length;
    let sumAll = 0;
    for (let b = 0; b < bins; b++) sumAll += b * hist[b];
    let wB = 0;
    let sumB = 0;
    let maxVar = -1;
    let bestBin = Math.floor(bins / 2);
    for (let b = 0; b < bins; b++) {
      wB += hist[b];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += b * hist[b];
      const mB = sumB / wB;
      const mF = (sumAll - sumB) / wF;
      const vBetween = wB * wF * (mB - mF) * (mB - mF);
      if (vBetween > maxVar) {
        maxVar = vBetween;
        bestBin = b;
      }
    }
    const otsuT = lo + (bestBin + 0.5) * bw;

    // 2. 2-component GMM intersection
    let m1 = quantile(vals, 0.25);
    let m2 = quantile(vals, 0.92);
    let s1 = Math.max(0.08, (quantile(vals, 0.5) - m1) || 0.2);
    let s2 = Math.max(0.1, (quantile(vals, 0.98) - m2) || 0.3);
    let pi1 = 0.8;
    const sub = vals.filter((_, idx) => idx % Math.max(1, Math.floor(vals.length / 2500)) === 0);
    for (let iter = 0; iter < 20; iter++) {
      let r1Sum = 1e-6;
      let r2Sum = 1e-6;
      let m1Num = 0;
      let m2Num = 0;
      let v1Num = 0;
      let v2Num = 0;
      for (let i = 0; i < sub.length; i++) {
        const x = sub[i];
        const p1 = pi1 * (Math.exp(-0.5 * Math.pow((x - m1) / s1, 2)) / s1);
        const p2 = (1 - pi1) * (Math.exp(-0.5 * Math.pow((x - m2) / s2, 2)) / s2);
        const r1 = p1 / (p1 + p2 + 1e-18);
        const r2 = 1 - r1;
        r1Sum += r1;
        r2Sum += r2;
        m1Num += r1 * x;
        m2Num += r2 * x;
        v1Num += r1 * (x - m1) * (x - m1);
        v2Num += r2 * (x - m2) * (x - m2);
      }
      pi1 = Math.min(0.98, Math.max(0.1, r1Sum / sub.length));
      m1 = m1Num / r1Sum;
      m2 = Math.max(m1 + 0.2, m2Num / r2Sum);
      s1 = Math.max(0.05, Math.sqrt(v1Num / r1Sum));
      s2 = Math.max(0.05, Math.sqrt(v2Num / r2Sum));
    }
    const gmmT = (m1 * s2 + m2 * s1) / (s1 + s2);

    // 3. Negative-control 99th percentile
    const negRef = negVals.length >= 25 ? negVals : vals;
    const negPctT = quantile(negRef, markerKey === 'edu' ? 0.98 : 0.99);

    // 4. Robust MAD (median + 4.5 * 1.4826 * MAD on negative controls or lower 70%)
    const baseArr = negVals.length >= 25 ? negVals : vals.slice(0, Math.max(10, Math.floor(vals.length * 0.7)));
    const med = quantile(baseArr, 0.5);
    const absDevs = baseArr.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = quantile(absDevs, 0.5) * 1.4826;
    const madT = med + 4.5 * Math.max(0.04, mad);

    // 5. Supervised control midpoint (when both neg & pos control wells exist)
    const supT =
      negVals.length >= 20 && posVals.length >= 20
        ? 0.5 * (quantile(negVals, 0.95) + quantile(posVals, 0.25))
        : gmmT;

    const makeCand = (t) => ({
      thresholdTransformed: Math.round(t * 10000) / 10000,
      thresholdRaw: Math.round(inverseTransform(t, transform, cofactor) * 10) / 10,
    });

    const recommended = markerKey === 'edu' ? 'otsu' : 'gmm';

    return {
      marker: markerKey,
      transform,
      cofactor,
      recommendedMethod: recommended,
      candidates: {
        otsu: makeCand(otsuT),
        gmm: makeCand(gmmT),
        neg_percentile: makeCand(negPctT),
        mad: makeCand(madT),
        supervised: makeCand(supT),
        manual: makeCand(recommended === 'otsu' ? otsuT : gmmT),
      },
    };
  }

  /**
   * Biologically Constrained Cell-Cycle & Independent Apoptosis Classification.
   */
  function classifyCells(qcRecords, dnaCalibration, thresholds, config) {
    const cfg = Object.assign(
      {
        subG1Max: 0.65,
        g1Min: 0.7,
        g1Max: 1.32,
        g2Min: 1.65,
        g2Max: 2.42,
        polyploidMin: 2.48,
        sDnaMin: 0.7,
        sDnaMax: 2.48,
        mDnaMin: 1.48,
        mDnaMax: 2.6,
        subdivideS: false,
        earlySMax: 1.28,
        midSMax: 1.7,
      },
      (dnaCalibration && dnaCalibration.suggestedBoundaries) || {},
      config || {}
    );

    const g1Scale = dnaCalibration && dnaCalibration.g1PeakRaw > 0 ? dnaCalibration.g1PeakRaw : 1.0;
    const tEdu = thresholds.edu;
    const tPh3 = thresholds.ph3;
    const tCc3 = thresholds.cc3;

    const classified = new Array(qcRecords.length);
    const counts = {};

    for (let i = 0; i < qcRecords.length; i++) {
      const r = qcRecords[i];
      const dnaNorm = Number.isFinite(r.dnaRaw) ? r.dnaRaw / g1Scale : NaN;
      const eduT = tEdu ? transformValue(r.eduRaw, tEdu.transform, tEdu.cofactor) : NaN;
      const ph3T = tPh3 ? transformValue(r.ph3Raw, tPh3.transform, tPh3.cofactor) : NaN;
      const cc3T = tCc3 ? transformValue(r.cc3Raw, tCc3.transform, tCc3.cofactor) : NaN;

      const eduPos = tEdu && Number.isFinite(eduT) ? eduT >= tEdu.thresholdTransformed : false;
      const ph3Pos = tPh3 && Number.isFinite(ph3T) ? ph3T >= tPh3.thresholdTransformed : false;
      const cc3Pos = tCc3 && Number.isFinite(cc3T) ? cc3T >= tCc3.thresholdTransformed : false;

      let phase = 'Ambiguous';
      let reason = 'unassigned';

      if (!r.qcPassed) {
        phase = 'QC_Failed';
        reason = r.qcReason;
      } else if (!Number.isFinite(dnaNorm)) {
        phase = 'Ambiguous';
        reason = 'missing_dna_norm';
      } else if (eduPos && ph3Pos) {
        phase = 'Marker_Conflict';
        reason = 'dual_edu_ph3_positive';
      } else if (dnaNorm < cfg.subG1Max) {
        phase = 'Sub-G1';
        reason = cc3Pos ? 'sub_g1_with_cc3_positive' : 'sub_g1_dna_content';
      } else if (dnaNorm >= cfg.polyploidMin) {
        phase = 'Polyploid';
        reason = 'dna_gt_4c';
      } else if (ph3Pos && dnaNorm >= cfg.mDnaMin && dnaNorm <= cfg.mDnaMax) {
        phase = 'M';
        reason = 'ph3_pos_4c_dna';
      } else if (ph3Pos && dnaNorm < cfg.mDnaMin) {
        phase = 'Marker_Conflict';
        reason = 'ph3_pos_low_dna';
      } else if (eduPos && dnaNorm >= cfg.sDnaMin && dnaNorm <= cfg.sDnaMax) {
        if (cfg.subdivideS) {
          phase = dnaNorm < cfg.earlySMax ? 'Early S' : dnaNorm < cfg.midSMax ? 'Mid S' : 'Late S';
        } else {
          phase = 'S';
        }
        reason = 'edu_positive_s_dna';
      } else if (dnaNorm >= cfg.g1Min && dnaNorm <= cfg.g1Max) {
        phase = 'G0/G1';
        reason = '2c_dna_edu_neg_ph3_neg';
      } else if (dnaNorm >= cfg.g2Min && dnaNorm <= cfg.g2Max) {
        phase = 'G2';
        reason = '4c_dna_edu_neg_ph3_neg';
      } else if (dnaNorm > cfg.g1Max && dnaNorm < cfg.g2Min) {
        phase = 'Intermediate_DNA_EdU_Neg';
        reason = 'intermediate_dna_without_edu';
      } else {
        phase = 'Ambiguous';
        reason = 'boundary_dna_state';
      }

      counts[phase] = (counts[phase] || 0) + 1;
      if (r.qcPassed && cc3Pos) counts['Apoptotic (CC3+)'] = (counts['Apoptotic (CC3+)'] || 0) + 1;

      classified[i] = Object.assign({}, r, {
        dnaNorm: Number.isFinite(dnaNorm) ? Math.round(dnaNorm * 10000) / 10000 : NaN,
        eduT,
        ph3T,
        cc3T,
        eduPos,
        ph3Pos,
        cc3Pos,
        phase,
        apoptotic: cc3Pos,
        reason,
      });
    }

    const qcPassedTotal = classified.filter((c) => c.qcPassed).length;
    const percentages = {};
    for (const k of Object.keys(counts)) {
      percentages[k] = qcPassedTotal > 0 ? Math.round((counts[k] / qcPassedTotal) * 10000) / 100 : 0;
    }

    return { cells: classified, counts, percentages, qcPassedTotal, totalCells: classified.length };
  }

  function isSPhase(ph) {
    return ph === 'S' || ph === 'Early S' || ph === 'Mid S' || ph === 'Late S';
  }

  /**
   * Compute Well-Level and Treatment-Level Summaries with Explicit Denominators.
   */
  function summarizeWellsAndTreatments(classifiedCells, plateMap, denominator) {
    const denomMode = denominator || 'qc_passed';
    const byWell = new Map();
    for (let i = 0; i < classifiedCells.length; i++) {
      const c = classifiedCells[i];
      if (!byWell.has(c.wellId)) byWell.set(c.wellId, []);
      byWell.get(c.wellId).push(c);
    }

    const wells = [];
    for (const [wid, arr] of byWell.entries()) {
      const ann = (plateMap && plateMap[wid]) || {};
      const total = arr.length;
      const qcArr = arr.filter((c) => c.qcPassed);
      const qcN = qcArr.length;
      const nonApopArr = qcArr.filter((c) => !c.apoptotic);
      const classifiableArr = qcArr.filter(
        (c) => c.phase === 'G0/G1' || isSPhase(c.phase) || c.phase === 'G2' || c.phase === 'M' || c.phase === 'Sub-G1' || c.phase === 'Polyploid'
      );

      let denomArr = qcArr;
      if (denomMode === 'all_detected') denomArr = arr;
      else if (denomMode === 'non_apoptotic') denomArr = nonApopArr;
      else if (denomMode === 'classifiable') denomArr = classifiableArr;
      const denom = Math.max(1, denomArr.length);

      const countOf = (pred) => denomArr.filter(pred).length;
      const cG1 = countOf((c) => c.phase === 'G0/G1');
      const cS = countOf((c) => isSPhase(c.phase));
      const cG2 = countOf((c) => c.phase === 'G2');
      const cM = countOf((c) => c.phase === 'M');
      const cSub = countOf((c) => c.phase === 'Sub-G1');
      const cPoly = countOf((c) => c.phase === 'Polyploid');
      const cApop = qcArr.filter((c) => c.apoptotic).length;
      const cEdu = qcArr.filter((c) => c.eduPos).length;
      const cPh3 = qcArr.filter((c) => c.ph3Pos).length;

      const pct = (n, d) => Math.round((n / Math.max(1, d)) * 10000) / 100;

      wells.push({
        wellId: wid,
        cellLine: ann.cellLine || 'Default',
        compound: ann.compound || 'Unmapped',
        concentration: ann.concentration != null ? ann.concentration : null,
        concentrationUnit: ann.concentrationUnit || 'uM',
        controlType: ann.controlType || 'treatment',
        timePoint: ann.timePoint || '24h',
        bioRep: ann.bioRep || 'BR1',
        totalCells: total,
        qcPassedCells: qcN,
        qcPassRatePct: pct(qcN, total),
        denominatorCount: denomArr.length,
        countG0G1: cG1,
        countS: cS,
        countG2: cG2,
        countM: cM,
        countSubG1: cSub,
        countPolyploid: cPoly,
        countApoptotic: cApop,
        pctG0G1: pct(cG1, denom),
        pctS: pct(cS, denom),
        pctG2: pct(cG2, denom),
        pctM: pct(cM, denom),
        pctSubG1: pct(cSub, denom),
        pctPolyploid: pct(cPoly, denom),
        pctApoptotic: pct(cApop, Math.max(1, qcN)),
        pctEduPos: pct(cEdu, Math.max(1, qcN)),
        pctPh3Pos: pct(cPh3, Math.max(1, qcN)),
        meanDnaNorm: Math.round(mean(qcArr.map((c) => c.dnaNorm).filter(Number.isFinite)) * 1000) / 1000,
        meanEdu: Math.round(mean(qcArr.map((c) => c.eduRaw).filter(Number.isFinite)) * 10) / 10,
      });
    }
    wells.sort((a, b) => a.wellId.localeCompare(b.wellId));

    // Group treatments
    const grpMap = new Map();
    for (const w of wells) {
      const k = `${w.cellLine}|||${w.compound}|||${w.concentration == null ? 'NA' : w.concentration}|||${w.controlType}`;
      if (!grpMap.has(k)) grpMap.set(k, []);
      grpMap.get(k).push(w);
    }

    const treatments = [];
    for (const ws of grpMap.values()) {
      const f = ws[0];
      const mOf = (k) => Math.round(mean(ws.map((x) => x[k])) * 100) / 100;
      const sdOf = (k) => Math.round(std(ws.map((x) => x[k])) * 100) / 100;
      treatments.push({
        cellLine: f.cellLine,
        compound: f.compound,
        concentration: f.concentration,
        concentrationUnit: f.concentrationUnit,
        controlType: f.controlType,
        nWells: ws.length,
        meanQcPassedCells: Math.round(mean(ws.map((x) => x.qcPassedCells)) * 10) / 10,
        meanPctG0G1: mOf('pctG0G1'),
        sdPctG0G1: sdOf('pctG0G1'),
        meanPctS: mOf('pctS'),
        sdPctS: sdOf('pctS'),
        meanPctG2: mOf('pctG2'),
        sdPctG2: sdOf('pctG2'),
        meanPctM: mOf('pctM'),
        sdPctM: sdOf('pctM'),
        meanPctSubG1: mOf('pctSubG1'),
        meanPctPolyploid: mOf('pctPolyploid'),
        meanPctApoptotic: mOf('pctApoptotic'),
        sdPctApoptotic: sdOf('pctApoptotic'),
      });
    }
    treatments.sort((a, b) => {
      if (a.controlType === 'vehicle' && b.controlType !== 'vehicle') return -1;
      if (b.controlType === 'vehicle' && a.controlType !== 'vehicle') return 1;
      return a.compound.localeCompare(b.compound) || (a.concentration || 0) - (b.concentration || 0);
    });

    return { denominator: denomMode, wells, treatments };
  }

  /**
   * 3D Spheroid / Organoid Spatial Profiler: per-organoid heterogeneity, Core vs Periphery,
   * and Z-depth optical fluorescence attenuation diagnostics (without unvalidated depth correction).
   */
  function analyze3DOrganoids(classifiedCells, plateMap) {
    const spatialCells = classifiedCells.filter((c) => c.qcPassed && c.organoidId && Number.isFinite(c.zPos));
    if (!spatialCells.length) {
      return { available: false, reason: 'No organoid ID and Z-position measurements found in this dataset.' };
    }

    const byOrg = new Map();
    for (const c of spatialCells) {
      const k = `${c.wellId}::${c.organoidId}`;
      if (!byOrg.has(k)) byOrg.set(k, []);
      byOrg.get(k).push(c);
    }

    const organoids = [];
    let coreTotal = 0;
    let coreS = 0;
    let coreApop = 0;
    let rimTotal = 0;
    let rimS = 0;
    let rimApop = 0;
    const zVals = [];
    const dapiVals = [];

    for (const [k, arr] of byOrg.entries()) {
      const [wellId, organoidId] = k.split('::');
      const ann = (plateMap && plateMap[wellId]) || {};
      const cx = mean(arr.map((c) => c.xPos).filter(Number.isFinite));
      const cy = mean(arr.map((c) => c.yPos).filter(Number.isFinite));
      const cz = mean(arr.map((c) => c.zPos).filter(Number.isFinite));

      const dists = arr.map((c) =>
        Number.isFinite(c.xPos) && Number.isFinite(c.yPos)
          ? Math.sqrt(Math.pow(c.xPos - cx, 2) + Math.pow(c.yPos - cy, 2) + Math.pow(c.zPos - cz, 2))
          : 0
      );
      const maxR = Math.max(1e-6, ...dists);
      for (let i = 0; i < arr.length; i++) {
        const rNorm = dists[i] / maxR;
        const c = arr[i];
        zVals.push(c.zPos);
        dapiVals.push(c.dnaRaw);
        if (rNorm >= 0.65) {
          rimTotal++;
          if (isSPhase(c.phase)) rimS++;
          if (c.apoptotic) rimApop++;
        } else {
          coreTotal++;
          if (isSPhase(c.phase)) coreS++;
          if (c.apoptotic) coreApop++;
        }
      }

      const n = arr.length;
      organoids.push({
        organoidId,
        wellId,
        compound: ann.compound || 'Unmapped',
        concentration: ann.concentration,
        cellCount: n,
        pctG0G1: Math.round((arr.filter((c) => c.phase === 'G0/G1').length / n) * 1000) / 10,
        pctS: Math.round((arr.filter((c) => isSPhase(c.phase)).length / n) * 1000) / 10,
        pctM: Math.round((arr.filter((c) => c.phase === 'M').length / n) * 1000) / 10,
        pctApoptotic: Math.round((arr.filter((c) => c.apoptotic).length / n) * 1000) / 10,
      });
    }

    // Pearson correlation of Z-depth vs DAPI intensity
    const mz = mean(zVals);
    const md = mean(dapiVals);
    let num = 0;
    let dz2 = 0;
    let dd2 = 0;
    for (let i = 0; i < zVals.length; i++) {
      const a = zVals[i] - mz;
      const b = dapiVals[i] - md;
      num += a * b;
      dz2 += a * a;
      dd2 += b * b;
    }
    const zDapiCorr = dz2 > 0 && dd2 > 0 ? Math.round((num / Math.sqrt(dz2 * dd2)) * 1000) / 1000 : 0;

    // Organoid-to-organoid S-phase CV% within DMSO controls
    const dmsoOrgs = organoids.filter((o) => o.compound === 'DMSO');
    const sArr = (dmsoOrgs.length >= 2 ? dmsoOrgs : organoids).map((o) => o.pctS);
    const orgCvPct = mean(sArr) > 0 ? Math.round((std(sArr) / mean(sArr)) * 1000) / 10 : 0;

    return {
      available: true,
      organoidCount: organoids.length,
      spatialCellCount: spatialCells.length,
      organoidSPhaseCvPct: orgCvPct,
      radialSummary: {
        peripheryCells: rimTotal,
        peripheryPctS: rimTotal ? Math.round((rimS / rimTotal) * 1000) / 10 : 0,
        peripheryPctApoptotic: rimTotal ? Math.round((rimApop / rimTotal) * 1000) / 10 : 0,
        coreCells: coreTotal,
        corePctS: coreTotal ? Math.round((coreS / coreTotal) * 1000) / 10 : 0,
        corePctApoptotic: coreTotal ? Math.round((coreApop / coreTotal) * 1000) / 10 : 0,
      },
      zDepthAttenuation: {
        pearsonR: zDapiCorr,
        warning:
          zDapiCorr < -0.15
            ? `Significant negative Z-depth vs DAPI correlation (r = ${zDapiCorr}). Optical attenuation detected at deeper imaging planes — no unvalidated automatic depth correction applied.`
            : `Z-depth vs DAPI correlation r = ${zDapiCorr} (minimal optical attenuation).`,
        sampleZ: zVals.filter((_, i) => i % Math.max(1, Math.floor(zVals.length / 600)) === 0),
        sampleDapi: dapiVals.filter((_, i) => i % Math.max(1, Math.floor(dapiVals.length / 600)) === 0),
      },
      organoids,
    };
  }

  /**
   * Read-Only Local Deterministic Scientific Brief (zero external AI).
   */
  function generateScientificBrief(summaries, pharmacology, dnaCalibration, qcSummary) {
    const treatments = summaries.treatments || [];
    const veh = treatments.find((t) => t.controlType === 'vehicle') || treatments.find((t) => t.controlType === 'untreated');
    const observations = [];

    if (veh) {
      for (const t of treatments) {
        if (t === veh) continue;
        const dG1 = Math.round((t.meanPctG0G1 - veh.meanPctG0G1) * 10) / 10;
        const dS = Math.round((t.meanPctS - veh.meanPctS) * 10) / 10;
        const dG2 = Math.round((t.meanPctG2 - veh.meanPctG2) * 10) / 10;
        const dM = Math.round((t.meanPctM - veh.meanPctM) * 10) / 10;
        const dApop = Math.round((t.meanPctApoptotic - veh.meanPctApoptotic) * 10) / 10;

        let tentative = null;
        let followUp = null;
        if (dG1 >= 15 && dS <= -12) {
          tentative = 'Consistent with G1/S transition blockade or cytostatic G0/G1 accumulation (e.g., CDK4/6 inhibition).';
          followUp = 'Confirm RB phosphorylation (p-RB S807/811) and Ki67 loss across time points.';
        } else if (dM >= 15) {
          tentative = 'Consistent with mitotic arrest (e.g., spindle assembly checkpoint activation / microtubule disruption).';
          followUp = 'Evaluate spindle morphology (alpha-tubulin) and mitotic slippage kinetics.';
        } else if (dG2 >= 18 && dM <= 2) {
          tentative = 'Consistent with G2/M checkpoint arrest preventing mitotic entry (e.g., CDK1/WEE1/CHK1 axis).';
          followUp = 'Assess p-CDK1 (Y15) and DNA-damage markers (gamma-H2AX / 53BP1).';
        } else if (dApop >= 20) {
          tentative = 'Strong Cleaved Caspase-3+ induction consistent with cytotoxic apoptosis.';
          followUp = 'Distinguish primary cytotoxicity vs secondary cell-cycle arrest using time-course Annexin V / T0 growth metrics.';
        } else if (dS >= 12) {
          tentative = 'Consistent with S-phase accumulation or replication stress.';
          followUp = 'Evaluate replication fork stress (p-RPA32, gamma-H2AX) and EdU intensity distribution.';
        }

        if (tentative) {
          const label = t.concentration != null ? `${t.compound} (${t.concentration} ${t.concentrationUnit})` : t.compound;
          observations.push({
            treatment: label,
            cellLine: t.cellLine,
            observedShift: `ΔG0/G1 ${dG1 >= 0 ? '+' : ''}${dG1}%, ΔS ${dS >= 0 ? '+' : ''}${dS}%, ΔG2 ${dG2 >= 0 ? '+' : ''}${dG2}%, ΔM ${dM >= 0 ? '+' : ''}${dM}%, ΔCC3+ ${dApop >= 0 ? '+' : ''}${dApop}% vs ${veh.compound}`,
            tentativeInterpretation: tentative,
            recommendedFollowUp: followUp,
          });
        }
      }
    }

    return {
      mode: '100% Local Deterministic (External AI Disabled)',
      qcSummary,
      dnaCalibration: dnaCalibration
        ? { g1PeakRaw: dnaCalibration.g1PeakRaw, g2ToG1Ratio: dnaCalibration.g2ToG1Ratio, g1CvPct: dnaCalibration.g1CvPct, modelStatus: dnaCalibration.modelStatus }
        : null,
      potencyHighlights: (pharmacology && pharmacology.fits ? pharmacology.fits : [])
        .filter((f) => f.fitSucceeded)
        .map((f) => ({
          compound: f.compound,
          cellLine: f.cellLine,
          endpoint: f.endpoint,
          ec50nM: f.relativeEc50nM,
          rSquared: f.rSquared,
          gi50uM: f.gi50uM,
          gr50uM: f.gr50uM,
        })),
      observations: observations.slice(0, 12),
      limitations: SCIENTIFIC_LIMITATIONS,
    };
  }

  const api = {
    POPULATION_COLORS,
    SCIENTIFIC_LIMITATIONS,
    transformValue,
    inverseTransform,
    evaluateQC,
    calibrateDNA,
    estimateMarkerThreshold,
    classifyCells,
    summarizeWellsAndTreatments,
    analyze3DOrganoids,
    generateScientificBrief,
  };

  root.OncoLabProfiler = root.OncoLabProfiler || {};
  root.OncoLabProfiler.AnalysisEngine = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
