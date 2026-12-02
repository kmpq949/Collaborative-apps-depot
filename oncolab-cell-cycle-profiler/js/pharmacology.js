/**
 * OncoLab Studio — Replicate-Aware 4PL / 3PL Concentration-Response Pharmacology Engine
 *
 * Scientific invariants:
 * - Experimental unit is strictly individual WELLS (never single cells).
 * - Relative EC50/IC50 is fitted on log10 concentration scale via bounded multi-start Nelder-Mead.
 * - Absolute IC50/EC50 is withheld whenever the curve fails to cross the requested threshold.
 * - GI50/Gmax and Hafner GR50/GRmax are computed ONLY when explicit Time-Zero (T0) baseline counts are provided.
 */
(function (root) {
  'use strict';

  function eval4pl(logC, bottom, top, logEc50, hill, decreasing) {
    const exponent = (decreasing ? 1 : -1) * hill * (logC - logEc50);
    const clamped = Math.max(-50, Math.min(50, exponent));
    return bottom + (top - bottom) / (1 + Math.pow(10, clamped));
  }

  function nelderMead(fn, x0, maxIter) {
    const n = x0.length;
    const simplex = [x0.slice()];
    for (let i = 0; i < n; i++) {
      const pt = x0.slice();
      pt[i] = pt[i] !== 0 ? pt[i] * 1.15 : 0.25;
      simplex.push(pt);
    }
    let vals = simplex.map(fn);

    for (let iter = 0; iter < (maxIter || 600); iter++) {
      const order = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
      const orderedS = order.map((o) => simplex[o[1]]);
      const orderedV = order.map((o) => o[0]);
      for (let i = 0; i <= n; i++) {
        simplex[i] = orderedS[i];
        vals[i] = orderedV[i];
      }
      if (vals[n] - vals[0] < 1e-10) break;

      const centroid = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) centroid[j] += simplex[i][j] / n;
      }

      const xr = centroid.map((c, j) => c + (c - simplex[n][j]));
      const vr = fn(xr);
      if (vr < vals[0]) {
        const xe = centroid.map((c, j) => c + 2 * (xr[j] - c));
        const ve = fn(xe);
        if (ve < vr) {
          simplex[n] = xe;
          vals[n] = ve;
        } else {
          simplex[n] = xr;
          vals[n] = vr;
        }
      } else if (vr < vals[n - 1]) {
        simplex[n] = xr;
        vals[n] = vr;
      } else {
        const xc = centroid.map((c, j) => c + 0.5 * (simplex[n][j] - c));
        const vc = fn(xc);
        if (vc < vals[n]) {
          simplex[n] = xc;
          vals[n] = vc;
        } else {
          for (let i = 1; i <= n; i++) {
            simplex[i] = simplex[i].map((v, j) => simplex[0][j] + 0.5 * (v - simplex[0][j]));
            vals[i] = fn(simplex[i]);
          }
        }
      }
    }
    return { x: simplex[0], fx: vals[0] };
  }

  function fitSeries4PL(points, opts) {
    const options = opts || {};
    const valid = points.filter((p) => Number.isFinite(p.conc) && p.conc > 0 && Number.isFinite(p.resp));
    const uniqueConcs = Array.from(new Set(valid.map((p) => p.conc))).sort((a, b) => a - b);
    if (uniqueConcs.length < 4) {
      return {
        fitSucceeded: false,
        reason: `At least 4 distinct positive concentrations are required (found ${uniqueConcs.length}).`,
        nPoints: valid.length,
        nConcentrations: uniqueConcs.length,
      };
    }

    const logC = valid.map((p) => Math.log10(p.conc));
    const y = valid.map((p) => p.resp);
    const minLog = Math.min(...logC);
    const maxLog = Math.max(...logC);
    const yMin = Math.min(...y);
    const yMax = Math.max(...y);
    const ySpan = Math.max(1e-6, yMax - yMin);

    // Infer direction if auto
    let decreasing = true;
    if (options.direction === 'increasing') {
      decreasing = false;
    } else if (options.direction === 'decreasing') {
      decreasing = true;
    } else {
      const lowY = valid.filter((p) => p.conc <= uniqueConcs[1]).reduce((s, p) => s + p.resp, 0);
      const highY = valid.filter((p) => p.conc >= uniqueConcs[uniqueConcs.length - 2]).reduce((s, p) => s + p.resp, 0);
      const lowN = valid.filter((p) => p.conc <= uniqueConcs[1]).length || 1;
      const highN = valid.filter((p) => p.conc >= uniqueConcs[uniqueConcs.length - 2]).length || 1;
      decreasing = lowY / lowN >= highY / highN;
    }

    const use3pl = options.model === '3pl';
    const fixedHill = 1.0;

    const lossFn = (params) => {
      const bottom = params[0];
      const top = params[1];
      const logEc = params[2];
      const hill = use3pl ? fixedHill : params[3];
      if (top < bottom) return 1e12 + (bottom - top) * 1e6;
      if (hill < 0.25 || hill > 6.0) return 1e12 + Math.abs(hill - 1.5) * 1e6;
      if (logEc < minLog - 2.0 || logEc > maxLog + 2.0) return 1e12 + Math.abs(logEc) * 1e6;
      if (bottom < yMin - ySpan * 0.5 || top > yMax + ySpan * 0.5) return 1e12;
      let sse = 0;
      for (let i = 0; i < y.length; i++) {
        const pred = eval4pl(logC[i], bottom, top, logEc, hill, decreasing);
        const d = y[i] - pred;
        sse += d * d;
      }
      return sse;
    };

    let best = null;
    const midLog = 0.5 * (minLog + maxLog);
    const starts = [
      [yMin, yMax, midLog, 1.3],
      [yMin, yMax, minLog + 0.3 * (maxLog - minLog), 1.0],
      [yMin, yMax, minLog + 0.7 * (maxLog - minLog), 1.6],
    ];
    for (const st of starts) {
      const x0 = use3pl ? st.slice(0, 3) : st;
      const res = nelderMead(lossFn, x0, 800);
      if (!best || res.fx < best.fx) best = res;
    }

    const bottom = best.x[0];
    const top = best.x[1];
    const logEc50 = best.x[2];
    const hill = use3pl ? fixedHill : best.x[3];
    const ec50uM = Math.pow(10, logEc50);
    const ec50nM = ec50uM * 1000;

    const meanY = y.reduce((a, b) => a + b, 0) / y.length;
    let ssTot = 0;
    let ssRes = 0;
    const observedPoints = valid.map((p, i) => {
      const pred = eval4pl(logC[i], bottom, top, logEc50, hill, decreasing);
      const resid = p.resp - pred;
      ssRes += resid * resid;
      ssTot += (p.resp - meanY) * (p.resp - meanY);
      return { wellId: p.wellId, conc: p.conc, resp: p.resp, pred, residual: resid };
    });
    const r2 = ssTot > 1e-12 ? Math.max(0, 1 - ssRes / ssTot) : 0;
    const rmse = Math.sqrt(ssRes / Math.max(1, y.length));

    // Trapezoidal AUC over log10 concentration grid
    const curveConc = [];
    const curveResp = [];
    const steps = 60;
    let auc = 0;
    for (let i = 0; i <= steps; i++) {
      const lc = minLog + (i / steps) * (maxLog - minLog);
      const c = Math.pow(10, lc);
      const r = eval4pl(lc, bottom, top, logEc50, hill, decreasing);
      curveConc.push(c);
      curveResp.push(r);
      if (i > 0) {
        auc += 0.5 * (curveResp[i] + curveResp[i - 1]) * ((maxLog - minLog) / steps);
      }
    }

    // Approximate 95% CI on log10(EC50) via numerical Hessian curvature
    const eps = 1e-3;
    const f0 = lossFn(best.x);
    const xp = best.x.slice();
    const xm = best.x.slice();
    xp[2] += eps;
    xm[2] -= eps;
    const d2 = (lossFn(xp) - 2 * f0 + lossFn(xm)) / (eps * eps);
    const dof = Math.max(1, y.length - (use3pl ? 3 : 4));
    const sigma2 = ssRes / dof;
    let ciLow = null;
    let ciHigh = null;
    if (d2 > 1e-9 && Number.isFinite(sigma2)) {
      const seLogEc = Math.sqrt((2 * sigma2) / d2);
      if (Number.isFinite(seLogEc) && seLogEc < 3.0) {
        ciLow = Math.pow(10, logEc50 - 1.96 * seLogEc);
        ciHigh = Math.pow(10, logEc50 + 1.96 * seLogEc);
      }
    }

    // Absolute potency guardrail
    let absReached = false;
    let absPotencyuM = null;
    if (options.absoluteThreshold != null && Number.isFinite(options.absoluteThreshold)) {
      const thr = options.absoluteThreshold;
      const inBounds = thr > bottom && thr < top;
      if (inBounds) {
        const ratio = (top - bottom) / (thr - bottom) - 1;
        if (ratio > 0) {
          const logAbs = logEc50 + (decreasing ? 1 : -1) * (Math.log10(ratio) / hill);
          if (logAbs >= minLog && logAbs <= maxLog) {
            absReached = true;
            absPotencyuM = Math.pow(10, logAbs);
          }
        }
      }
    }

    return {
      fitSucceeded: true,
      model: use3pl ? '3pl' : '4pl',
      direction: decreasing ? 'decreasing' : 'increasing',
      nPoints: valid.length,
      nConcentrations: uniqueConcs.length,
      bottom: Math.round(bottom * 1000) / 1000,
      top: Math.round(top * 1000) / 1000,
      emaxFitted: Math.round((decreasing ? bottom : top) * 100) / 100,
      hillSlope: Math.round(hill * 1000) / 1000,
      relativeEc50uM: Number(ec50uM.toPrecision(5)),
      relativeEc50nM: Math.round(ec50nM * 10) / 10,
      ec50Ci95LowuM: ciLow != null ? Number(ciLow.toPrecision(4)) : null,
      ec50Ci95HighuM: ciHigh != null ? Number(ciHigh.toPrecision(4)) : null,
      extrapolated: logEc50 < minLog || logEc50 > maxLog,
      absoluteThreshold: options.absoluteThreshold ?? null,
      absoluteThresholdReached: absReached,
      absolutePotencyuM: absPotencyuM != null ? Number(absPotencyuM.toPrecision(4)) : null,
      aucLog10: Math.round(auc * 100) / 100,
      rSquared: Math.round(r2 * 10000) / 10000,
      rmse: Math.round(rmse * 1000) / 1000,
      observedPoints,
      curve: { conc: curveConc, resp: curveResp },
    };
  }

  /**
   * Run replicate-aware well-level pharmacology across all multi-dose compounds.
   * Computes GI50 & Hafner GR50/GRmax strictly when explicit T0 baseline count > 0 is provided.
   */
  function runPharmacologyAnalysis(wellSummaries, options) {
    const opts = options || {};
    const endpoint = opts.endpoint || 'pctS';
    const t0 = opts.t0BaselineCount != null && Number(opts.t0BaselineCount) > 0 ? Number(opts.t0BaselineCount) : null;

    // Group by cellLine + compound
    const groups = new Map();
    const vehicleCounts = {};
    for (const w of wellSummaries) {
      if (w.controlType === 'vehicle' || w.controlType === 'untreated') {
        const cl = w.cellLine || 'Default';
        vehicleCounts[cl] = vehicleCounts[cl] || [];
        vehicleCounts[cl].push(w.qcPassedCells);
      }
      if (!w.compound || w.controlType === 'vehicle' || w.controlType === 'untreated' || w.controlType === 'excluded') {
        continue;
      }
      if (w.concentration == null || w.concentration <= 0) continue;
      const key = `${w.cellLine || 'Default'}|||${w.compound}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    }

    const fits = [];
    for (const [key, ws] of groups.entries()) {
      const [cellLine, compound] = key.split('|||');
      const pts = ws.map((w) => ({ wellId: w.wellId, conc: w.concentration, resp: w[endpoint] }));
      const fit = fitSeries4PL(pts, opts);
      fit.cellLine = cellLine;
      fit.compound = compound;
      fit.endpoint = endpoint;
      fit.gi50uM = null;
      fit.gr50uM = null;
      fit.grmax = null;

      if (t0 !== null) {
        const vehArr = vehicleCounts[cellLine] || [];
        const xCtrl = vehArr.length ? vehArr.reduce((a, b) => a + b, 0) / vehArr.length : null;
        if (xCtrl && xCtrl > t0) {
          // Compute GI (%) and Hafner GR per well
          const giPts = ws.map((w) => {
            const x = w.qcPassedCells;
            const gi = x >= t0 ? 100 * ((x - t0) / (xCtrl - t0)) : 100 * ((x - t0) / t0);
            return { wellId: w.wellId, conc: w.concentration, resp: gi };
          });
          const grPts = ws.map((w) => {
            const x = Math.max(1, w.qcPassedCells);
            const gr = Math.pow(2, Math.log2(x / t0) / Math.log2(xCtrl / t0)) - 1;
            return { wellId: w.wellId, conc: w.concentration, resp: gr };
          });
          const giFit = fitSeries4PL(giPts, { direction: 'decreasing', model: '4pl', absoluteThreshold: 50 });
          const grFit = fitSeries4PL(grPts, { direction: 'decreasing', model: '4pl', absoluteThreshold: 0.5 });
          fit.gi50uM = giFit.fitSucceeded && giFit.absoluteThresholdReached ? giFit.absolutePotencyuM : null;
          fit.gr50uM = grFit.fitSucceeded && grFit.absoluteThresholdReached ? grFit.absolutePotencyuM : null;
          fit.grmax = Math.round(Math.min(...grPts.map((p) => p.resp)) * 1000) / 1000;
        }
      }

      fits.push(fit);
    }

    fits.sort((a, b) => (a.fitSucceeded === b.fitSucceeded ? (a.relativeEc50nM || 1e9) - (b.relativeEc50nM || 1e9) : a.fitSucceeded ? -1 : 1));

    return {
      endpoint,
      unit: 'well_replicates',
      t0Provided: t0 !== null,
      t0BaselineCount: t0,
      gi50Policy: t0 !== null
        ? `Time-Zero (T0 = ${t0} cells/well) supplied — true GI50 and Hafner GR50/GRmax computed where threshold is crossed.`
        : 'GI50/GR50 withheld — requires explicit Time-Zero (T0) measurements (never computed from endpoint DMSO normalization alone).',
      fits,
      fitsSucceeded: fits.filter((f) => f.fitSucceeded).length,
    };
  }

  const api = {
    eval4pl,
    fitSeries4PL,
    runPharmacologyAnalysis,
  };

  root.OncoLabProfiler = root.OncoLabProfiler || {};
  root.OncoLabProfiler.Pharmacology = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
