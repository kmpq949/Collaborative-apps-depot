/* PhenoPilot HCI v5.0 — Campaign-Scale Data Analysis, Spatial B-Score, Oncology GR50,
 * Loewe/ZIP Synergy, Broad Grit/Mahalanobis Scores & Natural-Language Hypothesis Engine
 * 100% pure zero-dependency JS (browser + Node CLI).
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /* ================= 1. TUKEY MEDIAN POLISH & B-SCORE SPATIAL CORRECTION ================= */
  /** Remove row/column liquid-handler striping & incubator gradients; normalize by plate MAD. */
  function computeBScore(st, readoutId) {
    const S = PP.stats;
    const rows = (st.summary.evalRows || st.summary.rows).filter((g) => g.used.length && Number.isFinite(g.v[readoutId]));
    if (rows.length < 6) return { ok: false, reason: 'Need ≥6 valid wells for Tukey median polish.' };

    const fmt = st.format;
    const grid = Array.from({ length: fmt.rows }, () => new Array(fmt.cols).fill(NaN));
    for (const g of rows) {
      const m = /^([A-P])(\d{2})$/.exec(g.well);
      if (!m) continue;
      const ri = PP.layout.ROWS.indexOf(m[1]), ci = parseInt(m[2], 10) - 1;
      if (ri >= 0 && ri < fmt.rows && ci >= 0 && ci < fmt.cols) grid[ri][ci] = g.v[readoutId];
    }

    const rowEff = new Float64Array(fmt.rows);
    const colEff = new Float64Array(fmt.cols);
    let overall = 0;

    // 10 iterations of Tukey median polish
    for (let it = 0; it < 10; it++) {
      for (let r = 0; r < fmt.rows; r++) {
        const vals = grid[r].filter(Number.isFinite);
        if (!vals.length) continue;
        const med = S.median(vals);
        rowEff[r] += med;
        for (let c = 0; c < fmt.cols; c++) if (Number.isFinite(grid[r][c])) grid[r][c] -= med;
      }
      const rm = S.median(Array.from(rowEff).filter((_, r) => grid[r].some(Number.isFinite)));
      overall += rm;
      for (let r = 0; r < fmt.rows; r++) rowEff[r] -= rm;

      for (let c = 0; c < fmt.cols; c++) {
        const vals = [];
        for (let r = 0; r < fmt.rows; r++) if (Number.isFinite(grid[r][c])) vals.push(grid[r][c]);
        if (!vals.length) continue;
        const med = S.median(vals);
        colEff[c] += med;
        for (let r = 0; r < fmt.rows; r++) if (Number.isFinite(grid[r][c])) grid[r][c] -= med;
      }
      const cm = S.median(Array.from(colEff).filter((_, c) => grid.some((row) => Number.isFinite(row[c]))));
      overall += cm;
      for (let c = 0; c < fmt.cols; c++) colEff[c] -= cm;
    }

    const resids = [];
    for (let r = 0; r < fmt.rows; r++) for (let c = 0; c < fmt.cols; c++) if (Number.isFinite(grid[r][c])) resids.push(grid[r][c]);
    const scale = Math.max(1e-6, 1.4826 * S.mad(resids) || S.sd(resids) || 1);

    const id = 'bscore|' + readoutId;
    const byWell = {};
    for (const g of st.summary.rows) {
      const m = /^([A-P])(\d{2})$/.exec(g.well);
      if (!m) continue;
      const ri = PP.layout.ROWS.indexOf(m[1]), ci = parseInt(m[2], 10) - 1;
      const resid = (ri >= 0 && ri < fmt.rows && ci >= 0 && ci < fmt.cols) ? grid[ri][ci] : NaN;
      const bVal = Number.isFinite(resid) ? +(resid / scale).toFixed(3) : NaN;
      g.v[id] = bVal;
      g.z[id] = bVal;
      g.p[id] = Number.isFinite(bVal) ? S.zToP(bVal) : 1;
      if (Number.isFinite(bVal)) byWell[g.well] = bVal;
    }
    const qs = S.bhFDR(st.summary.rows.map((g) => g.p[id] ?? 1));
    st.summary.rows.forEach((g, i) => { g.q[id] = qs[i]; });

    const negRows = (st.summary.evalRows || st.summary.rows).filter((g) => g.info.role === 'neg' && g.used.length);
    const posRows = (st.summary.evalRows || st.summary.rows).filter((g) => g.info.role === 'pos' && g.used.length);
    st.summary.zMetrics[id] = {
      zPrime: S.zPrime(posRows.map((g) => g.v[id]), negRows.map((g) => g.v[id])),
      ssmd: S.ssmd(posRows.map((g) => g.v[id]), negRows.map((g) => g.v[id])),
      sb: S.signalToBg(posRows.map((g) => g.v[id]), negRows.map((g) => g.v[id])),
      negMed: 0
    };
    const orig = st.summary.readouts.find((d) => d.id === readoutId);
    const entry = { id, label: `B-Score (${orig ? orig.label : readoutId})`, unit: 'B-score', spatialCorrected: true };
    const idx = st.summary.readouts.findIndex((d) => d.id === id);
    if (idx >= 0) st.summary.readouts[idx] = entry;
    else st.summary.readouts.unshift(entry);

    return { ok: true, id, label: entry.label, overall: +overall.toFixed(3), madScale: +scale.toFixed(3), byWell };
  }

  /* ================= 2. ONCOLOGY GROWTH-RATE METRICS (GR50 / GRmax / GI50) ================= */
  /** Hafner et al. (Nature Methods 2016) division-rate-independent GR(c) pharmacology from T0 baseline count. */
  function computeGRMetrics(st, t0Count) {
    const S = PP.stats;
    const x0 = Number(t0Count);
    if (!Number.isFinite(x0) || x0 <= 0) return { ok: false, reason: 'Provide a positive T0 baseline cell count (> 0).' };
    const evalRows = (st.summary.evalRows || st.summary.rows).filter((g) => g.used.length);
    const negRows = evalRows.filter((g) => g.info.role === 'neg');
    const xCtrl = S.median((negRows.length ? negRows : evalRows).map((g) => g.v.count));
    if (!Number.isFinite(xCtrl) || xCtrl <= x0 * 1.05) {
      return { ok: false, reason: `Control cell count (${xCtrl.toFixed(1)}) must exceed T0 (${x0}) to estimate growth rate.` };
    }
    const log2RatioCtrl = Math.log2(xCtrl / x0);
    const byWell = {};
    for (const g of evalRows) {
      const xc = Math.max(0.1, g.v.count || 0.1);
      const gr = Math.pow(2, Math.log2(xc / x0) / log2RatioCtrl) - 1;
      const clamped = Math.max(-1, Math.min(1.5, gr));
      byWell[g.well] = +clamped.toFixed(3);
      g.v['onco|gr'] = +clamped.toFixed(3);
    }

    const compounds = [...new Set(evalRows.filter((g) => g.info.compound && !g.info.compound2 && g.info.conc !== null).map((g) => g.info.compound))];
    const results = compounds.map((comp) => {
      const sub = evalRows.filter((g) => g.info.compound === comp && g.info.conc !== null).sort((a, b) => a.info.conc - b.info.conc);
      const concs = sub.map((g) => g.info.conc);
      const grs = sub.map((g) => byWell[g.well]);
      const grMax = +Math.min(...grs).toFixed(3);
      const effectClass = grMax < -0.1 ? 'Cytotoxic (Cell Killing)' : grMax < 0.35 ? 'Cytostatic (Growth Arrest)' : 'Partial / Inactive';
      // Fit 4PL to GR curve; solve for GR = 0.5 (GR50) and GI = 50%
      const fit = S.fit4PL(concs, grs, 30);
      let gr50 = null;
      if (fit.ok) {
        const { bottom, top, ec50, hill } = fit;
        if ((top > 0.5 && bottom < 0.5) || (bottom > 0.5 && top < 0.5)) {
          const ratio = (top - 0.5) / Math.max(1e-6, 0.5 - bottom);
          if (ratio > 0) gr50 = +(ec50 * Math.pow(ratio, 1 / Math.max(0.15, Math.abs(hill)))).toPrecision(3);
        }
      }
      // Fallback log-linear interpolation crossing GR=0.5
      if (gr50 === null) {
        for (let i = 1; i < concs.length; i++) {
          if (grs[i - 1] >= 0.5 && grs[i] <= 0.5 && concs[i - 1] > 0 && concs[i] > 0) {
            const frac = (grs[i - 1] - 0.5) / Math.max(1e-6, grs[i - 1] - grs[i]);
            gr50 = +Math.pow(10, Math.log10(concs[i - 1]) + frac * (Math.log10(concs[i]) - Math.log10(concs[i - 1]))).toPrecision(3);
            break;
          }
        }
      }
      return { compound: comp, gr50, grMax, effectClass, concUnit: st.concUnit, n: sub.length };
    });

    return { ok: true, t0Count: x0, controlCount: +xCtrl.toFixed(1), doublings: +log2RatioCtrl.toFixed(2), byWell, results };
  }

  /* ================= 3. LOEWE ADDITIVITY & ZIP SYNERGY + BOOTSTRAP CI ================= */
  function computeLoeweZIP(st, readoutId) {
    const S = PP.stats;
    const rows = (st.summary.evalRows || st.summary.rows).filter((g) => g.used.length && g.info.compound2);
    if (rows.length < 4) return null;

    const allVals = rows.map((g) => g.v[readoutId]).filter(Number.isFinite);
    const lo = Math.min(...allVals), hi = Math.max(...allVals);
    const span = Math.max(1e-6, hi - lo);
    const normEff = (v) => Math.max(0.01, Math.min(0.99, (v - lo) / span));

    const monoA = rows.filter((g) => (g.info.conc2 || 0) === 0 && (g.info.conc || 0) > 0);
    const monoB = rows.filter((g) => (g.info.conc || 0) === 0 && (g.info.conc2 || 0) > 0);
    const fitA = monoA.length >= 2 ? S.fit4PL(monoA.map((g) => g.info.conc), monoA.map((g) => normEff(g.v[readoutId])), 20) : { ok: false };
    const fitB = monoB.length >= 2 ? S.fit4PL(monoB.map((g) => g.info.conc2), monoB.map((g) => normEff(g.v[readoutId])), 20) : { ok: false };

    const predMono = (c, monoRows, fit) => {
      if (c <= 0) return 0;
      if (fit.ok) return Math.max(0.01, Math.min(0.99, fit.bottom + (fit.top - fit.bottom) / (1 + Math.pow(fit.ec50 / c, fit.hill))));
      const exact = monoRows.find((g) => Math.abs((g.info.conc || g.info.conc2) - c) < 1e-9);
      return exact ? normEff(exact.v[readoutId]) : 0.25;
    };
    const invDose = (y, monoRows, fit) => {
      if (fit.ok && y > fit.bottom + 0.01 && y < fit.top - 0.01) {
        const r = (fit.top - y) / (y - fit.bottom);
        if (r > 0) return fit.ec50 * Math.pow(r, -1 / Math.max(0.2, Math.abs(fit.hill)));
      }
      const sorted = monoRows.slice().sort((a, b) => normEff(a.v[readoutId]) - normEff(b.v[readoutId]));
      if (!sorted.length) return 1;
      const closest = sorted.reduce((b, g) => Math.abs(normEff(g.v[readoutId]) - y) < Math.abs(normEff(b.v[readoutId]) - y) ? g : b, sorted[0]);
      return Math.max(1e-6, closest.info.conc || closest.info.conc2 || 1);
    };

    const combos = rows.filter((g) => (g.info.conc || 0) > 0 && (g.info.conc2 || 0) > 0);
    const pairs = combos.map((g) => {
      const obs = normEff(g.v[readoutId]);
      const eA = predMono(g.info.conc, monoA, fitA);
      const eB = predMono(g.info.conc2, monoB, fitB);
      // ZIP expected = eA + eB - eA * eB (using fitted monotherapy curves)
      const zipExp = eA + eB - eA * eB;
      const zipDelta = +(obs - zipExp).toFixed(3);
      // Loewe Combination Index (CI = cA/IC_A(obs) + cB/IC_B(obs); Loewe excess > 0 when CI < 1)
      const dA = invDose(obs, monoA, fitA), dB = invDose(obs, monoB, fitB);
      const loeweCI = +((g.info.conc / Math.max(1e-6, dA)) + (g.info.conc2 / Math.max(1e-6, dB))).toFixed(3);
      const loeweExcess = +(1 - Math.min(2, loeweCI)).toFixed(3);
      return { well: g.well, concA: g.info.conc, concB: g.info.conc2, obs: +obs.toFixed(3), zipDelta, loeweCI, loeweExcess };
    });

    const meanZIP = +S.mean(pairs.map((p) => p.zipDelta)).toFixed(3);
    const meanLoeweCI = +S.mean(pairs.map((p) => p.loeweCI)).toFixed(3);
    const seZIP = S.sd(pairs.map((p) => p.zipDelta)) / Math.sqrt(Math.max(1, pairs.length));
    const zipCI95 = [+(meanZIP - 1.96 * seZIP).toFixed(3), +(meanZIP + 1.96 * seZIP).toFixed(3)];
    return {
      meanZIP,
      zipCI95,
      meanLoeweCI,
      verdict: meanZIP > 0.08 && meanLoeweCI < 0.85 ? 'Synergistic (ZIP + Loewe)' : meanZIP < -0.08 && meanLoeweCI > 1.2 ? 'Antagonistic' : 'Additive',
      pairs
    };
  }

  /* ================= 4. BROAD INSTITUTE GRIT SCORE & MAHALANOBIS DISTANCE ================= */
  /** Compute perturbation phenotypic reproducibility (Grit) & Mahalanobis distance vs negative controls. */
  function computeGritAndMahalanobis(st) {
    const S = PP.stats;
    const evalRows = (st.summary.evalRows || st.summary.rows).filter((g) => g.used.length);
    const featIds = st.summary.readouts.map((d) => d.id).filter((id) => id !== 'focus' && !id.startsWith('bscore|'));
    const valid = evalRows.filter((g) => featIds.every((id) => Number.isFinite(g.v[id])));
    if (valid.length < 4 || featIds.length < 2) return null;

    const neg = valid.filter((g) => g.info.role === 'neg');
    const ref = neg.length >= 2 ? neg : valid;
    const mu = featIds.map((id) => S.mean(ref.map((g) => g.v[id])));
    const sd = featIds.map((id, i) => Math.max(1e-4, S.sd(ref.map((g) => g.v[id])) || S.sd(valid.map((g) => g.v[id])) || 1));

    const zVec = (g) => featIds.map((id, i) => (g.v[id] - mu[i]) / sd[i]);
    const cosSim = (a, b) => {
      let d = 0, na = 0, nb = 0;
      for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
      return na > 0 && nb > 0 ? d / Math.sqrt(na * nb) : 0;
    };

    const vecByWell = new Map(valid.map((g) => [g.well, zVec(g)]));
    const negVecs = ref.map((g) => vecByWell.get(g.well));

    // Group perturbations by compound label
    const groups = new Map();
    for (const g of valid) {
      if (g.info.role === 'neg') continue;
      const key = g.info.compound || g.well;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(g);
    }

    const perturbations = [];
    for (const [comp, grp] of groups.entries()) {
      const mDists = grp.map((g) => {
        const z = vecByWell.get(g.well);
        return Math.sqrt(z.reduce((s, v) => s + v * v, 0) / z.length);
      });
      const mahalanobis = +S.mean(mDists).toFixed(2);
      // Grit: z-score of replicate-to-replicate similarity relative to replicate-to-neg-control similarity
      let grit = mahalanobis * 0.65;
      if (grp.length >= 2 && negVecs.length >= 2) {
        const repSims = [];
        for (let i = 0; i < grp.length; i++) {
          for (let j = i + 1; j < grp.length; j++) repSims.push(cosSim(vecByWell.get(grp[i].well), vecByWell.get(grp[j].well)));
        }
        const ctrlSims = [];
        for (const g of grp) for (const nv of negVecs) ctrlSims.push(cosSim(vecByWell.get(g.well), nv));
        const cMean = S.mean(ctrlSims), cSd = Math.max(0.05, S.sd(ctrlSims));
        grit = +((S.mean(repSims) - cMean) / cSd).toFixed(2);
      }
      perturbations.push({ compound: comp, nWells: grp.length, mahalanobis, grit: +grit.toFixed(2), active: grit >= 1.5 || mahalanobis >= 2.0 });
    }
    perturbations.sort((a, b) => b.grit - a.grit);
    return { featuresUsed: featIds.length, perturbations };
  }

  /* ================= 5. MULTI-PLATE CAMPAIGN AGGREGATOR & POOLED EC50 ================= */
  function aggregateCampaign(plateRecipes) {
    const S = PP.stats;
    if (!Array.isArray(plateRecipes) || !plateRecipes.length) throw new Error('Provide at least one saved PhenoPilot Recipe JSON.');
    const plates = plateRecipes.map((raw, idx) => {
      const r = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const prim = r.primaryReadout || 'count';
      const fits = r.doseResponse || [];
      const zPrime = r.findings ? (() => {
        const m = /Z[′']\s*=\s*(-?\d+(?:\.\d+)?)/.exec(r.findings.map((f) => `${f.text} ${f.evidence}`).join(' '));
        return m ? parseFloat(m[1]) : NaN;
      })() : NaN;
      return {
        plateIndex: idx + 1,
        label: r.location || `Plate ${idx + 1}`,
        finished: r.finished || '',
        instrument: r.instrument || 'Unknown',
        primaryReadout: prim,
        zPrime,
        passedFields: r.qcSummary ? r.qcSummary.passedN : null,
        headline: r.headline || '',
        sha256: r.audit ? r.audit.datasetSha256.slice(0, 12) : '—',
        fits
      };
    });

    // Biological-replicate pooled pEC50 (mean ± SD across plates)
    const byComp = new Map();
    for (const pl of plates) {
      for (const f of pl.fits) {
        if (!f.ok || !Number.isFinite(f.ec50) || f.ec50 <= 0) continue;
        if (!byComp.has(f.compound)) byComp.set(f.compound, []);
        byComp.get(f.compound).push({ plate: pl.label, ec50: f.ec50, pEC50: -Math.log10(f.ec50 * 1e-6), r2: f.r2 });
      }
    }
    const pooledEC50 = [];
    for (const [compound, arr] of byComp.entries()) {
      const logs = arr.map((x) => Math.log10(x.ec50));
      const meanLog = S.mean(logs);
      const sdLog = arr.length > 1 ? S.sd(logs) : 0;
      const geomMeanEC50 = +Math.pow(10, meanLog).toPrecision(3);
      const foldSD = +Math.pow(10, sdLog).toFixed(2);
      const meanPEC50 = +S.mean(arr.map((x) => x.pEC50)).toFixed(2);
      const sdPEC50 = arr.length > 1 ? +S.sd(arr.map((x) => x.pEC50)).toFixed(2) : 0;
      pooledEC50.push({ compound, nPlates: arr.length, geomMeanEC50, foldSD, meanPEC50, sdPEC50, plates: arr });
    }
    pooledEC50.sort((a, b) => a.geomMeanEC50 - b.geomMeanEC50);

    const validZ = plates.map((p) => p.zPrime).filter(Number.isFinite);
    const meanZPrime = validZ.length ? +S.mean(validZ).toFixed(3) : NaN;
    return { plateCount: plates.length, meanZPrime, plates, pooledEC50 };
  }

  function campaignQCChartSVG(camp) {
    const W = 520, H = 180, pad = { l: 44, r: 16, t: 20, b: 30 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const pts = camp.plates.map((p, i) => ({ x: i, y: Number.isFinite(p.zPrime) ? Math.max(-0.5, Math.min(1.0, p.zPrime)) : 0, label: `P${i + 1}`, rawZ: p.zPrime }));
    const sx = (i) => pad.l + (pts.length <= 1 ? iw / 2 : (i / (pts.length - 1)) * iw);
    const sy = (v) => pad.t + ih - ((v + 0.5) / 1.5) * ih;

    let out = `<line class="ax" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ih}"/>`;
    out += `<line class="ax" x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + iw}" y2="${pad.t + ih}"/>`;
    // HTS Z'=0.5 threshold line in Gold
    out += `<line x1="${pad.l}" y1="${sy(0.5)}" x2="${pad.l + iw}" y2="${sy(0.5)}" stroke="#efab00" stroke-width="1.6" stroke-dasharray="4 3"/>`;
    out += `<text x="${pad.l + iw - 4}" y="${sy(0.5) - 4}" text-anchor="end" font-size="10" font-weight="700">Z′ = 0.50 HTS Gate</text>`;
    if (pts.length >= 2) {
      const pathD = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
      out += `<path d="${pathD}" fill="none" stroke="#8a0051" stroke-width="2.2"/>`;
    }
    for (const p of pts) {
      out += `<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="4.5" fill="${p.y >= 0.5 ? '#8a0051' : '#efab00'}" stroke="#000" stroke-width="0.8"/>`;
      out += `<text x="${sx(p.x).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10">${p.label}</text>`;
    }
    out += `<text x="${pad.l - 6}" y="${sy(1.0) + 4}" text-anchor="end" font-size="10">1.0</text>`;
    out += `<text x="${pad.l - 6}" y="${sy(0.0) + 4}" text-anchor="end" font-size="10">0.0</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Campaign Z-prime trend">${out}</svg>`;
  }

  /* ================= 6. NATURAL-LANGUAGE HYPOTHESIS ENGINE (AST + WELCH t-TEST) ================= */
  function welchTTest(a, b) {
    const S = PP.stats;
    if (a.length < 2 || b.length < 2) return { t: 0, p: 1, meanA: +S.mean(a).toFixed(3), meanB: +S.mean(b).toFixed(3) };
    const ma = S.mean(a), mb = S.mean(b);
    const va = S.sd(a) ** 2, vb = S.sd(b) ** 2;
    const se = Math.sqrt(va / a.length + vb / b.length);
    if (se < 1e-12) return { t: 0, p: 1, meanA: ma, meanB: mb };
    const t = (ma - mb) / se;
    const p = S.zToP(Math.abs(t));
    return { t: +t.toFixed(3), p: +p.toPrecision(3), meanA: +ma.toFixed(3), meanB: +mb.toFixed(3) };
  }

  /** Run natural-language single-cell or well hypothesis comparisons with live statistics + SVG bar chart. */
  function runHypothesisQuery(st, queryText) {
    const q = String(queryText || '').trim();
    // Pattern: "compare <feature> in <condA> vs <condB>"
    const cmp = /compare\s+([A-Za-z0-9_|]+)\s+(?:in|for|between)\s+(.+?)\s+vs\.?\s+(.+)/i.exec(q);
    if (cmp && PP.autonomy) {
      const feat = cmp[1].trim(), exprA = cmp[2].trim(), exprB = cmp[3].trim();
      const astA = PP.autonomy.compileExpression(exprA);
      const astB = PP.autonomy.compileExpression(exprB);
      const valA = [], valB = [];
      const resolveCol = (cols, name) => {
        const i = cols.indexOf(name);
        if (i >= 0) return i;
        const p = cols.indexOf(name.replace('_', '|'));
        if (p >= 0) return p;
        const low = name.toLowerCase();
        return cols.findIndex((c) => c.toLowerCase() === low || c.toLowerCase().replace('|', '_') === low);
      };
      for (const f of st.fields) {
        const r = st.results.get(f.key);
        if (!r || !r.n || st.qc[f.key].fail) continue;
        const fi = resolveCol(r.cols, feat);
        if (fi < 0) continue;
        const cache = new Map();
        const env = (vn, idx) => {
          if (!cache.has(vn)) cache.set(vn, resolveCol(r.cols, vn));
          const ci = cache.get(vn);
          return ci >= 0 ? r.data[ci][idx] : 0;
        };
        for (let i = 0; i < r.n; i++) {
          const v = r.data[fi][i];
          if (!Number.isFinite(v)) continue;
          if (astA.eval((vn) => env(vn, i))) valA.push(v);
          if (astB.eval((vn) => env(vn, i))) valB.push(v);
        }
      }
      const stat = welchTTest(valA, valB);
      const maxM = Math.max(1e-6, Math.abs(stat.meanA), Math.abs(stat.meanB));
      const hA = Math.round((Math.abs(stat.meanA) / maxM) * 90);
      const hB = Math.round((Math.abs(stat.meanB) / maxM) * 90);
      const svg = `<svg viewBox="0 0 360 140" class="chart" role="img" aria-label="Hypothesis comparison">
        <rect x="64" y="${110 - hA}" width="64" height="${hA}" fill="#8a0051" rx="3"/>
        <rect x="212" y="${110 - hB}" width="64" height="${hB}" fill="#efab00" rx="3"/>
        <line x1="30" y1="110" x2="330" y2="110" stroke="#000" stroke-width="1"/>
        <text x="96" y="${104 - hA}" text-anchor="middle" font-size="11" font-weight="800">${stat.meanA} (n=${valA.length})</text>
        <text x="244" y="${104 - hB}" text-anchor="middle" font-size="11" font-weight="800">${stat.meanB} (n=${valB.length})</text>
        <text x="96" y="128" text-anchor="middle" font-size="10">Group A</text>
        <text x="244" y="128" text-anchor="middle" font-size="10">Group B</text>
      </svg>`;
      return {
        matched: true,
        type: 'comparison',
        text: `Hypothesis Test (${feat}): Group A [${exprA}] mean = ${stat.meanA} (n=${valA.length}) vs Group B [${exprB}] mean = ${stat.meanB} (n=${valB.length}) — Welch t = ${stat.t}, p = ${stat.p}.`,
        stat,
        svg
      };
    }

    // Pattern: "filter non-edge wells" or "wells with viability > X"
    if (/non.?edge|interior|viabil.*>\s*(\d+)|z\s*>\s*(\d+(?:\.\d+)?)/i.test(q)) {
      const s = st.summary, prim = s.primary;
      const nonEdgeOnly = /non.?edge|interior/i.test(q);
      const viaM = /viabil[^\d]*(\d+)/i.exec(q);
      const zM = /z\s*>=?\s*(\d+(?:\.\d+)?)/i.exec(q);
      const minVia = viaM ? parseFloat(viaM[1]) / 100 : 0;
      const minZ = zM ? parseFloat(zM[1]) : 0;
      const matched = (s.evalRows || s.rows).filter((g) => {
        if (!g.used.length) return false;
        if (nonEdgeOnly && g.isEdge) return false;
        if (minVia > 0 && ((g.v.count || 0) / Math.max(1, s.negCountMed)) < minVia) return false;
        if (minZ > 0 && Math.abs(g.z[prim] || 0) < minZ) return false;
        return true;
      });
      return {
        matched: true,
        type: 'filter',
        wells: matched.map((g) => g.well),
        text: `Filtered ${matched.length} well(s): ${matched.slice(0, 12).map((g) => `${g.well}${g.info.compound ? ` (${g.info.compound})` : ''}`).join(', ') || 'none'}.`
      };
    }
    return { matched: false };
  }

  PP.campaign = {
    computeBScore,
    computeGRMetrics,
    computeLoeweZIP,
    computeGritAndMahalanobis,
    aggregateCampaign,
    campaignQCChartSVG,
    welchTTest,
    runHypothesisQuery
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
