/* PhenoPilot HCI — Scientific Statistics, Guardrails & Phenotypic Clustering Engine
 * Includes Z', SSMD, S/B, robust z-score, Welch t-test / BH-FDR q-value,
 * multi-start 4PL EC50/IC50 with residual bootstrap 95% CI & honest refusal rules,
 * edge-effect audit, cytotoxicity confounder detection, PCA + loadings, and K-Means.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  const finite = (a) => (a || []).filter((x) => Number.isFinite(x));
  const mean = (a) => { const v = finite(a); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN; };
  const sd = (a) => {
    const v = finite(a);
    if (v.length < 2) return NaN;
    const m = mean(v);
    return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / (v.length - 1));
  };
  const quantile = (a, q) => {
    const v = finite(a).sort((x, y) => x - y);
    if (!v.length) return NaN;
    const p = q * (v.length - 1), lo = Math.floor(p), hi = Math.ceil(p);
    return v[lo] + (v[hi] - v[lo]) * (p - lo);
  };
  const median = (a) => quantile(a, 0.5);
  const mad = (a) => {
    const v = finite(a);
    if (!v.length) return NaN;
    const m = median(v);
    return median(v.map((x) => Math.abs(x - m)));
  };

  function corr(x, y) {
    const n = Math.min(x.length, y.length);
    const xs = [], ys = [];
    for (let i = 0; i < n; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) { xs.push(x[i]); ys.push(y[i]); }
    if (xs.length < 3) return NaN;
    const mx = mean(xs), my = mean(ys);
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < xs.length; i++) {
      const a = xs[i] - mx, b = ys[i] - my;
      num += a * b; dx += a * a; dy += b * b;
    }
    return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : 0;
  }

  function zPrime(pos, neg) {
    const p = finite(pos), n = finite(neg);
    if (p.length < 3 || n.length < 3) return NaN;
    const mp = mean(p), mn = mean(n), sp = sd(p), sn = sd(n);
    const diff = Math.abs(mp - mn);
    if (diff < 1e-12) return -Infinity;
    return 1 - (3 * (sp + sn)) / diff;
  }

  function ssmd(pos, neg) {
    const p = finite(pos), n = finite(neg);
    if (p.length < 2 || n.length < 2) return NaN;
    const denom = Math.sqrt(sd(p) ** 2 + sd(n) ** 2);
    return denom > 1e-12 ? (mean(p) - mean(n)) / denom : 0;
  }

  function signalToBg(pos, neg) {
    const p = finite(pos), n = finite(neg);
    if (!p.length || !n.length) return NaN;
    const mn = mean(n);
    return Math.abs(mn) > 1e-9 ? mean(p) / mn : NaN;
  }

  function robustZ(values, ref) {
    const r = finite(ref);
    const med = median(r);
    const scale = 1.4826 * mad(r);
    const z = values.map((v) => (!Number.isFinite(v) ? NaN : scale > 1e-12 ? (v - med) / scale : 0));
    return { z, med, scale };
  }

  // Error function approximation for two-sided p-value from z-score
  function erf(x) {
    const s = x < 0 ? -1 : 1, a = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * a);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
    return s * y;
  }
  const zToP = (z) => (Number.isFinite(z) ? Math.max(1e-15, Math.min(1, 1 - erf(Math.abs(z) / Math.SQRT2))) : 1);

  /** Benjamini-Hochberg False Discovery Rate adjustment. */
  function bhFDR(pVals) {
    const n = pVals.length;
    if (!n) return [];
    const idx = pVals.map((p, i) => ({ p: Number.isFinite(p) ? p : 1, i })).sort((a, b) => a.p - b.p);
    const q = new Array(n).fill(1);
    let minNext = 1;
    for (let k = n - 1; k >= 0; k--) {
      const adj = Math.min(minNext, (idx[k].p * n) / (k + 1));
      minNext = adj;
      q[idx[k].i] = Math.min(1, adj);
    }
    return q;
  }

  /** Detect systematic positional edge drift between outer border and interior wells. */
  function edgeEffectTest(borderVals, interiorVals) {
    const b = finite(borderVals), i = finite(interiorVals);
    if (b.length < 4 || i.length < 4) return { tested: false, flagged: false, reason: 'Too few border or interior wells.' };
    const mb = median(b), mi = median(i);
    const pooled = 1.4826 * mad(b.concat(i)) || sd(b.concat(i)) || 1e-6;
    const shiftZ = (mb - mi) / pooled;
    const se = Math.sqrt((sd(b) || pooled) ** 2 / b.length + (sd(i) || pooled) ** 2 / i.length) || 1e-6;
    const p = zToP((mb - mi) / se);
    return {
      tested: true,
      borderMedian: +mb.toFixed(3),
      interiorMedian: +mi.toFixed(3),
      shiftZ: +shiftZ.toFixed(2),
      pValue: +p.toFixed(4),
      flagged: p < 0.01 && Math.abs(shiftZ) > 0.65
    };
  }

  /** Deterministic PRNG for bootstrap reproducibility. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const eval4PL = (x, p) => {
    const [bot, top, logEc, hill] = p;
    const ec = Math.pow(10, logEc);
    return bot + (top - bot) / (1 + Math.pow(ec / Math.max(x, 1e-18), hill));
  };

  /** Nelder-Mead optimizer for 4PL fit (params: [bottom, top, log10(EC50), hill]). */
  function nelderMead(fn, init, steps = 260) {
    const n = init.length;
    const simplex = [init.slice()];
    for (let i = 0; i < n; i++) {
      const p = init.slice();
      p[i] += Math.abs(p[i]) > 1e-4 ? 0.18 * Math.abs(p[i]) : 0.25;
      simplex.push(p);
    }
    let vals = simplex.map(fn);
    for (let it = 0; it < steps; it++) {
      const order = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
      const best = simplex[order[0][1]], worst = simplex[order[n][1]], sec = order[n - 1][0];
      const cent = new Array(n).fill(0);
      for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) cent[i] += simplex[order[k][1]][i] / n;
      const refl = cent.map((c, i) => c + 1.0 * (c - worst[i]));
      const fr = fn(refl);
      if (fr >= order[0][0] && fr < sec) { simplex[order[n][1]] = refl; vals[order[n][1]] = fr; }
      else if (fr < order[0][0]) {
        const exp = cent.map((c, i) => c + 2.0 * (refl[i] - c));
        const fe = fn(exp);
        if (fe < fr) { simplex[order[n][1]] = exp; vals[order[n][1]] = fe; }
        else { simplex[order[n][1]] = refl; vals[order[n][1]] = fr; }
      } else {
        const cont = cent.map((c, i) => c + 0.5 * (worst[i] - c));
        const fc = fn(cont);
        if (fc < order[n][0]) { simplex[order[n][1]] = cont; vals[order[n][1]] = fc; }
        else {
          for (let k = 1; k <= n; k++) {
            const idx = order[k][1];
            simplex[idx] = best.map((b, i) => b + 0.5 * (simplex[idx][i] - b));
            vals[idx] = fn(simplex[idx]);
          }
        }
      }
      if (Math.abs(order[n][0] - order[0][0]) < 1e-9) break;
    }
    let bi = 0;
    for (let i = 1; i < vals.length; i++) if (vals[i] < vals[bi]) bi = i;
    return { p: simplex[bi], loss: vals[bi] };
  }

  /** Robust 4PL fit with honest refusal rules and residual bootstrap 95% CI. */
  function fit4PL(concs, ys, bootN = 40) {
    const pts = [];
    for (let i = 0; i < concs.length; i++) {
      if (Number.isFinite(concs[i]) && concs[i] > 0 && Number.isFinite(ys[i])) pts.push({ x: concs[i], y: ys[i] });
    }
    const uniq = [...new Set(pts.map((p) => p.x))].sort((a, b) => a - b);
    if (uniq.length < 5) return { ok: false, reason: `Only ${uniq.length} unique doses (need ≥5 for reliable 4PL fit).` };
    const xMin = uniq[0], xMax = uniq[uniq.length - 1];
    const logMin = Math.log10(xMin), logMax = Math.log10(xMax);
    const yVals = pts.map((p) => p.y);
    const yMin = Math.min(...yVals), yMax = Math.max(...yVals);
    const yMean = mean(yVals);
    const ssTot = yVals.reduce((s, y) => s + (y - yMean) ** 2, 0);
    if (ssTot < 1e-9 || (yMax - yMin) < 1e-6) return { ok: false, reason: 'Flat response — no dynamic range across doses.' };

    // Compare response span to replicate / local jitter
    const byX = uniq.map((d) => pts.filter((p) => p.x === d).map((p) => p.y));
    const medByX = byX.map((g) => median(g));
    const span = Math.max(...medByX) - Math.min(...medByX);
    let noiseEst = 0, noiseN = 0;
    for (const g of byX) if (g.length > 1) { noiseEst += sd(g); noiseN++; }
    if (noiseN > 0 && span < 2.2 * (noiseEst / noiseN)) {
      return { ok: false, reason: 'Response span is indistinguishable from replicate noise.' };
    }

    const lossFn = (p) => {
      const [bot, top, logEc, hill] = p;
      if (Math.abs(hill) < 0.25 || Math.abs(hill) > 6) return 1e18;
      if (logEc < logMin - 1.5 || logEc > logMax + 1.5) return 1e18;
      if (Math.abs(top - bot) > (yMax - yMin) * 4) return 1e18;
      let s = 0;
      for (const pt of pts) {
        const d = pt.y - eval4PL(pt.x, p);
        s += d * d;
      }
      return s;
    };

    const inc = medByX[medByX.length - 1] >= medByX[0];
    const starts = [
      [inc ? yMin : yMax, inc ? yMax : yMin, (logMin + logMax) / 2, 1.0],
      [inc ? yMin : yMax, inc ? yMax : yMin, logMin + (logMax - logMin) * 0.3, 1.2],
      [inc ? yMin : yMax, inc ? yMax : yMin, logMin + (logMax - logMin) * 0.7, 1.2],
      [inc ? yMax : yMin, inc ? yMin : yMax, (logMin + logMax) / 2, -1.0]
    ];
    let best = null;
    for (const st of starts) {
      const r = nelderMead(lossFn, st, 280);
      if (!best || r.loss < best.loss) best = r;
    }
    const r2 = 1 - best.loss / ssTot;
    const ec50 = Math.pow(10, best.p[2]);
    if (!Number.isFinite(ec50) || r2 < 0.55) {
      return { ok: false, reason: `Poor 4PL goodness-of-fit (R² = ${r2.toFixed(2)}).`, r2 };
    }
    if (ec50 < xMin * 0.7 || ec50 > xMax * 1.4) {
      return { ok: false, reason: `Estimated EC50 (${ec50.toPrecision(2)}) lies outside the tested dose range (${xMin}–${xMax}).`, r2 };
    }
    // Check monotonicity / endpoint difference
    const lowFit = eval4PL(xMin, best.p), highFit = eval4PL(xMax, best.p);
    if (Math.abs(highFit - lowFit) < span * 0.4) {
      return { ok: false, reason: 'Fitted curve lacks a clear sigmoidal transition.', r2 };
    }

    // Residual bootstrap 95% confidence interval for EC50
    let ci = [ec50, ec50];
    if (bootN > 0) {
      const pred = pts.map((pt) => eval4PL(pt.x, best.p));
      const resid = pts.map((pt, i) => pt.y - pred[i]);
      const rng = mulberry32(4219);
      const ecs = [];
      for (let b = 0; b < bootN; b++) {
        const by = pred.map((py) => py + resid[Math.floor(rng() * resid.length)]);
        const bLoss = (p) => {
          const [, , logEc, hill] = p;
          if (Math.abs(hill) < 0.25 || Math.abs(hill) > 6 || logEc < logMin - 1 || logEc > logMax + 1) return 1e18;
          let s = 0;
          for (let i = 0; i < pts.length; i++) { const d = by[i] - eval4PL(pts[i].x, p); s += d * d; }
          return s;
        };
        const br = nelderMead(bLoss, best.p, 110);
        const bec = Math.pow(10, br.p[2]);
        if (Number.isFinite(bec) && bec > xMin * 0.1 && bec < xMax * 10) ecs.push(bec);
      }
      if (ecs.length >= 6) {
        ecs.sort((a, b) => a - b);
        ci = [ecs[Math.floor(0.025 * (ecs.length - 1))], ecs[Math.floor(0.975 * (ecs.length - 1))]];
      }
    }

    return {
      ok: true,
      params: best.p,
      bottom: best.p[0],
      top: best.p[1],
      ec50,
      hill: best.p[3],
      r2: +r2.toFixed(4),
      ci,
      xMin,
      xMax,
      points: pts,
      predict: (x) => eval4PL(x, best.p)
    };
  }

  /** Fast power-iteration 2D PCA on standardized feature matrix + feature loadings. */
  function pca(rows, featureNames) {
    const n = rows.length;
    if (n < 3 || !rows[0] || rows[0].length < 2) return null;
    const d = rows[0].length;
    const means = new Array(d).fill(0), stds = new Array(d).fill(0);
    for (let j = 0; j < d; j++) {
      const col = rows.map((r) => (Number.isFinite(r[j]) ? r[j] : 0));
      means[j] = mean(col);
      stds[j] = sd(col) || 1;
    }
    const X = rows.map((r) => r.map((v, j) => (Number.isFinite(v) ? (v - means[j]) / stds[j] : 0)));
    const cov = Array.from({ length: d }, () => new Float64Array(d));
    let totalVar = 0;
    for (let j = 0; j < d; j++) {
      for (let k = j; k < d; k++) {
        let s = 0;
        for (let i = 0; i < n; i++) s += X[i][j] * X[i][k];
        const v = s / Math.max(1, n - 1);
        cov[j][k] = cov[k][j] = v;
      }
      totalVar += cov[j][j];
    }
    const power = (M, seedVec) => {
      let v = seedVec.slice();
      for (let it = 0; it < 60; it++) {
        const w = new Array(d).fill(0);
        for (let j = 0; j < d; j++) for (let k = 0; k < d; k++) w[j] += M[j][k] * v[k];
        const norm = Math.hypot(...w) || 1;
        v = w.map((x) => x / norm);
      }
      const mv = v.map((_, j) => { let s = 0; for (let k = 0; k < d; k++) s += M[j][k] * v[k]; return s; });
      const eig = v.reduce((s, x, j) => s + x * mv[j], 0);
      return { eig: Math.max(0, eig), vec: v };
    };
    const e1 = power(cov, Array.from({ length: d }, (_, j) => Math.sin(j + 1) + 0.5));
    const cov2 = cov.map((r, j) => r.map((val, k) => val - e1.eig * e1.vec[j] * e1.vec[k]));
    const e2 = power(cov2, Array.from({ length: d }, (_, j) => Math.cos(j * 1.7 + 0.3) + 0.4));
    const coords = X.map((r) => [
      r.reduce((s, x, j) => s + x * e1.vec[j], 0),
      r.reduce((s, x, j) => s + x * e2.vec[j], 0)
    ]);
    const varExp = totalVar > 0 ? [e1.eig / totalVar, e2.eig / totalVar] : [0, 0];
    const loadings = (featureNames || []).map((name, j) => ({
      name,
      pc1: +e1.vec[j].toFixed(3),
      pc2: +e2.vec[j].toFixed(3)
    }));
    return { coords, varExp, loadings, vec1: e1.vec, vec2: e2.vec };
  }

  /** Deterministic K-Means++ clustering on 2D/ND coordinates for phenotypic MoA grouping. */
  function kmeans(points, k = 3) {
    const n = points.length;
    if (n <= k) return points.map((_, i) => i);
    const dim = points[0].length;
    const dist2 = (a, b) => { let s = 0; for (let j = 0; j < dim; j++) s += (a[j] - b[j]) ** 2; return s; };
    const cents = [points[0].slice()];
    while (cents.length < k) {
      let bestI = 0, bestD = -1;
      for (let i = 0; i < n; i++) {
        let mn = Infinity;
        for (const c of cents) mn = Math.min(mn, dist2(points[i], c));
        if (mn > bestD) { bestD = mn; bestI = i; }
      }
      cents.push(points[bestI].slice());
    }
    const labels = new Array(n).fill(0);
    for (let it = 0; it < 25; it++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        let bi = 0, bd = Infinity;
        for (let c = 0; c < k; c++) { const d = dist2(points[i], cents[c]); if (d < bd) { bd = d; bi = c; } }
        if (labels[i] !== bi) { labels[i] = bi; changed = true; }
      }
      if (!changed) break;
      for (let c = 0; c < k; c++) {
        const mem = points.filter((_, i) => labels[i] === c);
        if (!mem.length) continue;
        for (let j = 0; j < dim; j++) cents[c][j] = mean(mem.map((p) => p[j]));
      }
    }
    return labels;
  }

  PP.stats = {
    mean, sd, median, mad, quantile, corr,
    zPrime, ssmd, signalToBg, robustZ, zToP, bhFDR,
    edgeEffectTest, fit4PL, eval4PL, pca, kmeans
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
