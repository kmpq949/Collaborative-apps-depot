/* OncoLab Studio (Browser Edition) — Drug Combination & Synergy Engine
 * Implements Bliss Independence, HSA, and Loewe Additivity (bisection root-finding)
 * strictly client-side with zero external dependencies.
 */
(function (root) {
  'use strict';

  var NS = (root.OncoLab = root.OncoLab || {});

  function evalMono(conc, monoFit) {
    if (conc <= 0 || !monoFit || !monoFit.converged) return 0;
    var ic50 = Math.pow(10, monoFit.logIc50);
    var p = Math.pow(conc / Math.max(ic50, 1e-12), monoFit.hill);
    return monoFit.bottom + ((monoFit.top - monoFit.bottom) * p) / (1 + p);
  }

  function fitMonotherapyInhib(concs, inhibFrac) {
    var xs = [], ys = [];
    for (var i = 0; i < concs.length; i++) {
      if (concs[i] > 0) {
        xs.push(concs[i]);
        ys.push(Math.max(0, Math.min(1, inhibFrac[i])) * 100);
      }
    }
    var Pharma = NS.Pharma || (typeof require === 'function' ? require('./pharma.js') : null);
    if (!Pharma || xs.length < 4) return { converged: false };
    var f = Pharma.fit4PL(xs, ys, { decreasing: false, bottomMin: 0, topMax: 100 });
    if (!f.converged) return { converged: false };
    var icVal = f.relativeIc50.value || Math.sqrt(Math.min.apply(null, xs) * Math.max.apply(null, xs));
    return {
      converged: true,
      bottom: Math.max(0, f.bottom / 100),
      top: Math.min(1, f.top / 100),
      logIc50: Math.log10(Math.max(icVal, 1e-9)),
      hill: Math.max(0.25, f.hill),
    };
  }

  function solveLoeweExpected(ca, cb, fitA, fitB, ea, eb) {
    if (ca <= 0) return eb;
    if (cb <= 0) return ea;
    if (!fitA.converged || !fitB.converged) return Math.max(ea, eb);

    var eMax = Math.min(fitA.top, fitB.top) - 1e-4;
    var eMin = Math.max(fitA.bottom, fitB.bottom) + 1e-4;
    if (eMax <= eMin) return Math.max(ea, eb);

    function invDose(e, fit) {
      var frac = (e - fit.bottom) / Math.max(fit.top - e, 1e-9);
      if (frac <= 0) return Infinity;
      return Math.pow(10, fit.logIc50) * Math.pow(frac, 1 / fit.hill);
    }

    function loeweSum(e) {
      return ca / Math.max(invDose(e, fitA), 1e-12) + cb / Math.max(invDose(e, fitB), 1e-12) - 1;
    }

    var lo = Math.max(eMin, Math.max(ea, eb) * 0.5);
    var hi = eMax;
    if (loeweSum(lo) <= 0) return lo;
    if (loeweSum(hi) >= 0) return Math.max(ea, eb);

    for (var it = 0; it < 40; it++) {
      var mid = 0.5 * (lo + hi);
      if (loeweSum(mid) > 0) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  function analyzeSynergyMatrix(pair) {
    var concsA = pair.concsA;
    var concsB = pair.concsB;
    var obs = pair.inhibitionPct; // [i][j] in 0..100

    var monoA = concsA.map(function (_, i) { return obs[i][0] / 100; });
    var monoB = concsB.map(function (_, j) { return obs[0][j] / 100; });
    var fitA = fitMonotherapyInhib(concsA, monoA);
    var fitB = fitMonotherapyInhib(concsB, monoB);

    var blissMat = [], hsaMat = [], loeweMat = [];
    var blissVals = [], hsaVals = [], loeweVals = [];

    for (var i = 0; i < concsA.length; i++) {
      var bRow = [], hRow = [], lRow = [];
      for (var j = 0; j < concsB.length; j++) {
        var y = obs[i][j] / 100;
        var ea = Math.max(0, Math.min(1, monoA[i]));
        var eb = Math.max(0, Math.min(1, monoB[j]));

        var eBliss = ea + eb - ea * eb;
        var eHsa = Math.max(ea, eb);
        var eLoewe = solveLoeweExpected(concsA[i], concsB[j], fitA, fitB, ea, eb);

        var dB = Math.round((y - eBliss) * 1000) / 10;
        var dH = Math.round((y - eHsa) * 1000) / 10;
        var dL = Math.round((y - eLoewe) * 1000) / 10;

        bRow.push(dB);
        hRow.push(dH);
        lRow.push(dL);
        if (concsA[i] > 0 && concsB[j] > 0) {
          blissVals.push(dB);
          hsaVals.push(dH);
          loeweVals.push(dL);
        }
      }
      blissMat.push(bRow);
      hsaMat.push(hRow);
      loeweMat.push(lRow);
    }

    function avg(arr) {
      if (!arr.length) return 0;
      return Math.round((arr.reduce(function (a, b) { return a + b; }, 0) / arr.length) * 100) / 100;
    }

    var mBliss = avg(blissVals);
    var mHsa = avg(hsaVals);
    var mLoewe = avg(loeweVals);
    var cls = mBliss >= 8 ? 'SYNERGISTIC' : mBliss <= -8 ? 'ANTAGONISTIC' : 'ADDITIVE';

    return {
      name: pair.name,
      drugA: pair.drugA,
      drugB: pair.drugB,
      concsA: concsA,
      concsB: concsB,
      observedInhibitionPct: obs,
      meanBliss: mBliss,
      meanHsa: mHsa,
      meanLoewe: mLoewe,
      classification: cls,
      matrices: { bliss: blissMat, hsa: hsaMat, loewe: loeweMat },
    };
  }

  function generateSyntheticSynergyPairs() {
    var concsA = [0, 0.03, 0.1, 0.3, 1.0, 3.0];
    var concsB = [0, 0.03, 0.1, 0.3, 1.0, 3.0];

    function build(name, drugA, drugB, icA, icB, bonus) {
      var mat = concsA.map(function (ca) {
        return concsB.map(function (cb) {
          var ea = ca > 0 ? 0.92 / (1 + Math.pow(icA / ca, 1.3)) : 0;
          var eb = cb > 0 ? 0.90 / (1 + Math.pow(icB / cb, 1.3)) : 0;
          var bliss = ea + eb - ea * eb;
          var boost = (ca > 0 && cb > 0) ? bonus * Math.exp(-0.5 * (Math.pow(Math.log10(ca / icA), 2) + Math.pow(Math.log10(cb / icB), 2))) : 0;
          return Math.round(Math.max(0, Math.min(99, (bliss + boost) * 100)) * 10) / 10;
        });
      });
      return analyzeSynergyMatrix({ name: name, drugA: drugA, drugB: drugB, concsA: concsA, concsB: concsB, inhibitionPct: mat });
    }

    return [
      build('Olaparib + ATRi (MDA-MB-231)', 'Olaparib', 'ONC-101_ATRi', 0.45, 0.35, 0.28),
      build('Sham Self-Combination (Additive)', 'Compound_X', 'Compound_X', 0.30, 0.30, 0.0),
      build('CDK4/6i + Paclitaxel (Antagonistic)', 'Palbociclib', 'Paclitaxel', 0.35, 0.25, -0.26),
    ];
  }

  var api = {
    analyzeSynergyMatrix: analyzeSynergyMatrix,
    generateSyntheticSynergyPairs: generateSyntheticSynergyPairs,
  };

  NS.Synergy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
