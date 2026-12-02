/**
 * CrystalPlate — Quantitative Assay Normalization, Welch's t-Test & 4PL IC50 Dose-Response Engine
 *
 * Computes:
 *  - Blank-subtracted, Control-normalized Survival % (for % Area, Colony Intensity %, and Integrated OD)
 *  - Clonogenic Plating Efficiency (PE%) and Surviving Fraction (SF) per Franken et al. (Nature Protocols)
 *  - Group-level summary statistics (N, Mean, SD, SEM, CV%)
 *  - Exact two-tailed Welch's t-test p-values & significance stars vs Control
 *  - Bounded 4-Parameter Logistic (Hill) dose-response curve fit & IC50 estimation
 */
(function (root) {
  'use strict';

  function mean(arr) {
    if (!arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function sampleVariance(arr) {
    if (arr.length < 2) return 0;
    const m = mean(arr);
    let ss = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      ss += d * d;
    }
    return ss / (arr.length - 1);
  }

  function sampleSD(arr) {
    return Math.sqrt(sampleVariance(arr));
  }

  // Lanczos approximation for log-gamma
  function logGamma(z) {
    const p = [
      676.5203681218851,
      -1259.1392167224028,
      771.3234287776531,
      -176.6150291621406,
      12.507343278686905,
      -0.13857109526572012,
      9.984369578019572e-6,
      1.5056327351493116e-7,
    ];
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    z -= 1;
    let x = 0.9999999999998099;
    for (let i = 0; i < p.length; i++) {
      x += p[i] / (z + i + 1);
    }
    const t = z + p.length - 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  // Lentz's algorithm for regularized incomplete beta function I_x(a, b)
  function betacf(a, b, x) {
    const MAXIT = 200;
    const EPS = 3e-10;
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

  function regularizedIncompleteBeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) {
      return (bt * betacf(a, b, x)) / a;
    }
    return 1 - (bt * betacf(b, a, 1 - x)) / b;
  }

  /**
   * Two-tailed Welch's t-test for unequal variances.
   */
  function welchTTest(groupA, groupB) {
    const n1 = groupA.length;
    const n2 = groupB.length;
    if (n1 < 2 || n2 < 2) {
      return { t: null, df: null, pValue: null, stars: '—' };
    }
    const m1 = mean(groupA);
    const m2 = mean(groupB);
    const v1 = sampleVariance(groupA);
    const v2 = sampleVariance(groupB);
    const se2 = v1 / n1 + v2 / n2;

    if (se2 <= 1e-18) {
      if (Math.abs(m1 - m2) <= 1e-12) {
        return { t: 0, df: n1 + n2 - 2, pValue: 1, stars: 'ns' };
      }
      return { t: Infinity, df: n1 + n2 - 2, pValue: 0, stars: '****' };
    }

    const t = (m1 - m2) / Math.sqrt(se2);
    const num = se2 * se2;
    const den = (v1 * v1) / (n1 * n1 * (n1 - 1)) + (v2 * v2) / (n2 * n2 * (n2 - 1));
    const df = den > 0 ? num / den : n1 + n2 - 2;
    const x = df / (df + t * t);
    const pValue = Math.max(0, Math.min(1, regularizedIncompleteBeta(x, df / 2, 0.5)));

    let stars = 'ns';
    if (pValue < 0.0001) stars = '****';
    else if (pValue < 0.001) stars = '***';
    else if (pValue < 0.01) stars = '**';
    else if (pValue < 0.05) stars = '*';

    return { t, df, pValue, stars };
  }

  /**
   * Fits a 4-parameter logistic (Hill) inhibition curve:
   *   y(d) = bottom + (top - bottom) / (1 + (d / ic50)^hill)
   * Takes array of { dose, value } (with positive doses; optional dose=0 informs top).
   */
  function fitDoseResponse4PL(points) {
    const valid = points.filter((p) => Number.isFinite(p.dose) && p.dose >= 0 && Number.isFinite(p.value));
    const posPoints = valid.filter((p) => p.dose > 0);
    const distinctPosDoses = Array.from(new Set(posPoints.map((p) => p.dose))).sort((a, b) => a - b);

    if (distinctPosDoses.length < 3) {
      return null;
    }

    const minDose = distinctPosDoses[0];
    const maxDose = distinctPosDoses[distinctPosDoses.length - 1];
    const zeroPoints = valid.filter((p) => p.dose === 0);

    // Determine initial top & bottom
    const allVals = valid.map((p) => p.value);
    const yMax = Math.max(...allVals);
    const yMin = Math.min(...allVals);
    const initTop = zeroPoints.length ? mean(zeroPoints.map((p) => p.value)) : Math.max(yMax, 100);
    const initBottom = Math.max(0, Math.min(yMin, initTop * 0.15));

    // Check monotonic decreasing trend (inhibition)
    const lowDoseMean = mean(valid.filter((p) => p.dose <= minDose).map((p) => p.value));
    const highDoseMean = mean(posPoints.filter((p) => p.dose >= maxDose).map((p) => p.value));
    if (lowDoseMean <= highDoseMean + 2) {
      // Not an inhibition curve — still return points without misleading IC50
      return null;
    }

    function predict(dose, top, bottom, logIc50, hill) {
      if (dose <= 0) return top;
      const ic50 = Math.pow(10, logIc50);
      return bottom + (top - bottom) / (1 + Math.pow(dose / ic50, hill));
    }

    function loss(top, bottom, logIc50, hill) {
      let sse = 0;
      for (let i = 0; i < valid.length; i++) {
        const pred = predict(valid[i].dose, top, bottom, logIc50, hill);
        const err = valid[i].value - pred;
        sse += err * err;
      }
      // Mild regularization keeping bottom >= 0 and top realistic
      if (bottom < 0) sse += bottom * bottom * 10;
      return sse;
    }

    const logMin = Math.log10(minDose) - 0.5;
    const logMax = Math.log10(maxDose) + 0.5;

    // Stage 1: Coarse grid search over log10(IC50) and Hill slope
    let best = {
      top: initTop,
      bottom: initBottom,
      logIc50: (logMin + logMax) / 2,
      hill: 1.2,
      sse: Infinity,
    };

    const hills = [0.5, 0.8, 1.1, 1.6, 2.4, 3.5];
    for (let li = 0; li <= 28; li++) {
      const logIc50 = logMin + ((logMax - logMin) * li) / 28;
      for (let hi = 0; hi < hills.length; hi++) {
        const hill = hills[hi];
        const s = loss(initTop, initBottom, logIc50, hill);
        if (s < best.sse) {
          best = { top: initTop, bottom: initBottom, logIc50, hill, sse: s };
        }
      }
    }

    // Stage 2: Coordinate descent refinement
    let steps = {
      top: Math.max(2, initTop * 0.08),
      bottom: Math.max(1, initTop * 0.05),
      logIc50: 0.2,
      hill: 0.35,
    };

    for (let round = 0; round < 10; round++) {
      for (let iter = 0; iter < 5; iter++) {
        let improved = false;
        const keys = ['logIc50', 'hill', 'top', 'bottom'];
        for (const k of keys) {
          for (const dir of [-1, 1]) {
            const cand = Object.assign({}, best);
            cand[k] += dir * steps[k];
            // Bounds
            if (cand.hill < 0.25 || cand.hill > 8) continue;
            if (cand.bottom < 0 || cand.bottom > cand.top - 5) continue;
            if (cand.top < 10 || cand.top > Math.max(160, yMax * 1.4)) continue;
            if (cand.logIc50 < logMin - 1.5 || cand.logIc50 > logMax + 1.5) continue;
            const s = loss(cand.top, cand.bottom, cand.logIc50, cand.hill);
            if (s < best.sse - 1e-9) {
              best = Object.assign(cand, { sse: s });
              improved = true;
            }
          }
        }
        if (!improved) break;
      }
      steps.top *= 0.5;
      steps.bottom *= 0.5;
      steps.logIc50 *= 0.5;
      steps.hill *= 0.5;
    }

    const yMean = mean(allVals);
    let sst = 0;
    for (let i = 0; i < valid.length; i++) {
      const d = valid[i].value - yMean;
      sst += d * d;
    }
    const r2 = sst > 1e-12 ? Math.max(0, 1 - best.sse / sst) : 0;
    const ic50 = Math.pow(10, best.logIc50);

    // Sample smooth curve points across [minDose/3, maxDose*3]
    const curvePoints = [];
    const cLogMin = Math.log10(minDose) - 0.35;
    const cLogMax = Math.log10(maxDose) + 0.35;
    for (let i = 0; i <= 60; i++) {
      const lx = cLogMin + ((cLogMax - cLogMin) * i) / 60;
      const d = Math.pow(10, lx);
      curvePoints.push({
        dose: d,
        logDose: lx,
        value: predict(d, best.top, best.bottom, best.logIc50, best.hill),
      });
    }

    return {
      ic50,
      logIc50: best.logIc50,
      hillSlope: best.hill,
      top: best.top,
      bottom: best.bottom,
      r2,
      minDose,
      maxDose,
      inRange: ic50 >= minDose * 0.5 && ic50 <= maxDose * 2,
      curvePoints,
    };
  }

  /**
   * Computes normalized well metrics, group summaries, Welch's t-tests vs Control,
   * and optional dose-response IC50 fits from an analysis result.
   */
  function computeStatistics(analysisResult, metricKey) {
    const wells = analysisResult ? analysisResult.wells : [];
    const activeBlanks = wells.filter((w) => !w.excluded && w.role === 'blank');
    const activeControls = wells.filter((w) => !w.excluded && w.role === 'control');

    const blankArea = activeBlanks.length ? mean(activeBlanks.map((w) => w.areaPct)) : 0;
    const blankIOD = activeBlanks.length ? mean(activeBlanks.map((w) => w.integratedOD)) : 0;
    const blankIntensity = activeBlanks.length ? mean(activeBlanks.map((w) => w.colonyIntensityPct)) : 0;

    const ctrlAreaRaw = activeControls.length ? mean(activeControls.map((w) => w.areaPct)) : null;
    const ctrlIODRaw = activeControls.length ? mean(activeControls.map((w) => w.integratedOD)) : null;
    const ctrlIntensityRaw = activeControls.length ? mean(activeControls.map((w) => w.colonyIntensityPct)) : null;

    const ctrlAreaNet = ctrlAreaRaw != null ? Math.max(1e-6, ctrlAreaRaw - blankArea) : null;
    const ctrlIODNet = ctrlIODRaw != null ? Math.max(1e-6, ctrlIODRaw - blankIOD) : null;
    const ctrlIntensityNet = ctrlIntensityRaw != null ? Math.max(1e-6, ctrlIntensityRaw - blankIntensity) : null;

    // Control plating efficiency for clonogenic Surviving Fraction (SF)
    const ctrlPEs = activeControls
      .filter((w) => w.cellsSeeded > 0)
      .map((w) => (w.colonyCount / w.cellsSeeded) * 100);
    const meanCtrlPE = ctrlPEs.length ? mean(ctrlPEs) : null;

    const enrichedWells = wells.map((w) => {
      const netArea = Math.max(0, w.areaPct - blankArea);
      const netIOD = Math.max(0, w.integratedOD - blankIOD);
      const netIntensity = Math.max(0, w.colonyIntensityPct - blankIntensity);

      const normAreaSurvivalPct = ctrlAreaNet != null ? (netArea / ctrlAreaNet) * 100 : null;
      const normIodSurvivalPct = ctrlIODNet != null ? (netIOD / ctrlIODNet) * 100 : null;
      const normIntensitySurvivalPct = ctrlIntensityNet != null ? (netIntensity / ctrlIntensityNet) * 100 : null;

      const platingEfficiencyPct = w.cellsSeeded > 0 ? (w.colonyCount / w.cellsSeeded) * 100 : null;
      const survivingFraction =
        platingEfficiencyPct != null && meanCtrlPE > 0 ? platingEfficiencyPct / meanCtrlPE : null;

      return Object.assign({}, w, {
        netAreaPct: netArea,
        netIntegratedOD: netIOD,
        normAreaSurvivalPct,
        normIodSurvivalPct,
        normIntensitySurvivalPct,
        platingEfficiencyPct,
        survivingFraction,
      });
    });

    // Group active non-blank wells by condition label
    const groupMap = new Map();
    for (const w of enrichedWells) {
      if (w.excluded || w.role === 'blank') continue;
      const key = (w.condition || w.id).trim();
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          condition: key,
          role: w.role,
          dose: w.dose,
          doseUnit: w.doseUnit || '',
          wells: [],
        });
      }
      const g = groupMap.get(key);
      g.wells.push(w);
      if (w.role === 'control') g.role = 'control';
      if (g.dose == null && w.dose != null) g.dose = w.dose;
    }

    const activeMetric = metricKey || 'areaPct';
    const controlWellsForTest = enrichedWells.filter((w) => !w.excluded && w.role === 'control');
    const controlMetricVals = controlWellsForTest
      .map((w) => w[activeMetric])
      .filter((v) => v != null && Number.isFinite(v));

    const groups = [];
    for (const g of groupMap.values()) {
      const areaVals = g.wells.map((w) => w.areaPct);
      const intVals = g.wells.map((w) => w.colonyIntensityPct);
      const iodVals = g.wells.map((w) => w.integratedOD);
      const colVals = g.wells.map((w) => w.colonyCount);
      const survVals = g.wells
        .map((w) => w.normIodSurvivalPct)
        .filter((v) => v != null && Number.isFinite(v));
      const areaSurvVals = g.wells
        .map((w) => w.normAreaSurvivalPct)
        .filter((v) => v != null && Number.isFinite(v));
      const sfVals = g.wells
        .map((w) => w.survivingFraction)
        .filter((v) => v != null && Number.isFinite(v));

      const metricVals = g.wells
        .map((w) => w[activeMetric])
        .filter((v) => v != null && Number.isFinite(v));

      const isControl = g.role === 'control';
      const test =
        isControl || controlMetricVals.length < 2
          ? { t: null, df: null, pValue: null, stars: isControl ? 'Ref' : '—' }
          : welchTTest(metricVals, controlMetricVals);

      const mArea = mean(areaVals);
      const sdArea = sampleSD(areaVals);
      const mIOD = mean(iodVals);
      const sdIOD = sampleSD(iodVals);
      const mSurv = survVals.length ? mean(survVals) : null;
      const sdSurv = survVals.length >= 2 ? sampleSD(survVals) : null;

      groups.push({
        condition: g.condition,
        role: g.role,
        dose: g.dose,
        doseUnit: g.doseUnit,
        n: g.wells.length,
        wellIds: g.wells.map((w) => w.id),
        wells: g.wells,
        areaPctMean: mArea,
        areaPctSD: sdArea,
        areaPctCV: mArea > 1e-6 && g.wells.length >= 2 ? (sdArea / mArea) * 100 : null,
        colonyIntensityMean: mean(intVals),
        colonyIntensitySD: sampleSD(intVals),
        integratedODMean: mIOD,
        integratedODSD: sdIOD,
        colonyCountMean: mean(colVals),
        colonyCountSD: sampleSD(colVals),
        normIodSurvivalMean: mSurv,
        normIodSurvivalSD: sdSurv,
        normAreaSurvivalMean: areaSurvVals.length ? mean(areaSurvVals) : null,
        normAreaSurvivalSD: areaSurvVals.length >= 2 ? sampleSD(areaSurvVals) : null,
        survivingFractionMean: sfVals.length ? mean(sfVals) : null,
        survivingFractionSD: sfVals.length >= 2 ? sampleSD(sfVals) : null,
        activeMetricMean: metricVals.length ? mean(metricVals) : null,
        activeMetricSD: metricVals.length >= 2 ? sampleSD(metricVals) : 0,
        activeMetricValues: metricVals,
        welch: test,
      });
    }

    // Fit dose-response curve using normalized survival (fallback to % area if no control assigned)
    const doseMetricKey =
      ctrlIODNet != null
        ? activeMetric === 'areaPct' || activeMetric === 'normAreaSurvivalPct'
          ? 'normAreaSurvivalPct'
          : 'normIodSurvivalPct'
        : 'areaPct';

    const dosePoints = enrichedWells
      .filter((w) => !w.excluded && w.role !== 'blank' && w.dose != null && Number.isFinite(w.dose))
      .map((w) => ({
        wellId: w.id,
        condition: w.condition,
        dose: w.dose,
        doseUnit: w.doseUnit || '',
        value: w[doseMetricKey],
      }))
      .filter((p) => p.value != null && Number.isFinite(p.value));

    const doseResponse = dosePoints.length >= 3 ? fitDoseResponse4PL(dosePoints) : null;
    const doseUnit =
      dosePoints.find((p) => p.doseUnit && p.doseUnit.trim())?.doseUnit ||
      enrichedWells.find((w) => w.doseUnit && w.doseUnit.trim())?.doseUnit ||
      '';

    return {
      wells: enrichedWells,
      groups,
      baselines: {
        blankArea,
        blankIOD,
        blankIntensity,
        ctrlAreaRaw,
        ctrlIODRaw,
        ctrlIntensityRaw,
        meanCtrlPE,
      },
      doseMetricKey,
      doseUnit,
      dosePoints,
      doseResponse,
    };
  }

  const api = {
    mean,
    sampleSD,
    welchTTest,
    fitDoseResponse4PL,
    computeStatistics,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.StatsEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
