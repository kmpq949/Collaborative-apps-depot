/**
 * SeneQuant — Statistics, HTS Plate QC (Z'-factor / SSMD), and 4PL Dose-Response Engine
 *
 * Zero-dependency pure JavaScript statistical engine for 96-well & 384-well SA-β-gal assays:
 *  - Descriptive group statistics (N, Mean, SD, SEM, CV%, Median, IQR)
 *  - Two-sample Welch's t-test (unequal variance) with exact regularized incomplete beta p-value
 *  - HTS Assay Quality metrics: Z'-factor, Signal-to-Background (S/B), SSMD
 *  - Bounded 4-Parameter Logistic (4PL) dose-response fitting on log10(dose) for EC50 / IC50
 */
(function (root) {
  'use strict';

  function finiteNumbers(arr) {
    return (arr || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  }

  function mean(arr) {
    const xs = finiteNumbers(arr);
    if (!xs.length) return NaN;
    return xs.reduce((a, b) => a + b, 0) / xs.length;
  }

  function sampleVariance(arr) {
    const xs = finiteNumbers(arr);
    if (xs.length < 2) return 0;
    const m = mean(xs);
    let s = 0;
    for (let i = 0; i < xs.length; i++) {
      const d = xs[i] - m;
      s += d * d;
    }
    return s / (xs.length - 1);
  }

  function sampleSD(arr) {
    return Math.sqrt(sampleVariance(arr));
  }

  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function describe(arr) {
    const xs = finiteNumbers(arr).sort((a, b) => a - b);
    const n = xs.length;
    if (n === 0) {
      return { n: 0, mean: NaN, sd: NaN, sem: NaN, cv: NaN, median: NaN, q25: NaN, q75: NaN, iqr: NaN, min: NaN, max: NaN };
    }
    const m = mean(xs);
    const sd = sampleSD(xs);
    const sem = n > 1 ? sd / Math.sqrt(n) : 0;
    const cv = Math.abs(m) > 1e-9 ? (100 * sd) / Math.abs(m) : NaN;
    const q25 = quantile(xs, 0.25);
    const med = quantile(xs, 0.5);
    const q75 = quantile(xs, 0.75);
    return {
      n,
      mean: m,
      sd,
      sem,
      cv,
      median: med,
      q25,
      q75,
      iqr: q75 - q25,
      min: xs[0],
      max: xs[n - 1],
    };
  }

  // Lanczos approximation for ln(Gamma(z))
  function logGamma(z) {
    const g = 7;
    const p = [
      0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
      1.5056327351493116e-7,
    ];
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    const z1 = z - 1;
    let x = p[0];
    for (let i = 1; i < g + 2; i++) {
      x += p[i] / (z1 + i);
    }
    const t = z1 + g + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z1 + 0.5) * Math.log(t) - t + Math.log(x);
  }

  function betacf(a, b, x) {
    const MAXIT = 200;
    const EPS = 3e-12;
    const FPMIN = 1e-30;
    const qab = a + b;
    const qap = a + 1;
    const qam = a - 1;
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

  function regularizedBeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) {
      return (bt * betacf(a, b, x)) / a;
    }
    return 1 - (bt * betacf(b, a, 1 - x)) / b;
  }

  function significanceStars(p) {
    if (!Number.isFinite(p)) return '—';
    if (p < 0.0001) return '****';
    if (p < 0.001) return '***';
    if (p < 0.01) return '**';
    if (p < 0.05) return '*';
    return 'ns';
  }

  /**
   * Two-sample Welch's t-test (two-tailed).
   */
  function welchTTest(groupA, groupB) {
    const a = finiteNumbers(groupA);
    const b = finiteNumbers(groupB);
    if (a.length < 2 || b.length < 2) {
      return { t: NaN, df: NaN, pValue: NaN, stars: '—', diff: mean(a) - mean(b) };
    }
    const mA = mean(a);
    const mB = mean(b);
    const vA = sampleVariance(a);
    const vB = sampleVariance(b);
    const sA = vA / a.length;
    const sB = vB / b.length;
    const se = Math.sqrt(sA + sB);

    if (se < 1e-12) {
      const same = Math.abs(mA - mB) < 1e-12;
      return {
        t: same ? 0 : Math.sign(mA - mB) * Infinity,
        df: a.length + b.length - 2,
        pValue: same ? 1 : 0,
        stars: same ? 'ns' : '****',
        diff: mA - mB,
      };
    }

    const t = (mA - mB) / se;
    const num = (sA + sB) * (sA + sB);
    const den = (sA * sA) / (a.length - 1) + (sB * sB) / (b.length - 1);
    const df = den > 0 ? num / den : a.length + b.length - 2;
    const x = df / (df + t * t);
    const pValue = Math.min(1, Math.max(0, regularizedBeta(x, df / 2, 0.5)));

    return {
      t,
      df,
      pValue,
      stars: significanceStars(pValue),
      diff: mA - mB,
    };
  }

  /**
   * Computes HTS plate quality control metrics (Z'-factor, S/B, SSMD)
   * comparing designated Positive Control (Senescent) vs Negative Control (Young/Vehicle) wells.
   */
  function computePlateQC(posValues, negValues) {
    const pos = describe(posValues);
    const neg = describe(negValues);
    if (pos.n < 2 || neg.n < 2) {
      return {
        valid: false,
        reason: 'Assign >= 2 Positive Control and >= 2 Negative Control wells to compute Z′-factor',
        zPrime: NaN,
        sbRatio: NaN,
        ssmd: NaN,
        qualityLabel: 'N/A',
        pos,
        neg,
      };
    }

    const separation = Math.abs(pos.mean - neg.mean);
    const zPrime = separation > 1e-9 ? 1 - (3 * (pos.sd + neg.sd)) / separation : -Infinity;
    const sbRatio = Math.abs(neg.mean) > 1e-6 ? pos.mean / neg.mean : NaN;
    const denom = Math.sqrt(pos.sd * pos.sd + neg.sd * neg.sd);
    const ssmd = denom > 1e-9 ? (pos.mean - neg.mean) / denom : NaN;

    let qualityLabel = 'Poor (Z′ < 0)';
    if (zPrime >= 0.5) qualityLabel = 'Excellent (Z′ ≥ 0.5)';
    else if (zPrime >= 0.2) qualityLabel = 'Acceptable (0.2 ≤ Z′ < 0.5)';
    else if (zPrime >= 0) qualityLabel = 'Marginal (0 ≤ Z′ < 0.2)';

    return {
      valid: true,
      zPrime,
      sbRatio,
      ssmd,
      qualityLabel,
      pos,
      neg,
    };
  }

  /**
   * Evaluates 4-Parameter Logistic model at log10(dose) = x:
   *   y(x) = bottom + (top - bottom) / (1 + 10^((logEC50 - x) * hill))
   */
  function eval4PL(logDose, params) {
    const { bottom, top, logEC50, hill } = params;
    const expVal = Math.max(-40, Math.min(40, (logEC50 - logDose) * hill));
    return bottom + (top - bottom) / (1 + Math.pow(10, expVal));
  }

  /**
   * Fits a bounded 4PL dose-response curve to points [{ dose, y }] with dose > 0.
   * Handles both upward (EC50 senescence induction) and downward (IC50 senolytic clearance) curves.
   */
  function fit4PL(points) {
    const clean = (points || [])
      .filter((p) => Number.isFinite(p.dose) && p.dose > 0 && Number.isFinite(p.y))
      .map((p) => ({ dose: p.dose, x: Math.log10(p.dose), y: p.y }))
      .sort((a, b) => a.x - b.x);

    const uniqueDoses = new Set(clean.map((p) => p.dose));
    if (clean.length < 4 || uniqueDoses.size < 4) {
      return { valid: false, reason: 'At least 4 distinct positive doses are required for 4PL fitting.' };
    }

    const xs = clean.map((p) => p.x);
    const ys = clean.map((p) => p.y);
    const xMin = xs[0];
    const xMax = xs[xs.length - 1];
    const yMin = Math.min(...ys);
    const yMax = Math.max(...ys);
    const ySpan = Math.max(1e-3, yMax - yMin);

    // Determine curve direction from lowest-dose mean vs highest-dose mean
    const lowMean = mean(clean.slice(0, Math.max(1, Math.floor(clean.length / 3))).map((p) => p.y));
    const highMean = mean(clean.slice(Math.floor((clean.length * 2) / 3)).map((p) => p.y));
    const increasing = highMean >= lowMean;

    const bounds = {
      bottom: [Math.max(0, yMin - ySpan * 0.25), yMin + ySpan * 0.45],
      top: [yMax - ySpan * 0.45, yMax + ySpan * 0.25],
      logEC50: [xMin - 1.0, xMax + 1.0],
      hill: increasing ? [0.25, 4.5] : [-4.5, -0.25],
    };

    function sse(p) {
      let err = 0;
      for (let i = 0; i < clean.length; i++) {
        const d = clean[i].y - eval4PL(clean[i].x, p);
        err += d * d;
      }
      return err;
    }

    // Multi-start grid initialization over logEC50 and hill slope
    let best = {
      bottom: yMin,
      top: yMax,
      logEC50: 0.5 * (xMin + xMax),
      hill: increasing ? 1.2 : -1.2,
    };
    let bestErr = sse(best);

    const hillGrid = increasing ? [0.6, 1.0, 1.8, 3.0] : [-0.6, -1.0, -1.8, -3.0];
    for (let k = 0; k <= 8; k++) {
      const lx = xMin + ((xMax - xMin) * k) / 8;
      for (const h of hillGrid) {
        const cand = { bottom: yMin, top: yMax, logEC50: lx, hill: h };
        const e = sse(cand);
        if (e < bestErr) {
          bestErr = e;
          best = cand;
        }
      }
    }

    // Adaptive coordinate-descent + pattern search refinement
    const keys = ['bottom', 'top', 'logEC50', 'hill'];
    let steps = {
      bottom: ySpan * 0.15,
      top: ySpan * 0.15,
      logEC50: Math.max(0.2, (xMax - xMin) * 0.15),
      hill: 0.45,
    };

    for (let iter = 0; iter < 90; iter++) {
      let improved = false;
      for (const key of keys) {
        const [lo, hi] = bounds[key];
        for (const dir of [-1, 1]) {
          const val = Math.max(lo, Math.min(hi, best[key] + dir * steps[key]));
          const cand = { ...best, [key]: val };
          if (cand.top < cand.bottom) continue;
          const e = sse(cand);
          if (e < bestErr - 1e-12) {
            bestErr = e;
            best = cand;
            improved = true;
          }
        }
      }
      if (!improved) {
        for (const key of keys) steps[key] *= 0.62;
        if (steps.logEC50 < 1e-4 && steps.hill < 1e-4) break;
      }
    }

    const yMean = mean(ys);
    let sst = 0;
    for (let i = 0; i < ys.length; i++) {
      const d = ys[i] - yMean;
      sst += d * d;
    }
    const rSquared = sst > 1e-12 ? Math.max(0, 1 - bestErr / sst) : 0;
    const ec50 = Math.pow(10, best.logEC50);

    return {
      valid: true,
      direction: increasing ? 'EC50' : 'IC50',
      bottom: best.bottom,
      top: best.top,
      logEC50: best.logEC50,
      ec50,
      hill: best.hill,
      rSquared,
      rmse: Math.sqrt(bestErr / clean.length),
      points: clean,
    };
  }

  /**
   * Computes group-level summary table for a chosen well metric (e.g. 'pctPositive', 'meanBlueIntensityAll', 'hScore')
   * plus Welch's t-test p-values relative to the reference control group.
   */
  function computeGroupSummaries(wellRows, metricKey, controlGroupName) {
    const groupsMap = new Map();
    for (const row of wellRows || []) {
      if (row.excluded || row.role === 'blank') continue;
      const gName = row.group || (row.role === 'neg_ctrl' ? 'Neg Control' : row.role === 'pos_ctrl' ? 'Pos Control' : 'Unassigned');
      if (!groupsMap.has(gName)) {
        groupsMap.set(gName, { group: gName, role: row.role, dose: row.dose, doseUnit: row.doseUnit, rows: [] });
      }
      groupsMap.get(gName).rows.push(row);
    }

    // Pick reference control group automatically if not specified
    let refGroup = controlGroupName;
    if (!refGroup || !groupsMap.has(refGroup)) {
      for (const [gName, gObj] of groupsMap.entries()) {
        if (gObj.role === 'neg_ctrl') {
          refGroup = gName;
          break;
        }
      }
      if (!refGroup) {
        refGroup = groupsMap.keys().next().value || null;
      }
    }

    const refVals = refGroup && groupsMap.has(refGroup) ? groupsMap.get(refGroup).rows.map((r) => r[metricKey]) : [];

    const results = [];
    for (const [gName, gObj] of groupsMap.entries()) {
      const vals = gObj.rows.map((r) => r[metricKey]);
      const stats = describe(vals);
      const isControl = gName === refGroup;
      const ttest = !isControl && refVals.length >= 2 ? welchTTest(vals, refVals) : null;
      results.push({
        group: gName,
        role: gObj.role,
        dose: gObj.dose,
        doseUnit: gObj.doseUnit,
        values: vals,
        ...stats,
        isControl,
        pValue: ttest ? ttest.pValue : NaN,
        stars: isControl ? 'Ctrl' : ttest ? ttest.stars : '—',
      });
    }

    return {
      controlGroup: refGroup,
      groups: results,
    };
  }

  const api = {
    mean,
    sampleSD,
    describe,
    significanceStars,
    welchTTest,
    computePlateQC,
    eval4PL,
    fit4PL,
    computeGroupSummaries,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SeneQuant = root.SeneQuant || {};
    root.SeneQuant.StatsEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
