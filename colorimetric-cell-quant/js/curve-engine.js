/**
 * ChromaQuant — Standard Curve Fitting, Residual Diagnostics & Group Statistics Engine
 *
 * Supports:
 *  - Blank-well baseline subtraction (unbiased net signal)
 *  - 4-Parameter Logistic (4PL) via analytical-Jacobian Levenberg-Marquardt
 *  - Linear (OLS), Quadratic (2nd-order polynomial), and Log-Linear regression
 *  - Per-replicate residuals, back-calculated concentrations, and % recovery (80–120% QC spec)
 *  - Sample interpolation with dilution factor and LLOQ/ULOQ range flags
 *  - Group-level summary statistics (Mean, SD, SEM, %CV, Fold Change, % Inhibition, Welch's t-test)
 */
(function (root) {
  'use strict';

  const RESPONSE_METRICS = {
    wholeCellIntegratedIntensity: {
      key: 'wholeCellIntegratedIntensity',
      label: 'Whole-Cell Integrated Intensity',
      shortLabel: 'Integrated Int.',
      unitOD: 'OD·px',
      unitAU: 'AU·px',
      decimals: 1,
    },
    wholeCellMeanIntensity: {
      key: 'wholeCellMeanIntensity',
      label: 'Whole-Cell Mean Intensity',
      shortLabel: 'Mean Int.',
      unitOD: 'OD',
      unitAU: 'AU',
      decimals: 4,
    },
    normalizedIntegratedIntensity: {
      key: 'normalizedIntegratedIntensity',
      label: 'Normalized Integrated Intensity (per 10k ROI px)',
      shortLabel: 'Norm. IntDen',
      unitOD: 'OD·10k',
      unitAU: 'AU·10k',
      decimals: 1,
    },
    wellMeanIntensity: {
      key: 'wellMeanIntensity',
      label: 'Well-Wide Background-Subtracted Mean',
      shortLabel: 'Well Mean',
      unitOD: 'OD',
      unitAU: 'AU',
      decimals: 4,
    },
  };

  function mean(arr) {
    if (!arr || arr.length === 0) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function sampleSD(arr) {
    if (!arr || arr.length < 2) return 0;
    const m = mean(arr);
    let ss = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      ss += d * d;
    }
    return Math.sqrt(ss / (arr.length - 1));
  }

  /**
   * Computes blank baseline across valid (non-excluded) Blank wells.
   * Falls back to 0-concentration Standard wells only if no Blank wells are assigned.
   */
  function computeBlankBaseline(wellRecords) {
    let blankWells = wellRecords.filter((w) => w.hasImage && !w.excluded && w.role === 'blank');
    let source = 'blank-wells';
    if (blankWells.length === 0) {
      blankWells = wellRecords.filter(
        (w) => w.hasImage && !w.excluded && w.role === 'standard' && Number(w.conc) === 0
      );
      source = blankWells.length > 0 ? 'zero-standards' : 'none';
    }

    const metrics = {};
    for (const key of Object.keys(RESPONSE_METRICS)) {
      metrics[key] = blankWells.length > 0 ? mean(blankWells.map((w) => Number(w.metrics[key]) || 0)) : 0;
    }

    return {
      count: blankWells.length,
      source,
      wellIds: blankWells.map((w) => w.wellId),
      values: metrics,
    };
  }

  /**
   * Returns raw or blank-subtracted response value for a well.
   */
  function getResponseValue(well, metricKey, subtractBlank, blankBaseline) {
    const raw = Number(well.metrics && well.metrics[metricKey]) || 0;
    if (!subtractBlank || !blankBaseline || blankBaseline.count === 0) return raw;
    return raw - (blankBaseline.values[metricKey] || 0);
  }

  /**
   * Solves an N x N linear system Ax = b using Gaussian elimination with partial pivoting.
   */
  function solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);

    for (let col = 0; col < n; col++) {
      let maxRow = col;
      let maxAbs = Math.abs(M[col][col]);
      for (let r = col + 1; r < n; r++) {
        const v = Math.abs(M[r][col]);
        if (v > maxAbs) {
          maxAbs = v;
          maxRow = r;
        }
      }
      if (maxAbs < 1e-14) return null;
      if (maxRow !== col) {
        const tmp = M[col];
        M[col] = M[maxRow];
        M[maxRow] = tmp;
      }

      const pivot = M[col][col];
      for (let r = col + 1; r < n; r++) {
        const factor = M[r][col] / pivot;
        for (let c = col; c <= n; c++) {
          M[r][c] -= factor * M[col][c];
        }
      }
    }

    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let sum = M[i][n];
      for (let j = i + 1; j < n; j++) sum -= M[i][j] * x[j];
      x[i] = sum / M[i][i];
    }
    return x;
  }

  function fitLinear(xs, ys) {
    const n = xs.length;
    if (n < 2) return null;
    const mx = mean(xs);
    const my = mean(ys);
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx;
      sxx += dx * dx;
      sxy += dx * (ys[i] - my);
    }
    if (sxx < 1e-14) return null;
    const slope = sxy / sxx;
    const intercept = my - slope * mx;

    return {
      model: 'linear',
      modelLabel: 'Linear (OLS)',
      paramCount: 2,
      params: { slope, intercept },
      equation: `y = ${slope.toPrecision(4)}·x ${intercept >= 0 ? '+' : '−'} ${Math.abs(intercept).toPrecision(4)}`,
      predict: (x) => slope * x + intercept,
      invert: (y) => {
        if (Math.abs(slope) < 1e-12) return null;
        return (y - intercept) / slope;
      },
    };
  }

  function fitQuadratic(xs, ys) {
    const n = xs.length;
    if (n < 3) return null;
    let s0 = n,
      s1 = 0,
      s2 = 0,
      s3 = 0,
      s4 = 0;
    let sy = 0,
      sxy = 0,
      sx2y = 0;
    for (let i = 0; i < n; i++) {
      const x = xs[i];
      const x2 = x * x;
      const y = ys[i];
      s1 += x;
      s2 += x2;
      s3 += x2 * x;
      s4 += x2 * x2;
      sy += y;
      sxy += x * y;
      sx2y += x2 * y;
    }

    const coef = solveLinearSystem(
      [
        [s4, s3, s2],
        [s3, s2, s1],
        [s2, s1, s0],
      ],
      [sx2y, sxy, sy]
    );
    if (!coef) return null;
    const [a, b, c] = coef;
    const xMax = Math.max(...xs);

    return {
      model: 'quadratic',
      modelLabel: 'Quadratic (2nd-Order)',
      paramCount: 3,
      params: { a, b, c },
      equation: `y = ${a.toPrecision(3)}·x² ${b >= 0 ? '+' : '−'} ${Math.abs(b).toPrecision(4)}·x ${c >= 0 ? '+' : '−'} ${Math.abs(c).toPrecision(4)}`,
      predict: (x) => a * x * x + b * x + c,
      invert: (y) => {
        if (Math.abs(a) < 1e-14) {
          return Math.abs(b) > 1e-12 ? (y - c) / b : null;
        }
        const disc = b * b - 4 * a * (c - y);
        if (disc < 0) return null;
        const sqrtD = Math.sqrt(disc);
        const r1 = (-b + sqrtD) / (2 * a);
        const r2 = (-b - sqrtD) / (2 * a);
        const candidates = [r1, r2].filter((r) => Number.isFinite(r) && r >= -xMax * 0.05 && r <= xMax * 1.8);
        if (candidates.length === 1) return candidates[0];
        if (candidates.length === 2) {
          // Pick root on the increasing/primary branch closest to [0, xMax]
          const inRange = candidates.filter((r) => r >= 0 && r <= xMax * 1.25);
          if (inRange.length === 1) return inRange[0];
          return Math.min(...candidates.map((r) => Math.max(0, r)));
        }
        return null;
      },
    };
  }

  function fitLogLinear(xs, ys) {
    const posPairs = [];
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] > 0) posPairs.push([Math.log10(xs[i]), ys[i]]);
    }
    if (posPairs.length < 2) return null;
    const lx = posPairs.map((p) => p[0]);
    const ly = posPairs.map((p) => p[1]);
    const lin = fitLinear(lx, ly);
    if (!lin) return null;
    const { slope, intercept } = lin.params;

    return {
      model: 'log-linear',
      modelLabel: 'Log-Linear (Semi-Log)',
      paramCount: 2,
      params: { slope, intercept },
      equation: `y = ${slope.toPrecision(4)}·log₁₀(x) ${intercept >= 0 ? '+' : '−'} ${Math.abs(intercept).toPrecision(4)}`,
      predict: (x) => (x > 0 ? slope * Math.log10(x) + intercept : intercept - slope * 2),
      invert: (y) => {
        if (Math.abs(slope) < 1e-12) return null;
        const logx = (y - intercept) / slope;
        if (logx < -6 || logx > 9) return null;
        return Math.pow(10, logx);
      },
    };
  }

  /**
   * Fits a 4-Parameter Logistic (4PL) model:
   *   y(x) = D + (A - D) / (1 + (x / C)^B)
   * using damped Levenberg-Marquardt with analytical Jacobian.
   */
  function fit4PL(xs, ys) {
    const n = xs.length;
    if (n < 4) return null;

    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanY = Math.max(maxY - minY, 1e-4);
    const posX = xs.filter((x) => x > 0).sort((a, b) => a - b);
    if (posX.length < 3) return null;

    const geomMidX = Math.sqrt(posX[0] * posX[posX.length - 1]);
    // Check overall direction (increasing vs decreasing)
    const lowXAvgY = mean(ys.filter((_, i) => xs[i] <= posX[Math.floor(posX.length * 0.25)]));
    const highXAvgY = mean(ys.filter((_, i) => xs[i] >= posX[Math.floor(posX.length * 0.75)]));
    const increasing = highXAvgY >= lowXAvgY;

    const eval4PL = (x, A, B, C, D) => {
      if (x <= 0) return A;
      const ratio = Math.max(x / C, 1e-12);
      const t = Math.pow(ratio, B);
      return D + (A - D) / (1 + t);
    };

    const runLM = (init) => {
      let [A, B, C, D] = init;
      let lambda = 1e-2;

      const calcSSE = (pA, pB, pC, pD) => {
        let sse = 0;
        for (let i = 0; i < n; i++) {
          const r = ys[i] - eval4PL(xs[i], pA, pB, pC, pD);
          sse += r * r;
        }
        return sse;
      };

      let bestSSE = calcSSE(A, B, C, D);
      let bestParams = [A, B, C, D];

      for (let iter = 0; iter < 120; iter++) {
        const JTJ = [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ];
        const JTr = [0, 0, 0, 0];

        for (let i = 0; i < n; i++) {
          const x = xs[i];
          let pred;
          let dA, dB, dC, dD;

          if (x <= 0) {
            pred = A;
            dA = 1;
            dB = 0;
            dC = 0;
            dD = 0;
          } else {
            const ratio = Math.max(x / C, 1e-12);
            const lnRatio = Math.log(ratio);
            const t = Math.pow(ratio, B);
            const denom = 1 + t;
            const denom2 = denom * denom;
            pred = D + (A - D) / denom;
            dA = 1 / denom;
            dD = 1 - 1 / denom;
            dB = (-(A - D) * t * lnRatio) / denom2;
            dC = ((A - D) * t * (B / C)) / denom2;
          }

          const res = ys[i] - pred;
          const J = [dA, dB, dC, dD];
          for (let r = 0; r < 4; r++) {
            JTr[r] += J[r] * res;
            for (let c = 0; c < 4; c++) {
              JTJ[r][c] += J[r] * J[c];
            }
          }
        }

        // Damped normal equations
        const damped = JTJ.map((row, r) =>
          row.map((val, c) => (r === c ? val + lambda * Math.max(val, 1e-6) : val))
        );
        const step = solveLinearSystem(damped, JTr);
        if (!step || step.some((v) => !Number.isFinite(v))) {
          lambda *= 10;
          if (lambda > 1e10) break;
          continue;
        }

        const nA = A + step[0];
        const nB = Math.min(8, Math.max(0.15, B + step[1]));
        const nC = Math.min(posX[posX.length - 1] * 25, Math.max(posX[0] * 0.02, C + step[2]));
        const nD = D + step[3];

        const sse = calcSSE(nA, nB, nC, nD);
        if (sse < bestSSE) {
          const relImprove = (bestSSE - sse) / Math.max(bestSSE, 1e-12);
          A = nA;
          B = nB;
          C = nC;
          D = nD;
          bestSSE = sse;
          bestParams = [A, B, C, D];
          lambda = Math.max(1e-7, lambda * 0.35);
          if (relImprove < 1e-10) break;
        } else {
          lambda *= 5;
          if (lambda > 1e10) break;
        }
      }

      return { params: bestParams, sse: bestSSE };
    };

    const baseA = increasing ? minY : maxY;
    const baseD = increasing ? maxY + spanY * 0.12 : minY - spanY * 0.05;
    const starts = [
      [baseA, 1.0, geomMidX, baseD],
      [baseA, 1.3, posX[Math.floor(posX.length * 0.6)], increasing ? maxY * 1.25 : minY],
      [baseA, 0.75, posX[Math.floor(posX.length * 0.4)], increasing ? maxY * 1.45 : minY],
    ];

    let best = null;
    for (const s of starts) {
      const res = runLM(s);
      if (!best || res.sse < best.sse) best = res;
    }
    if (!best) return null;

    const [A, B, C, D] = best.params;
    return {
      model: '4pl',
      modelLabel: '4-Parameter Logistic (4PL)',
      paramCount: 4,
      params: { A, B, C, D },
      equation: `y = ${D.toPrecision(4)} + (${A.toPrecision(3)} − ${D.toPrecision(4)}) / (1 + (x / ${C.toPrecision(4)})^${B.toFixed(3)})`,
      predict: (x) => eval4PL(x, A, B, C, D),
      invert: (y) => {
        const lo = Math.min(A, D);
        const hi = Math.max(A, D);
        if (y <= lo + 1e-9 || y >= hi - 1e-9) return null;
        const frac = (A - y) / (y - D);
        if (frac <= 0) return null;
        return C * Math.pow(frac, 1 / B);
      },
    };
  }

  /**
   * Fits the requested standard curve model on all INCLUDED standard wells,
   * while computing residuals and back-calculated % recovery for ALL standard wells
   * (including excluded ones so they remain inspectable in the QC UI).
   */
  function fitStandardCurve(wellRecords, options) {
    const opts = {
      model: '4pl', // '4pl' | 'linear' | 'quadratic' | 'log-linear'
      metricKey: 'wholeCellIntegratedIntensity',
      subtractBlank: true,
      ...(options || {}),
    };

    const blankBaseline = computeBlankBaseline(wellRecords);
    const allStandards = wellRecords
      .filter((w) => w.hasImage && w.role === 'standard' && Number.isFinite(Number(w.conc)) && Number(w.conc) >= 0)
      .map((w) => ({
        wellId: w.wellId,
        conc: Number(w.conc),
        observed: getResponseValue(w, opts.metricKey, opts.subtractBlank, blankBaseline),
        rawObserved: Number(w.metrics[opts.metricKey]) || 0,
        excluded: Boolean(w.excluded),
        excludeReason: w.excludeReason || '',
        qcFlags: w.qcFlags || [],
      }))
      .sort((a, b) => a.conc - b.conc || a.wellId.localeCompare(b.wellId));

    const included = allStandards.filter((p) => !p.excluded);
    const xs = included.map((p) => p.conc);
    const ys = included.map((p) => p.observed);

    let fit = null;
    let fallbackNote = null;

    if (opts.model === '4pl') {
      fit = fit4PL(xs, ys);
      if (!fit && included.length >= 2) {
        fit = fitLinear(xs, ys);
        fallbackNote = 'Fewer than 4 included standards — fell back to Linear fit.';
      }
    } else if (opts.model === 'quadratic') {
      fit = fitQuadratic(xs, ys);
      if (!fit && included.length >= 2) {
        fit = fitLinear(xs, ys);
        fallbackNote = 'Fewer than 3 included standards — fell back to Linear fit.';
      }
    } else if (opts.model === 'log-linear') {
      fit = fitLogLinear(xs, ys);
    } else {
      fit = fitLinear(xs, ys);
    }

    const posIncludedConcs = included.filter((p) => p.conc > 0).map((p) => p.conc);
    const lloq = posIncludedConcs.length > 0 ? Math.min(...posIncludedConcs) : 0;
    const uloq = posIncludedConcs.length > 0 ? Math.max(...posIncludedConcs) : 0;

    if (!fit) {
      return {
        valid: false,
        reason: 'Need at least 2 included standard wells with distinct concentrations to fit a standard curve.',
        requestedModel: opts.model,
        metricKey: opts.metricKey,
        subtractBlank: opts.subtractBlank,
        blankBaseline,
        points: allStandards,
        includedCount: included.length,
        excludedCount: allStandards.length - included.length,
        lloq,
        uloq,
      };
    }

    // Compute residuals & back-calculations for every standard replicate
    const meanY = mean(ys);
    let sse = 0;
    let sst = 0;
    let passCount = 0;
    let evalCount = 0;

    const evaluatedPoints = allStandards.map((pt) => {
      const predicted = fit.predict(pt.conc);
      const residual = pt.observed - predicted;
      const pctError = Math.abs(predicted) > 1e-9 ? (residual / predicted) * 100 : null;
      const backCalcConc = fit.invert(pt.observed);
      const pctRecovery =
        pt.conc > 0 && backCalcConc !== null && Number.isFinite(backCalcConc)
          ? (backCalcConc / pt.conc) * 100
          : null;
      const withinSpec =
        pt.conc === 0 ? true : pctRecovery !== null && pctRecovery >= 80 && pctRecovery <= 120;

      if (!pt.excluded) {
        sse += residual * residual;
        const dy = pt.observed - meanY;
        sst += dy * dy;
        if (pt.conc > 0) {
          evalCount++;
          if (withinSpec) passCount++;
        }
      }

      return {
        ...pt,
        predicted,
        residual,
        pctError,
        backCalcConc,
        pctRecovery,
        withinSpec,
      };
    });

    const n = included.length;
    const p = fit.paramCount;
    const r2 = sst > 1e-12 ? Math.max(0, 1 - sse / sst) : 1;
    const adjR2 = n > p + 1 && sst > 1e-12 ? 1 - ((1 - r2) * (n - 1)) / (n - p) : r2;
    const rmse = n > 0 ? Math.sqrt(sse / n) : 0;
    const syx = n > p ? Math.sqrt(sse / (n - p)) : rmse;

    return {
      valid: true,
      requestedModel: opts.model,
      model: fit.model,
      modelLabel: fit.modelLabel,
      fallbackNote,
      metricKey: opts.metricKey,
      subtractBlank: opts.subtractBlank,
      blankBaseline,
      params: fit.params,
      equation: fit.equation,
      predict: fit.predict,
      invert: fit.invert,
      r2,
      adjR2,
      rmse,
      syx,
      includedCount: n,
      excludedCount: allStandards.length - n,
      recoveryPassCount: passCount,
      recoveryEvalCount: evalCount,
      lloq,
      uloq,
      points: evaluatedPoints,
    };
  }

  // ---------- Welch's t-test (two-tailed p-value, zero dependencies) ----------
  function logGamma(z) {
    // Lanczos approximation
    const g = 7;
    const p = [
      0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
      1.5056327351493116e-7,
    ];
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    z -= 1;
    let x = p[0];
    for (let i = 1; i < g + 2; i++) x += p[i] / (z + i);
    const t = z + g + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  function betacf(a, b, x) {
    const maxIter = 120;
    const eps = 3e-10;
    const fpmin = 1e-30;
    let qab = a + b;
    let qap = a + 1;
    let qam = a - 1;
    let c = 1;
    let d = 1 - (qab * x) / qap;
    if (Math.abs(d) < fpmin) d = fpmin;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= maxIter; m++) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < fpmin) d = fpmin;
      c = 1 + aa / c;
      if (Math.abs(c) < fpmin) c = fpmin;
      d = 1 / d;
      h *= d * c;
      aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < fpmin) d = fpmin;
      c = 1 + aa / c;
      if (Math.abs(c) < fpmin) c = fpmin;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < eps) break;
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

  function welchTTest(groupA, groupB) {
    if (!groupA || !groupB || groupA.length < 2 || groupB.length < 2) return null;
    const mA = mean(groupA);
    const mB = mean(groupB);
    const sA = sampleSD(groupA);
    const sB = sampleSD(groupB);
    const vA = (sA * sA) / groupA.length;
    const vB = (sB * sB) / groupB.length;
    const se = Math.sqrt(vA + vB);
    if (se < 1e-12) return { t: 0, df: groupA.length + groupB.length - 2, pValue: 1 };
    const t = (mA - mB) / se;
    const dfNum = (vA + vB) * (vA + vB);
    const dfDen = (vA * vA) / (groupA.length - 1) + (vB * vB) / (groupB.length - 1);
    const df = dfDen > 0 ? dfNum / dfDen : groupA.length + groupB.length - 2;
    const x = df / (df + t * t);
    const pValue = Math.min(1, Math.max(0, regularizedBeta(x, df / 2, 0.5)));
    return { t, df, pValue };
  }

  /**
   * Computes complete well-level net values, interpolated concentrations,
   * and grouped summary statistics across the entire 96-well plate.
   */
  function computePlateResults(wellRecords, curveOptions) {
    const curve = fitStandardCurve(wellRecords, curveOptions);
    const metricKey = curve.metricKey;
    const blank = curve.blankBaseline;
    const subtractBlank = Boolean(curve.subtractBlank);

    const enrichedWells = wellRecords.map((w) => {
      if (!w.hasImage) {
        return {
          ...w,
          netMeanIntensity: null,
          netIntegratedIntensity: null,
          netNormalizedIntegrated: null,
          netWellMeanIntensity: null,
          activeResponse: null,
          interpolatedConc: null,
          rangeStatus: 'No Image',
        };
      }

      const netMean = getResponseValue(w, 'wholeCellMeanIntensity', subtractBlank, blank);
      const netInt = getResponseValue(w, 'wholeCellIntegratedIntensity', subtractBlank, blank);
      const netNormInt = getResponseValue(w, 'normalizedIntegratedIntensity', subtractBlank, blank);
      const netWellMean = getResponseValue(w, 'wellMeanIntensity', subtractBlank, blank);
      const activeResponse = getResponseValue(w, metricKey, subtractBlank, blank);

      let interpolatedConc = null;
      let rangeStatus = 'No Curve';

      if (w.excluded) {
        rangeStatus = 'Excluded';
      } else if (curve.valid) {
        const rawConc = curve.invert(activeResponse);
        const dil = Number(w.dilution) > 0 ? Number(w.dilution) : 1;
        if (rawConc === null || !Number.isFinite(rawConc)) {
          // Check whether below bottom or above top
          const yLow = curve.predict(curve.lloq || 0);
          const yHigh = curve.predict(curve.uloq || 1);
          if ((yHigh >= yLow && activeResponse < yLow) || (yHigh < yLow && activeResponse > yLow)) {
            rangeStatus = '< LLOQ';
            interpolatedConc = 0;
          } else {
            rangeStatus = '> ULOQ';
          }
        } else if (rawConc < 0) {
          interpolatedConc = 0;
          rangeStatus = '< LLOQ';
        } else {
          interpolatedConc = rawConc * dil;
          if (curve.lloq > 0 && rawConc < curve.lloq * 0.85) {
            rangeStatus = '< LLOQ';
          } else if (curve.uloq > 0 && rawConc > curve.uloq * 1.15) {
            rangeStatus = '> ULOQ';
          } else {
            rangeStatus = 'In Range';
          }
        }
      }

      return {
        ...w,
        netMeanIntensity: netMean,
        netIntegratedIntensity: netInt,
        netNormalizedIntegrated: netNormInt,
        netWellMeanIntensity: netWellMean,
        activeResponse,
        interpolatedConc,
        rangeStatus,
      };
    });

    // Group summary for non-empty, non-standard roles (Negative, Positive, Sample, Blank)
    const groupMap = new Map();
    const roleOrder = { negative: 0, positive: 1, sample: 2, blank: 3 };

    for (const w of enrichedWells) {
      if (!w.hasImage || w.role === 'empty' || w.role === 'standard') continue;
      const gName = (w.group || w.role || 'Unassigned').trim();
      const key = `${w.role}::${gName}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          key,
          role: w.role,
          group: gName,
          wells: [],
        });
      }
      groupMap.get(key).wells.push(w);
    }

    // Reference arrays for Fold Change (Negative Control) and % Inhibition (Positive Control)
    const negWells = enrichedWells.filter((w) => w.hasImage && !w.excluded && w.role === 'negative');
    const posWells = enrichedWells.filter((w) => w.hasImage && !w.excluded && w.role === 'positive');
    const negResponses = negWells.map((w) => w.activeResponse);
    const posResponses = posWells.map((w) => w.activeResponse);
    const negMeanResp = negResponses.length > 0 ? mean(negResponses) : null;
    const posMeanResp = posResponses.length > 0 ? mean(posResponses) : null;

    const groupSummaries = [...groupMap.values()]
      .sort((a, b) => (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9) || a.group.localeCompare(b.group, undefined, { numeric: true }))
      .map((entry) => {
        const valid = entry.wells.filter((w) => !w.excluded);
        const meanInts = valid.map((w) => w.netMeanIntensity);
        const intDens = valid.map((w) => w.netIntegratedIntensity);
        const areaPcts = valid.map((w) => w.metrics.wholeCellAreaPct);
        const activeResps = valid.map((w) => w.activeResponse);
        const concs = valid.filter((w) => w.interpolatedConc !== null).map((w) => w.interpolatedConc);

        const meanOfMeanInt = mean(meanInts);
        const sdOfMeanInt = sampleSD(meanInts);
        const meanOfIntDen = mean(intDens);
        const sdOfIntDen = sampleSD(intDens);
        const meanOfActive = mean(activeResps);
        const sdOfActive = sampleSD(activeResps);
        const cvActive = Math.abs(meanOfActive) > 1e-9 ? (sdOfActive / Math.abs(meanOfActive)) * 100 : 0;
        const meanConc = concs.length > 0 ? mean(concs) : null;
        const sdConc = concs.length > 1 ? sampleSD(concs) : 0;
        const cvConc = meanConc !== null && Math.abs(meanConc) > 1e-9 ? (sdConc / Math.abs(meanConc)) * 100 : null;

        const foldVsNeg =
          negMeanResp !== null && Math.abs(negMeanResp) > 1e-9 && valid.length > 0
            ? meanOfActive / negMeanResp
            : null;

        let pctInhibition = null;
        if (
          posMeanResp !== null &&
          negMeanResp !== null &&
          Math.abs(posMeanResp - negMeanResp) > 1e-6 &&
          valid.length > 0
        ) {
          pctInhibition = ((posMeanResp - meanOfActive) / (posMeanResp - negMeanResp)) * 100;
        }

        // Welch's t-test against Positive Control (if sample) or Negative Control (if positive control)
        let statsTest = null;
        if (entry.role === 'sample' && posResponses.length >= 2 && activeResps.length >= 2) {
          statsTest = { vs: 'Pos Ctrl', ...welchTTest(activeResps, posResponses) };
        } else if (entry.role === 'positive' && negResponses.length >= 2 && activeResps.length >= 2) {
          statsTest = { vs: 'Neg Ctrl', ...welchTTest(activeResps, negResponses) };
        }

        return {
          ...entry,
          nTotal: entry.wells.length,
          nValid: valid.length,
          nExcluded: entry.wells.length - valid.length,
          meanWholeCellMean: meanOfMeanInt,
          sdWholeCellMean: sdOfMeanInt,
          meanWholeCellInt: meanOfIntDen,
          sdWholeCellInt: sdOfIntDen,
          meanAreaPct: mean(areaPcts),
          sdAreaPct: sampleSD(areaPcts),
          meanActive: meanOfActive,
          sdActive: sdOfActive,
          semActive: valid.length > 0 ? sdOfActive / Math.sqrt(valid.length) : 0,
          cvActive,
          meanConc,
          sdConc,
          cvConc,
          foldVsNeg,
          pctInhibition,
          statsTest,
          highCV: cvActive > 20 && valid.length >= 2,
        };
      });

    return {
      curve,
      wells: enrichedWells,
      groupSummaries,
      controls: {
        negMeanResp,
        posMeanResp,
        signalToBackground:
          negMeanResp !== null && posMeanResp !== null && Math.abs(negMeanResp) > 1e-6
            ? posMeanResp / negMeanResp
            : null,
        zPrime: computeZPrime(posResponses, negResponses),
      },
    };
  }

  /**
   * Assay QC Z'-factor between Positive and Negative control wells.
   * Z' >= 0.5 indicates an excellent screening assay window.
   */
  function computeZPrime(posVals, negVals) {
    if (!posVals || !negVals || posVals.length < 2 || negVals.length < 2) return null;
    const mP = mean(posVals);
    const mN = mean(negVals);
    const sP = sampleSD(posVals);
    const sN = sampleSD(negVals);
    const denom = Math.abs(mP - mN);
    if (denom < 1e-9) return null;
    return 1 - (3 * (sP + sN)) / denom;
  }

  const api = {
    RESPONSE_METRICS,
    mean,
    sampleSD,
    computeBlankBaseline,
    getResponseValue,
    fitLinear,
    fitQuadratic,
    fitLogLinear,
    fit4PL,
    fitStandardCurve,
    welchTTest,
    computeZPrime,
    computePlateResults,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChromaQuant = root.ChromaQuant || {};
    root.ChromaQuant.CurveEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
