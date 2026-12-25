/* PhenoPilot HCI — Single-Cell Responder Gating, 4-Phase Cell Cycle,
 * Bliss/HSA Drug Synergy, and Cell Painting Mechanism-of-Action Matching
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /** Compute single-cell responder gate from negative-control single-cell distribution (95th percentile). */
  function gateResponders(st, readoutId) {
    const S = PP.stats;
    const negCells = [];
    const negWells = new Set(st.summary.rows.filter((g) => g.info.role === 'neg' && g.used.length).map((g) => g.well));
    for (const f of st.fields) {
      if (negWells.size && !negWells.has(f.well)) continue;
      if (st.qc[f.key].fail || st.excluded[f.key] || st.excluded[f.well]) continue;
      const r = st.results.get(f.key);
      const idx = r ? r.cols.indexOf(readoutId) : -1;
      if (idx < 0) return null;
      for (let i = 0; i < r.n; i++) if (Number.isFinite(r.data[idx][i])) negCells.push(r.data[idx][i]);
    }
    if (negCells.length < 10) return null;
    const gate = S.quantile(negCells, 0.95);
    const byWell = {};
    for (const g of st.summary.rows) {
      if (!g.used.length) continue;
      let tot = 0, pos = 0;
      for (const f of g.used) {
        const r = st.results.get(f.key);
        const idx = r.cols.indexOf(readoutId);
        if (idx < 0) continue;
        for (let i = 0; i < r.n; i++) {
          const v = r.data[idx][i];
          if (!Number.isFinite(v)) continue;
          tot++;
          if (v > gate) pos++;
        }
      }
      byWell[g.key] = { pct: tot ? +((100 * pos) / tot).toFixed(1) : 0, pos, tot };
    }
    return { readoutId, gate: +gate.toFixed(3), byWell };
  }

  /** 4-phase cell cycle classification (G1, S, G2, M, Sub-G1) from DNA content + optional EdU & pH3 channels. */
  function classifyCellCycle(st) {
    const S = PP.stats;
    const segCh = st.recipe.segChannel;
    const dnaCol = `${segCh}|nucInt`;
    const eduCh = st.channels.find((c) => /edu|brdu|pcna/i.test(st.label(c)));
    const ph3Ch = st.channels.find((c) => /ph3|phospho.?h3|histone.?h3|mitot/i.test(st.label(c)));
    const eduCol = eduCh ? `${eduCh}|nucMean` : null;
    const ph3Col = ph3Ch ? `${ph3Ch}|nucMean` : null;

    // Reference G1 (2N) peak from negative controls (or all wells if no neg controls)
    const refDna = [], refEdu = [], refPh3 = [];
    const negWells = new Set(st.summary.rows.filter((g) => g.info.role === 'neg' && g.used.length).map((g) => g.well));
    for (const f of st.fields) {
      if (negWells.size && !negWells.has(f.well)) continue;
      if (st.qc[f.key].fail || st.excluded[f.key] || st.excluded[f.well]) continue;
      const r = st.results.get(f.key);
      if (!r) continue;
      const id = r.cols.indexOf(dnaCol);
      const ie = eduCol ? r.cols.indexOf(eduCol) : -1;
      const ip = ph3Col ? r.cols.indexOf(ph3Col) : -1;
      for (let i = 0; i < r.n; i++) {
        if (id >= 0) refDna.push(r.data[id][i]);
        if (ie >= 0) refEdu.push(r.data[ie][i]);
        if (ip >= 0) refPh3.push(r.data[ip][i]);
      }
    }
    if (refDna.length < 10) return null;
    // Estimate 2N peak via lower-mode quantile (~35th percentile of cycling cells)
    const peak2N = S.quantile(refDna, 0.38);
    // Marker gates via Otsu-like bimodal split across all cells if EdU / pH3 exist
    const allEdu = [], allPh3 = [];
    if (eduCol || ph3Col) {
      for (const f of st.fields) {
        const r = st.results.get(f.key);
        if (!r || st.qc[f.key].fail) continue;
        const ie = eduCol ? r.cols.indexOf(eduCol) : -1;
        const ip = ph3Col ? r.cols.indexOf(ph3Col) : -1;
        for (let i = 0; i < r.n; i++) {
          if (ie >= 0) allEdu.push(r.data[ie][i]);
          if (ip >= 0) allPh3.push(r.data[ip][i]);
        }
      }
    }
    const eduGate = allEdu.length > 10 ? Math.max(S.quantile(allEdu, 0.65), (S.quantile(allEdu, 0.15) + S.quantile(allEdu, 0.95)) * 0.42) : null;
    const ph3Gate = allPh3.length > 10 ? Math.max(S.quantile(allPh3, 0.92), (S.quantile(allPh3, 0.2) + S.quantile(allPh3, 0.99)) * 0.48) : null;

    const byWell = {};
    for (const g of st.summary.rows) {
      if (!g.used.length) continue;
      let n = 0, subG1 = 0, g1 = 0, sPh = 0, g2 = 0, mPh = 0;
      for (const f of g.used) {
        const r = st.results.get(f.key);
        const id = r.cols.indexOf(dnaCol);
        const ie = eduCol ? r.cols.indexOf(eduCol) : -1;
        const ip = ph3Col ? r.cols.indexOf(ph3Col) : -1;
        for (let i = 0; i < r.n; i++) {
          const dna = id >= 0 ? r.data[id][i] : peak2N;
          const isM = ip >= 0 && ph3Gate !== null && r.data[ip][i] > ph3Gate;
          const isS = ie >= 0 && eduGate !== null && r.data[ie][i] > eduGate;
          n++;
          if (isM) mPh++;
          else if (isS) sPh++;
          else if (dna < peak2N * 0.58) subG1++;
          else if (dna < peak2N * 1.32) g1++;
          else if (!eduCol && dna < peak2N * 1.72) sPh++;
          else g2++;
        }
      }
      const pct = (c) => (n ? +((100 * c) / n).toFixed(1) : 0);
      byWell[g.key] = { subG1: pct(subG1), g1: pct(g1), s: pct(sPh), g2: pct(g2), m: pct(mPh), n };
    }
    return { peak2N: +peak2N.toFixed(1), eduCh, ph3Ch, eduGate, ph3Gate, byWell };
  }

  /** Bliss Independence & HSA Drug Synergy for 2-drug combination plates (compound + compound2). */
  function analyzeSynergy(st, readoutId) {
    const S = PP.stats;
    const rows = st.summary.rows.filter((g) => g.used.length && g.info.compound && g.info.compound2);
    if (rows.length < 4) return null;

    // Normalize inhibition/effect E in [0, 1] relative to neg control (0) and max observed / pos control (1)
    const negVals = st.summary.rows.filter((g) => g.info.role === 'neg' && g.used.length).map((g) => g.v[readoutId]);
    const allVals = st.summary.rows.filter((g) => g.used.length).map((g) => g.v[readoutId]);
    const base = negVals.length ? S.median(negVals) : S.median(allVals);
    const higherIsEffect = readoutId !== 'count';
    const extreme = higherIsEffect ? Math.max(...allVals) : 0;
    const span = Math.max(1e-6, Math.abs(extreme - base));
    const effectOf = (v) => {
      const e = higherIsEffect ? (v - base) / span : (base - v) / Math.max(1e-6, base);
      return Math.max(0, Math.min(1, e));
    };

    // Index single-agent responses by dose
    const singleA = new Map(), singleB = new Map();
    for (const g of st.summary.rows) {
      if (!g.used.length) continue;
      const c1 = g.info.conc || 0, c2 = g.info.conc2 || 0;
      if (c1 > 0 && c2 === 0) singleA.set(c1, effectOf(g.v[readoutId]));
      if (c2 > 0 && c1 === 0) singleB.set(c2, effectOf(g.v[readoutId]));
    }

    const pairs = [];
    for (const g of rows) {
      const c1 = g.info.conc || 0, c2 = g.info.conc2 || 0;
      if (c1 <= 0 || c2 <= 0) continue;
      const eA = singleA.has(c1) ? singleA.get(c1) : 0;
      const eB = singleB.has(c2) ? singleB.get(c2) : 0;
      const eObs = effectOf(g.v[readoutId]);
      const eBliss = eA + eB - eA * eB;
      const eHSA = Math.max(eA, eB);
      pairs.push({
        well: g.well,
        drugA: g.info.compound,
        concA: c1,
        drugB: g.info.compound2,
        concB: c2,
        obs: +eObs.toFixed(3),
        blissExpected: +eBliss.toFixed(3),
        blissExcess: +(eObs - eBliss).toFixed(3),
        hsaExcess: +(eObs - eHSA).toFixed(3)
      });
    }
    if (!pairs.length) return null;
    const meanBliss = +S.mean(pairs.map((p) => p.blissExcess)).toFixed(3);
    const meanHSA = +S.mean(pairs.map((p) => p.hsaExcess)).toFixed(3);
    const maxPair = pairs.slice().sort((a, b) => b.blissExcess - a.blissExcess)[0];
    const verdict = meanBliss >= 0.08 ? 'Synergistic' : meanBliss <= -0.08 ? 'Antagonistic' : 'Additive';
    return { drugA: pairs[0].drugA, drugB: pairs[0].drugB, pairs, meanBliss, meanHSA, maxPair, verdict };
  }

  /** Cell Painting Mechanism-of-Action Matching against reference MoA profiles in plate map. */
  function matchCellPaintingMoA(st) {
    const S = PP.stats;
    const rows = st.summary.rows.filter((g) => g.used.length);
    const refs = rows.filter((g) => g.info.moa && !/^(unknown|query|test|\?)$/i.test(g.info.moa));
    const queries = rows.filter((g) => g.info.role === 'sample' && (!g.info.moa || /^(unknown|query|test|\?)$/i.test(g.info.moa)));
    if (refs.length < 2 || !queries.length) return null;

    const featIds = st.summary.readouts.map((d) => d.id).filter((id) => id !== 'focus');
    const vec = (g) => featIds.map((id) => (Number.isFinite(g.z[id]) ? Math.max(-8, Math.min(8, g.z[id])) : 0));
    const cosine = (a, b) => {
      let dot = 0, na = 0, nb = 0;
      for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
      return na > 1e-6 && nb > 1e-6 ? dot / Math.sqrt(na * nb) : 0;
    };

    // Build centroid z-profile per reference MoA
    const byMoa = new Map();
    for (const r of refs) {
      if (!byMoa.has(r.info.moa)) byMoa.set(r.info.moa, []);
      byMoa.get(r.info.moa).push(vec(r));
    }
    const centroids = [...byMoa.entries()].map(([moa, vecs]) => ({
      moa,
      n: vecs.length,
      v: featIds.map((_, j) => S.mean(vecs.map((x) => x[j])))
    }));

    const matches = queries.map((g) => {
      const gv = vec(g);
      const ranked = centroids.map((c) => ({ moa: c.moa, sim: +cosine(gv, c.v).toFixed(3) })).sort((a, b) => b.sim - a.sim);
      const top = ranked[0], second = ranked[1] || { sim: 0 };
      const margin = +(top.sim - second.sim).toFixed(3);
      return {
        well: g.well,
        compound: g.info.compound || g.well,
        conc: g.info.conc,
        matchedMoa: top.sim >= 0.45 ? top.moa : 'Unmatched / Novel',
        similarity: top.sim,
        margin,
        runnerUp: second.moa || '—'
      };
    });

    return { referenceClasses: centroids.map((c) => c.moa), matches };
  }

  PP.single = { gateResponders, classifyCellCycle, analyzeSynergy, matchCellPaintingMoA };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
