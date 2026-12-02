/* OncoLab Studio (Browser Edition) — Universal Pharmacology & Assay QC Engine
 * Zero external dependencies; works offline (file://), on GitHub Pages, Domino, and Node.js.
 */
(function (root) {
  'use strict';

  var NS = (root.OncoLab = root.OncoLab || {});

  function mean(arr) {
    if (!arr.length) return 0;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function sd(arr) {
    if (arr.length < 2) return 0;
    var m = mean(arr);
    var v = 0;
    for (var i = 0; i < arr.length; i++) v += (arr[i] - m) * (arr[i] - m);
    return Math.sqrt(v / (arr.length - 1));
  }

  function eval4PL(conc, bottom, top, log10Ic50, hill, decreasing) {
    var ic50 = Math.pow(10, log10Ic50);
    var ratio = conc / Math.max(ic50, 1e-12);
    var p = Math.pow(Math.max(ratio, 1e-12), decreasing ? hill : -hill);
    return bottom + (top - bottom) / (1 + p);
  }

  /**
   * Nelder-Mead simplex minimizer for bounded 4PL dose-response fitting.
   */
  function nelderMead(fn, x0, step, maxIter) {
    var n = x0.length;
    var simplex = [x0.slice()];
    for (var i = 0; i < n; i++) {
      var pt = x0.slice();
      pt[i] += step[i];
      simplex.push(pt);
    }
    var vals = simplex.map(fn);

    for (var iter = 0; iter < maxIter; iter++) {
      var order = simplex.map(function (_, idx) { return idx; }).sort(function (a, b) { return vals[a] - vals[b]; });
      simplex = order.map(function (idx) { return simplex[idx]; });
      vals = order.map(function (idx) { return vals[idx]; });

      if (Math.abs(vals[n] - vals[0]) < 1e-10) break;

      var centroid = new Array(n).fill(0);
      for (var i2 = 0; i2 < n; i2++) {
        for (var j = 0; j < n; j++) centroid[j] += simplex[i2][j] / n;
      }

      var xr = centroid.map(function (c, j) { return c + (c - simplex[n][j]); });
      var fr = fn(xr);

      if (fr < vals[0]) {
        var xe = centroid.map(function (c, j) { return c + 2 * (xr[j] - c); });
        var fe = fn(xe);
        if (fe < fr) { simplex[n] = xe; vals[n] = fe; }
        else { simplex[n] = xr; vals[n] = fr; }
      } else if (fr < vals[n - 1]) {
        simplex[n] = xr;
        vals[n] = fr;
      } else {
        var xc = centroid.map(function (c, j) { return c + 0.5 * (simplex[n][j] - c); });
        var fc = fn(xc);
        if (fc < vals[n]) {
          simplex[n] = xc;
          vals[n] = fc;
        } else {
          for (var k = 1; k <= n; k++) {
            for (var d = 0; d < n; d++) {
              simplex[k][d] = simplex[0][d] + 0.5 * (simplex[k][d] - simplex[0][d]);
            }
            vals[k] = fn(simplex[k]);
          }
        }
      }
    }
    return { params: simplex[0], sse: vals[0] };
  }

  function fit4PL(concs, responses, opts) {
    opts = opts || {};
    var decreasing = opts.decreasing !== false;
    var xs = [];
    var ys = [];
    for (var i = 0; i < concs.length; i++) {
      if (Number.isFinite(concs[i]) && concs[i] > 0 && Number.isFinite(responses[i])) {
        xs.push(concs[i]);
        ys.push(responses[i]);
      }
    }
    if (xs.length < 4) {
      return { converged: false, message: 'Requires >=4 positive concentration points' };
    }

    var minC = Math.min.apply(null, xs);
    var maxC = Math.max.apply(null, xs);
    var logMin = Math.log10(minC);
    var logMax = Math.log10(maxC);
    var yMin = Math.min.apply(null, ys);
    var yMax = Math.max.apply(null, ys);
    var ySpan = Math.max(yMax - yMin, 1);

    // Detect flat/inactive response before forcing a sigmoid
    if (ySpan < 14 && (decreasing ? yMin > 75 : yMax < 25)) {
      return {
        converged: false,
        inactive: true,
        rSquared: 0,
        minTested: minC,
        maxTested: maxC,
        emaxObserved: decreasing ? Math.round((100 - yMin) * 100) / 100 : Math.round(yMax * 100) / 100,
        relativeIc50: { status: 'not_estimable', value: null, display: 'Not estimable (flat)' },
        absoluteIc50: { status: 'not_reached', value: null, display: '> ' + maxC + ' µM (not reached)' },
        auc: computeTrapezoidalAuc(xs, ys),
      };
    }

    var bLo = opts.bottomMin !== undefined ? opts.bottomMin : Math.min(0, yMin - 0.5 * ySpan);
    var bHi = yMax;
    var tLo = yMin;
    var tHi = opts.topMax !== undefined ? opts.topMax : yMax + 0.5 * ySpan;

    function objective(p) {
      var b = p[0], t = p[1], lm = p[2], h = p[3];
      var pen = 0;
      if (b < bLo) pen += 1e5 * (bLo - b) * (bLo - b);
      if (b > bHi) pen += 1e5 * (b - bHi) * (b - bHi);
      if (t < tLo) pen += 1e5 * (tLo - t) * (tLo - t);
      if (t > tHi) pen += 1e5 * (t - tHi) * (t - tHi);
      if (b > t) pen += 1e5 * (b - t) * (b - t);
      if (lm < logMin - 2) pen += 1e5 * Math.pow(logMin - 2 - lm, 2);
      if (lm > logMax + 2) pen += 1e5 * Math.pow(lm - (logMax + 2), 2);
      if (h < 0.2) pen += 1e5 * Math.pow(0.2 - h, 2);
      if (h > 6.0) pen += 1e5 * Math.pow(h - 6.0, 2);

      var sse = pen;
      for (var k = 0; k < xs.length; k++) {
        var pred = eval4PL(xs[k], b, t, lm, h, decreasing);
        var d = pred - ys[k];
        sse += d * d;
      }
      return sse;
    }

    var starts = [
      logMin + 0.25 * (logMax - logMin),
      logMin + 0.5 * (logMax - logMin),
      logMin + 0.75 * (logMax - logMin),
      logMax + 0.3,
    ];
    var best = null;
    for (var s = 0; s < starts.length; s++) {
      var cand = nelderMead(
        objective,
        [Math.max(bLo + 0.1, yMin), Math.min(tHi - 0.1, yMax), starts[s], 1.2],
        [Math.max(2, ySpan * 0.12), Math.max(2, ySpan * 0.12), 0.6, 0.4],
        1200
      );
      if (!best || cand.sse < best.sse) best = cand;
    }

    var bottom = best.params[0];
    var top = best.params[1];
    var logIc50 = best.params[2];
    var hill = best.params[3];
    var ic50Val = Math.pow(10, logIc50);

    var yMean = mean(ys);
    var ssTot = 0;
    var ssRes = 0;
    for (var m = 0; m < xs.length; m++) {
      var py = eval4PL(xs[m], bottom, top, logIc50, hill, decreasing);
      ssRes += (ys[m] - py) * (ys[m] - py);
      ssTot += (ys[m] - yMean) * (ys[m] - yMean);
    }
    var r2 = ssTot > 1e-12 ? Math.max(-1, Math.min(1, 1 - ssRes / ssTot)) : 0;

    function formatPotency(val) {
      if (val === null || !Number.isFinite(val)) {
        return { status: 'not_reached', value: null, display: '> ' + maxC + ' µM (not reached)' };
      }
      if (val < minC) {
        return { status: 'below_tested_range', value: null, display: '< ' + minC + ' µM' };
      }
      if (val > maxC) {
        return { status: 'above_tested_range', value: null, display: '> ' + maxC + ' µM' };
      }
      var txt = val < 0.01 ? (val * 1000).toFixed(2) + ' nM' : val.toFixed(4) + ' µM';
      return { status: 'in_range', value: Number(val.toPrecision(4)), display: txt };
    }

    // Solve exact crossing of y = 50 for Absolute IC50/EC50
    var absVal = null;
    if ((top > 50 && bottom < 50) || (bottom > 50 && top < 50)) {
      var frac = (top - bottom) / (50 - bottom) - 1;
      if (frac > 0) {
        var expnt = decreasing ? 1 / hill : -1 / hill;
        absVal = ic50Val * Math.pow(frac, expnt);
      }
    }

    var curveX = [];
    var curveY = [];
    var nGrid = 70;
    for (var g = 0; g < nGrid; g++) {
      var lx = logMin + (g / (nGrid - 1)) * (logMax - logMin);
      var cx = Math.pow(10, lx);
      curveX.push(cx);
      curveY.push(eval4PL(cx, bottom, top, logIc50, hill, decreasing));
    }

    return {
      converged: true,
      inactive: false,
      bottom: Math.round(bottom * 100) / 100,
      top: Math.round(top * 100) / 100,
      hill: Math.round(hill * 1000) / 1000,
      rSquared: Math.round(r2 * 10000) / 10000,
      minTested: minC,
      maxTested: maxC,
      emaxObserved: decreasing ? Math.round((100 - yMin) * 100) / 100 : Math.round(yMax * 100) / 100,
      relativeIc50: formatPotency(ic50Val),
      absoluteIc50: formatPotency(absVal),
      auc: computeTrapezoidalAuc(xs, ys),
      curveX: curveX,
      curveY: curveY,
    };
  }

  function computeTrapezoidalAuc(xs, ys) {
    var byDose = {};
    for (var i = 0; i < xs.length; i++) {
      var k = String(xs[i]);
      if (!byDose[k]) byDose[k] = [];
      byDose[k].push(ys[i]);
    }
    var doses = Object.keys(byDose).map(Number).sort(function (a, b) { return a - b; });
    if (doses.length < 2) return 0;
    var area = 0;
    for (var j = 1; j < doses.length; j++) {
      var dx = Math.log10(doses[j]) - Math.log10(doses[j - 1]);
      var y1 = mean(byDose[String(doses[j - 1])]);
      var y2 = mean(byDose[String(doses[j])]);
      area += 0.5 * (y1 + y2) * dx;
    }
    return Math.round(area * 100) / 100;
  }

  function computePlateQC(records) {
    var blanks = records.filter(function (r) { return r.control_type === 'blank'; }).map(function (r) { return r.raw; });
    var vehs = records.filter(function (r) { return r.control_type === 'vehicle'; }).map(function (r) { return r.raw; });
    var poss = records.filter(function (r) { return r.control_type === 'positive'; }).map(function (r) { return r.raw; });
    var t0s = records.filter(function (r) { return r.control_type === 't0'; }).map(function (r) { return r.raw; });

    var blankMean = blanks.length ? mean(blanks) : 0;
    var vehMean = vehs.length ? mean(vehs) : 100;
    var vehSd = sd(vehs);
    var posMean = poss.length ? mean(poss) : 0;
    var posSd = sd(poss);
    var t0Mean = t0s.length ? mean(t0s) : null;

    var denom = Math.abs(vehMean - posMean);
    var zPrime = vehs.length >= 2 && poss.length >= 2 && denom > 1e-9
      ? 1 - (3 * (vehSd + posSd)) / denom
      : null;
    var vehCv = vehMean > 1e-9 ? (100 * vehSd) / vehMean : 0;
    var sb = posMean > 1e-9 ? vehMean / posMean : null;

    return {
      blankMean: Math.round(blankMean * 10) / 10,
      vehicleMean: Math.round(vehMean * 10) / 10,
      vehicleCvPct: Math.round(vehCv * 100) / 100,
      positiveMean: Math.round(posMean * 10) / 10,
      t0Mean: t0Mean !== null ? Math.round(t0Mean * 10) / 10 : null,
      zPrime: zPrime !== null ? Math.round(zPrime * 1000) / 1000 : null,
      signalToBackground: sb !== null ? Math.round(sb * 100) / 100 : null,
      status: zPrime === null ? 'warning' : zPrime >= 0.5 ? 'pass' : zPrime >= 0 ? 'warning' : 'fail',
    };
  }

  function generateSyntheticOncologyStudy() {
    var seed = 2026;
    function rand() {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    function randn() {
      var u = Math.max(rand(), 1e-7);
      var v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    var concs = [0.003, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0, 30.0];
    var models = [
      { cellLine: 'MDA-MB-231', veh: 40000, t0: 10000, blank: 400, pos: 600 },
      { cellLine: 'MCF-7', veh: 36000, t0: 9500, blank: 380, pos: 580 },
    ];
    var specs = [
      { compound: 'ONC-101_ATRi', ic50: { 'MDA-MB-231': 0.12, 'MCF-7': 1.45 }, floor: { 'MDA-MB-231': 4, 'MCF-7': 6 }, hill: 1.35 },
      { compound: 'ONC-204_CDK46i', ic50: { 'MDA-MB-231': 0.55, 'MCF-7': 0.32 }, floor: { 'MDA-MB-231': 26, 'MCF-7': 25 }, hill: 1.15 },
      { compound: 'ONC-309_Partial', ic50: { 'MDA-MB-231': 0.40, 'MCF-7': 0.85 }, floor: { 'MDA-MB-231': 62, 'MCF-7': 68 }, hill: 1.10 },
      { compound: 'ONC-412_Inactive', ic50: { 'MDA-MB-231': 500, 'MCF-7': 500 }, floor: { 'MDA-MB-231': 95, 'MCF-7': 96 }, hill: 1.0 },
    ];

    var rows = [];
    models.forEach(function (m) {
      for (var c = 0; c < 6; c++) {
        rows.push({ plate_id: m.cellLine + '_P1', cell_line: m.cellLine, compound: 'Blank', concentration: 0, control_type: 'blank', raw: Math.max(50, m.blank + randn() * 25) });
        rows.push({ plate_id: m.cellLine + '_P1', cell_line: m.cellLine, compound: 'T0', concentration: 0, control_type: 't0', raw: Math.max(500, m.t0 + randn() * 450) });
        rows.push({ plate_id: m.cellLine + '_P1', cell_line: m.cellLine, compound: 'DMSO', concentration: 0, control_type: 'vehicle', raw: Math.max(1000, m.veh + randn() * 1400) });
        rows.push({ plate_id: m.cellLine + '_P1', cell_line: m.cellLine, compound: 'Staurosporine', concentration: 10, control_type: 'positive', raw: Math.max(100, m.pos + randn() * 70) });
      }
      specs.forEach(function (sp) {
        concs.forEach(function (conc) {
          var ic = sp.ic50[m.cellLine];
          var fl = sp.floor[m.cellLine];
          var pct = fl + (100 - fl) / (1 + Math.pow(conc / ic, sp.hill));
          for (var rep = 1; rep <= 3; rep++) {
            var raw = m.blank + ((m.veh - m.blank) * (pct / 100)) * (1 + randn() * 0.035);
            rows.push({
              plate_id: m.cellLine + '_P1',
              cell_line: m.cellLine,
              compound: sp.compound,
              concentration: conc,
              control_type: 'treatment',
              bio_rep: 'Rep_' + rep,
              raw: Math.round(Math.max(10, raw)),
            });
          }
        });
      });
    });
    return rows;
  }

  function parseAssayCsv(text) {
    var lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    var delim = lines[0].indexOf('\t') >= 0 ? '\t' : ',';
    var headers = lines[0].split(delim).map(function (h) { return h.trim().toLowerCase(); });
    var idx = function (names) {
      for (var i = 0; i < names.length; i++) {
        var pos = headers.indexOf(names[i]);
        if (pos >= 0) return pos;
      }
      return -1;
    };
    var iComp = idx(['compound', 'drug', 'treatment', 'name']);
    var iConc = idx(['concentration', 'conc', 'dose', 'concentration_um']);
    var iRaw = idx(['raw', 'response', 'signal', 'value', 'viability', 'luminescence']);
    var iCtrl = idx(['control_type', 'role', 'type']);
    var iCell = idx(['cell_line', 'model', 'cell']);
    var iPlate = idx(['plate_id', 'plate']);

    var out = [];
    for (var r = 1; r < lines.length; r++) {
      var cols = lines[r].split(delim);
      var rawVal = Number(cols[iRaw >= 0 ? iRaw : 2]);
      if (!Number.isFinite(rawVal)) continue;
      var comp = iComp >= 0 ? cols[iComp].trim() : 'Compound_1';
      var conc = iConc >= 0 ? Number(cols[iConc]) : 0;
      var ctrl = iCtrl >= 0 && cols[iCtrl] ? cols[iCtrl].trim().toLowerCase() : (conc === 0 ? 'vehicle' : 'treatment');
      out.push({
        plate_id: iPlate >= 0 && cols[iPlate] ? cols[iPlate].trim() : 'Plate_1',
        cell_line: iCell >= 0 && cols[iCell] ? cols[iCell].trim() : 'Default_Model',
        compound: comp,
        concentration: Number.isFinite(conc) ? conc : 0,
        control_type: ctrl,
        raw: rawVal,
      });
    }
    return out;
  }

  function analyzePharmacology(records, opts) {
    opts = opts || {};
    var subtractBlank = opts.subtractBlank !== false;
    var normMode = opts.normalization || 'percent_viability';

    var byPlate = {};
    records.forEach(function (r) {
      var pid = r.plate_id || 'Plate_1';
      if (!byPlate[pid]) byPlate[pid] = [];
      byPlate[pid].push(r);
    });

    var plateQcs = {};
    Object.keys(byPlate).forEach(function (pid) {
      plateQcs[pid] = computePlateQC(byPlate[pid]);
    });

    // Group treatment rows by compound + cell_line
    var groups = {};
    records.forEach(function (r) {
      if (r.control_type !== 'treatment') return;
      var qc = plateQcs[r.plate_id || 'Plate_1'];
      var bg = subtractBlank ? qc.blankMean : 0;
      var vehNet = Math.max(qc.vehicleMean - bg, 1e-6);
      var rawNet = r.raw - bg;
      var viabPct = (100 * rawNet) / vehNet; // Unclipped!

      var grVal = null;
      var nciGrowth = null;
      if (qc.t0Mean !== null) {
        var t0Net = qc.t0Mean - bg;
        if (t0Net > 0 && vehNet > 1.05 * t0Net) {
          if (rawNet > 0) {
            grVal = Math.pow(2, Math.log2(rawNet / t0Net) / Math.log2(vehNet / t0Net)) - 1;
          }
          nciGrowth = rawNet >= t0Net
            ? (100 * (rawNet - t0Net)) / (vehNet - t0Net)
            : (100 * (rawNet - t0Net)) / t0Net;
        }
      }

      var yNorm = normMode === 'percent_inhibition' ? 100 - viabPct
        : normMode === 'gr_value' && grVal !== null ? grVal * 100
        : normMode === 'nci60_percent_growth' && nciGrowth !== null ? nciGrowth
        : viabPct;

      var key = r.compound + '||' + (r.cell_line || 'Default');
      if (!groups[key]) {
        groups[key] = {
          compound: r.compound,
          cellLine: r.cell_line || 'Default',
          plateId: r.plate_id || 'Plate_1',
          concs: [],
          ys: [],
          grs: [],
          grConcs: [],
        };
      }
      groups[key].concs.push(r.concentration);
      groups[key].ys.push(yNorm);
      if (grVal !== null && Number.isFinite(grVal)) {
        groups[key].grConcs.push(r.concentration);
        groups[key].grs.push(grVal);
      }
    });

    var decreasing = normMode !== 'percent_inhibition';
    var series = Object.keys(groups).map(function (k) {
      var g = groups[k];
      var fit = fit4PL(g.concs, g.ys, { decreasing: decreasing });
      var grMax = g.grs.length ? Math.round(Math.min.apply(null, g.grs) * 1000) / 1000 : null;
      var grFit = g.grConcs.length >= 4
        ? fit4PL(g.grConcs, g.grs.map(function (v) { return (v + 1) * 50; }), { decreasing: true, bottomMin: -50, topMax: 120 })
        : null;
      var phenotype = grMax === null ? 'viability_only'
        : fit.inactive ? 'inactive'
        : grMax < -0.15 ? 'cytotoxic'
        : grMax <= 0.35 ? 'cytostatic'
        : 'partial_inhibitor';

      return {
        seriesId: g.compound + ' (' + g.cellLine + ')',
        compound: g.compound,
        cellLine: g.cellLine,
        concs: g.concs,
        ys: g.ys,
        fit: fit,
        grmax: grMax,
        gr50Display: grFit && grFit.converged ? grFit.absoluteIc50.display : (g.grs.length ? 'Not reached' : 'Requires T0'),
        phenotype: phenotype,
      };
    });

    return {
      normalization: normMode,
      plateQcs: plateQcs,
      series: series,
    };
  }

  var api = {
    mean: mean,
    sd: sd,
    eval4PL: eval4PL,
    fit4PL: fit4PL,
    computePlateQC: computePlateQC,
    generateSyntheticOncologyStudy: generateSyntheticOncologyStudy,
    parseAssayCsv: parseAssayCsv,
    analyzePharmacology: analyzePharmacology,
  };

  NS.Pharma = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
