/* OncoLab Studio (Browser Edition) — Plate Designer, Lab Calculator, Power Planner,
 * Antibody Spectral Overlap, Kinetic Doubling Time, FCS Spillover Unmixing & PROTAC Western Blot DC50.
 */
(function (root) {
  'use strict';

  var NS = (root.OncoLab = root.OncoLab || {});

  // 1. Smart Plate Designer (96-well / 384-well)
  function generatePlateLayout(opts) {
    opts = opts || {};
    var format = opts.format === 384 ? 384 : 96;
    var rows = format === 384 ? 16 : 8;
    var cols = format === 384 ? 24 : 12;
    var topConc = Number(opts.topConc || 10);
    var fold = Number(opts.fold || 3);
    var stockMm = Number(opts.stockMm || 10);
    var wellVolUl = Number(opts.wellVolUl || 100);
    var maxDmspPct = Number(opts.maxDmsoPct || 0.5);
    var compound = opts.compound || 'ONC-101_ATRi';

    var wells = [];
    var dmsoAlerts = [];
    for (var r = 0; r < rows; r++) {
      var rowL = String.fromCharCode(65 + r);
      for (var c = 1; c <= cols; c++) {
        var wellId = rowL + (c < 10 ? '0' + c : '' + c);
        var role = 'empty', comp = '', conc = 0;
        if (c === 1) {
          role = r < rows / 2 ? 'blank' : 't0';
          comp = role === 'blank' ? 'Blank' : 'Day0_T0';
        } else if (c === cols) {
          role = r < rows / 2 ? 'vehicle' : 'positive';
          comp = role === 'vehicle' ? 'DMSO' : 'Staurosporine';
          conc = role === 'positive' ? 10 : 0;
        } else if (c >= 2 && c <= Math.min(cols - 1, 10)) {
          role = 'treatment';
          comp = compound;
          conc = Number((topConc / Math.pow(fold, c - 2)).toPrecision(4));
        }
        var dmsoPct = role === 'treatment' ? (conc / (stockMm * 1000)) * 100 : (role === 'vehicle' ? maxDmspPct : 0);
        if (dmsoPct > maxDmspPct) dmsoAlerts.push({ well: wellId, dmsoPct: Math.round(dmsoPct * 1000) / 1000 });
        var transferNl = role === 'treatment' ? Math.round(((conc / (stockMm * 1000)) * wellVolUl * 1000) / 2.5) * 2.5 : 0;
        wells.push({ well: wellId, row: r, col: c - 1, role: role, compound: comp, concentration_uM: conc, dmso_pct: Math.round(dmsoPct * 1000) / 1000, echo_nl: transferNl });
      }
    }
    return { format: format, rows: rows, cols: cols, wells: wells, dmsoAlerts: dmsoAlerts };
  }

  // 2. Laboratory Calculator (Molarity, Serial Dilution, Cell Seeding, Doubling Time, Master Mix)
  function calcMolarity(mwGmol, targetConcMm, volumeMl) {
    var massMg = mwGmol * (targetConcMm / 1000) * volumeMl;
    return { massMg: Math.round(massMg * 1000) / 1000, formula: 'm (mg) = MW (g/mol) × C (M) × V (mL)' };
  }

  function calcSerialDilution(c1Mm, c2Um, finalVolUl) {
    var v1Ul = ((c2Um / 1000) * finalVolUl) / Math.max(c1Mm, 1e-12);
    return { stockUl: Math.round(v1Ul * 1000) / 1000, diluentUl: Math.round((finalVolUl - v1Ul) * 1000) / 1000 };
  }

  function calcDoublingTime(n0, n1, hours) {
    if (n1 <= n0 || n0 <= 0 || hours <= 0) return { doublingTimeH: null, growthRatePerH: 0 };
    var k = Math.log(n1 / n0) / hours;
    return { doublingTimeH: Math.round((Math.log(2) / k) * 100) / 100, growthRatePerH: Math.round(k * 100000) / 100000 };
  }

  // 3. Experimental Planner — Statistical Power Analysis (Two-Sample t normal-t hybrid approximation)
  function erf(x) {
    var sign = x >= 0 ? 1 : -1;
    x = Math.abs(x);
    var t = 1 / (1 + 0.3275911 * x);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return sign * y;
  }

  function normCdf(z) {
    return 0.5 * (1 + erf(z / Math.SQRT2));
  }

  function computePowerCurve(effectSizeD, alpha, targetPower) {
    var zCrit = alpha <= 0.01 ? 2.5758 : 1.95996;
    var requiredN = 200;
    var achieved = 0;
    var curve = [];
    for (var n = 2; n <= 30; n++) {
      // Finite-df adjustment for two-sample t
      var df = 2 * n - 2;
      var tAdj = zCrit * (1 + (zCrit * zCrit + 1) / (4 * df));
      var ncp = effectSizeD * Math.sqrt(n / 2);
      var pw = normCdf(ncp - tAdj) + normCdf(-ncp - tAdj);
      curve.push({ n: n, power: Math.round(pw * 10000) / 10000 });
      if (pw >= targetPower && requiredN === 200) {
        requiredN = n;
        achieved = pw;
      }
    }
    return {
      requiredBioReplicatesPerGroup: requiredN,
      achievedPower: Math.round(achieved * 10000) / 10000,
      curve: curve,
    };
  }

  // 4. Antibody Panel Spectral Spillover Matrix
  var FLUOROPHORES = {
    DAPI: { em: 461, fwhm: 58, laser: 405, filter: [425, 475], brightness: 4, color: '#2563EB' },
    BV421: { em: 421, fwhm: 42, laser: 405, filter: [425, 475], brightness: 5, color: '#4F46E5' },
    FITC: { em: 519, fwhm: 46, laser: 488, filter: [515, 545], brightness: 3, color: '#16A34A' },
    AF488: { em: 519, fwhm: 44, laser: 488, filter: [515, 545], brightness: 4, color: '#10B981' },
    PE: { em: 578, fwhm: 40, laser: 561, filter: [564, 606], brightness: 5, color: '#F59E0B' },
    AF594: { em: 617, fwhm: 46, laser: 561, filter: [600, 620], brightness: 4, color: '#EA580C' },
    'PE-Cy7': { em: 785, fwhm: 52, laser: 561, filter: [750, 810], brightness: 4, color: '#DC2626' },
    AF647: { em: 668, fwhm: 42, laser: 638, filter: [655, 685], brightness: 5, color: '#9333EA' },
    APC: { em: 660, fwhm: 42, laser: 638, filter: [655, 685], brightness: 5, color: '#7C3AED' },
  };

  function evaluateAntibodyPanel(entries) {
    var wls = [];
    for (var w = 380; w <= 840; w += 4) wls.push(w);
    var specs = entries.map(function (e) {
      var fl = FLUOROPHORES[e.fluorophore] || FLUOROPHORES.AF488;
      var curve = wls.map(function (wl) {
        var sig = wl < fl.em ? fl.fwhm / 2.6 : fl.fwhm / 1.75;
        return Math.exp(-0.5 * Math.pow((wl - fl.em) / sig, 2));
      });
      return { entry: e, fl: fl, curve: curve };
    });

    var matrix = [];
    var warnings = [];
    for (var i = 0; i < specs.length; i++) {
      var row = [];
      for (var j = 0; j < specs.length; j++) {
        if (i === j) { row.push(100); continue; }
        var si = specs[i], sj = specs[j];
        var selfSum = 0, otherSum = 0;
        for (var k = 0; k < wls.length; k++) {
          if (wls[k] >= si.fl.filter[0] && wls[k] <= si.fl.filter[1]) selfSum += si.curve[k];
          if (wls[k] >= sj.fl.filter[0] && wls[k] <= sj.fl.filter[1]) otherSum += si.curve[k];
        }
        var ldiff = Math.abs(si.fl.laser - sj.fl.laser);
        var lfac = ldiff === 0 ? 1.0 : ldiff <= 90 ? 0.35 : 0.12;
        var spill = Math.min(100, Math.round((100 * (otherSum / Math.max(selfSum, 1e-6)) * lfac) * 10) / 10);
        row.push(spill);
        if (spill >= 45) {
          warnings.push('Channel Collision (' + spill + '%): ' + si.entry.fluorophore + ' -> ' + sj.entry.fluorophore);
        }
      }
      matrix.push(row);
    }
    return {
      wavelengths: wls,
      spectra: specs.map(function (s) { return { label: s.entry.target + ' (' + s.entry.fluorophore + ')', color: s.fl.color, curve: s.curve }; }),
      matrix: matrix,
      warnings: warnings,
      status: warnings.length ? 'conflict' : 'optimal',
    };
  }

  // 5. Flow Cytometry 2x2 Spillover Compensation & Biexponential Gating
  function compensate2x2(events, spillMatrix) {
    var a = spillMatrix[0][0], b = spillMatrix[0][1];
    var c = spillMatrix[1][0], d = spillMatrix[1][1];
    var det = a * d - b * c;
    if (Math.abs(det) < 1e-12) return events;
    // X_comp = X_meas @ inv(S)
    var inv00 = d / det, inv01 = -b / det;
    var inv10 = -c / det, inv11 = a / det;
    return events.map(function (ev) {
      return [ev[0] * inv00 + ev[1] * inv10, ev[0] * inv01 + ev[1] * inv11];
    });
  }

  // 6. Western Blot PROTAC DC50 / Dmax Densitometry
  function analyzeWesternProtac(lanes) {
    var veh = lanes.filter(function (l) { return l.concentration_uM === 0; });
    var baseRatio = veh.length ? (veh[0].target_iod / Math.max(veh[0].loading_iod, 1e-6)) : 1;
    var normalized = lanes.map(function (l) {
      var ratio = l.target_iod / Math.max(l.loading_iod, 1e-6);
      var remPct = Math.round((100 * ratio / Math.max(baseRatio, 1e-9)) * 100) / 100;
      return {
        lane: l.lane,
        concentration_uM: l.concentration_uM,
        remaining_pct: remPct,
        degradation_pct: Math.round((100 - remPct) * 100) / 100,
      };
    });
    var treated = normalized.filter(function (l) { return l.concentration_uM > 0; });
    var dmax = Math.max.apply(null, treated.map(function (l) { return l.degradation_pct; }));
    var Pharma = NS.Pharma || (typeof require === 'function' ? require('./pharma.js') : null);
    var fit = Pharma ? Pharma.fit4PL(
      treated.map(function (l) { return l.concentration_uM; }),
      treated.map(function (l) { return l.remaining_pct; }),
      { decreasing: true }
    ) : null;
    return {
      lanes: normalized,
      dmaxObservedPct: Math.round(dmax * 100) / 100,
      dc50Display: fit && fit.converged ? fit.relativeIc50.display : 'N/A',
      dc50Value: fit && fit.converged ? fit.relativeIc50.value : null,
    };
  }

  var api = {
    FLUOROPHORES: FLUOROPHORES,
    generatePlateLayout: generatePlateLayout,
    calcMolarity: calcMolarity,
    calcSerialDilution: calcSerialDilution,
    calcDoublingTime: calcDoublingTime,
    computePowerCurve: computePowerCurve,
    evaluateAntibodyPanel: evaluateAntibodyPanel,
    compensate2x2: compensate2x2,
    analyzeWesternProtac: analyzeWesternProtac,
  };

  NS.Tools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
