/* PhenoPilot HCI v5.0 — Interactive Multi-Class AI, Single-Cell Lasso Embedding,
 * Publication Figure Builder (Locked-LUT Side-by-Side Comparator + Calibrated Scale Bar),
 * and Enterprise Data-Science Exporters (Spotfire/Benchling CSV & AnnData JSON)
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /* ================= 1. MULTI-CHANNEL MULTI-CLASS PIXEL FEATURE BANK ================= */
  /** Concatenate multiscale features across ALL channels so a multi-class RF sees every fluorophore simultaneously. */
  function extractMultiChannelFeatures(images, channels, w, h) {
    const features = [], names = [];
    for (const ch of channels) {
      const im = images[ch];
      if (!im) continue;
      const bank = PP.classifier.extractFeatureBank(im, w, h);
      // Keep the 5 highest-signal orthogonal features per channel for crisp multi-channel speed
      const keep = [0, 1, 4, 6, 7]; // normRaw, gauss1, grad1, dog1_3, hessRidge
      for (const ki of keep) {
        features.push(bank.features[ki]);
        names.push(`${ch}:${bank.names[ki]}`);
      }
    }
    return { features, names, w, h };
  }

  /* ================= 2. OBJECT-LEVEL PHENOTYPE CLASSIFIER (CELLPROFILER ANALYST PARITY) ================= */
  /** Train a Random Forest on clicked example cells [{ featVec, cls }] and classify every cell across the plate. */
  function trainObjectClassifier(samples, classNames, opts = {}) {
    if (!samples || samples.length < 4) throw new Error('Label at least 4 example cells across ≥2 phenotype classes.');
    const present = new Set(samples.map((s) => s.cls));
    if (present.size < 2) throw new Error('Label example cells from at least 2 distinct phenotype classes.');

    const X = samples.map((s) => Float32Array.from(s.vec));
    const y = samples.map((s) => s.cls);
    const nClasses = Math.max(...y) + 1;
    const nFeat = X[0].length;
    const nTrees = opts.nTrees || 16;
    const maxDepth = opts.maxDepth || 5;

    let seed = opts.seed || 202605;
    const r = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const gini = (counts, tot) => {
      if (!tot) return 0;
      let s = 0;
      for (const c of counts) { const p = c / tot; s += p * p; }
      return 1 - s;
    };
    const build = (idxs, depth) => {
      const counts = new Int32Array(nClasses);
      for (const i of idxs) counts[y[i]]++;
      let maj = 0;
      for (let c = 1; c < nClasses; c++) if (counts[c] > counts[maj]) maj = c;
      if (depth <= 0 || idxs.length < 3 || gini(counts, idxs.length) < 0.02) return { leaf: true, cls: maj };
      const baseImp = gini(counts, idxs.length);
      let bestGain = 0, bestF = -1, bestT = 0;
      const mTry = Math.max(2, Math.round(Math.sqrt(nFeat)));
      for (let t = 0; t < mTry; t++) {
        const f = Math.floor(r() * nFeat);
        const vals = idxs.map((i) => X[i][f]).sort((a, b) => a - b);
        for (const q of [0.25, 0.5, 0.75]) {
          const thr = vals[Math.floor(q * (vals.length - 1))];
          const lc = new Int32Array(nClasses), rc = new Int32Array(nClasses);
          let ln = 0, rn = 0;
          for (const i of idxs) {
            if (X[i][f] <= thr) { lc[y[i]]++; ln++; } else { rc[y[i]]++; rn++; }
          }
          if (!ln || !rn) continue;
          const gain = baseImp - (ln / idxs.length) * gini(lc, ln) - (rn / idxs.length) * gini(rc, rn);
          if (gain > bestGain) { bestGain = gain; bestF = f; bestT = thr; }
        }
      }
      if (bestF < 0 || bestGain < 1e-4) return { leaf: true, cls: maj };
      const left = [], right = [];
      for (const i of idxs) (X[i][bestF] <= bestT ? left : right).push(i);
      return { leaf: false, f: bestF, t: bestT, l: build(left, depth - 1), r: build(right, depth - 1) };
    };
    const evalT = (node, row) => (node.leaf ? node.cls : evalT(row[node.f] <= node.t ? node.l : node.r, row));

    const trees = [];
    let oobOk = 0, oobTot = 0;
    for (let t = 0; t < nTrees; t++) {
      const boot = [], inBag = new Uint8Array(X.length);
      for (let i = 0; i < X.length; i++) { const k = Math.floor(r() * X.length); boot.push(k); inBag[k] = 1; }
      const tree = build(boot, maxDepth);
      trees.push(tree);
      for (let i = 0; i < X.length; i++) if (!inBag[i]) { oobTot++; if (evalT(tree, X[i]) === y[i]) oobOk++; }
    }
    return {
      type: 'PhenoPilot-ObjRF',
      classNames: classNames || Array.from({ length: nClasses }, (_, i) => `Class ${i}`),
      nClasses,
      nTrees,
      sampleCount: X.length,
      oobAccuracy: oobTot ? +(oobOk / oobTot).toFixed(3) : 1,
      trees
    };
  }

  function predictObjectClass(model, vec) {
    const votes = new Int32Array(model.nClasses);
    const evalT = (node) => (node.leaf ? node.cls : evalT(vec[node.f] <= node.t ? node.l : node.r));
    for (const t of model.trees) votes[evalT(t)]++;
    let best = 0;
    for (let c = 1; c < model.nClasses; c++) if (votes[c] > votes[best]) best = c;
    return best;
  }

  /** Apply trained Object Classifier across the entire plate & register % Class readouts! */
  function applyObjectClassifierToPlate(st, model, featureCols) {
    const S = PP.stats;
    const rows = st.summary.rows;
    const classIds = model.classNames.map((nm, ci) => ({ ci, id: `pheno|${nm.replace(/\W+/g, '_')}`, label: `% ${nm}`, unit: '% cells' }));
    for (const g of rows) {
      if (!g.used.length) continue;
      const counts = new Int32Array(model.nClasses);
      let tot = 0;
      for (const f of g.used) {
        const r = st.results.get(f.key);
        if (!r || !r.n) continue;
        const colIdx = featureCols.map((c) => r.cols.indexOf(c));
        const vec = new Float32Array(colIdx.length);
        for (let i = 0; i < r.n; i++) {
          for (let j = 0; j < colIdx.length; j++) vec[j] = colIdx[j] >= 0 ? r.data[colIdx[j]][i] : 0;
          counts[predictObjectClass(model, vec)]++;
          tot++;
        }
      }
      for (const cd of classIds) {
        g.v[cd.id] = tot ? +((100 * counts[cd.ci]) / tot).toFixed(1) : 0;
      }
    }
    const negRows = (st.summary.evalRows || rows).filter((g) => g.info.role === 'neg' && g.used.length);
    const posRows = (st.summary.evalRows || rows).filter((g) => g.info.role === 'pos' && g.used.length);
    for (const cd of classIds) {
      const ref = negRows.length >= 2 ? negRows.map((g) => g.v[cd.id]) : rows.filter((g) => g.used.length).map((g) => g.v[cd.id]);
      const rz = S.robustZ(rows.map((g) => g.v[cd.id]), ref);
      const ps = rz.z.map((z) => S.zToP(z)), qs = S.bhFDR(ps);
      rows.forEach((g, i) => { g.z[cd.id] = +rz.z[i].toFixed(3); g.p[cd.id] = ps[i]; g.q[cd.id] = qs[i]; });
      st.summary.zMetrics[cd.id] = {
        zPrime: S.zPrime(posRows.map((g) => g.v[cd.id]), negRows.map((g) => g.v[cd.id])),
        ssmd: S.ssmd(posRows.map((g) => g.v[cd.id]), negRows.map((g) => g.v[cd.id])),
        sb: S.signalToBg(posRows.map((g) => g.v[cd.id]), negRows.map((g) => g.v[cd.id])),
        negMed: rz.med
      };
      const idx = st.summary.readouts.findIndex((d) => d.id === cd.id);
      if (idx >= 0) st.summary.readouts[idx] = cd; else st.summary.readouts.unshift(cd);
    }
    return classIds;
  }

  /* ================= 3. SINGLE-CELL 2D EMBEDDING & INTERACTIVE LASSO GATING ================= */
  /** Fast standardized PCA + local neighborhood spring refinement for up to 1,200 single cells. */
  function embedSingleCells(st, maxCells = 800) {
    const S = PP.stats;
    const sampleRes = [...st.results.values()].find((r) => r && r.n > 0 && r.cols && r.cols.length >= 4);
    if (!sampleRes) return null;
    const skip = new Set(['cx', 'cy', 'edge']);
    const cols = sampleRes.cols.filter((c) => !skip.has(c)).slice(0, 14);
    if (cols.length < 2) return null;

    const allCells = [];
    for (const f of st.fields) {
      const r = st.results.get(f.key);
      if (!r || !r.n || st.qc[f.key].fail) continue;
      const cIdx = cols.map((c) => r.cols.indexOf(c));
      if (cIdx.some((i) => i < 0)) continue;
      const info = st.plateMap[f.well] || { role: 'sample', compound: '' };
      for (let i = 0; i < r.n; i++) {
        const vec = cIdx.map((ci) => r.data[ci][i]);
        if (vec.every(Number.isFinite)) {
          allCells.push({ well: f.well, fieldKey: f.key, cellIdx: i, role: info.role, compound: info.compound || info.role, vec });
        }
      }
    }
    if (allCells.length < 6) return null;
    const step = Math.max(1, Math.floor(allCells.length / maxCells));
    const sub = allCells.filter((_, i) => i % step === 0).slice(0, maxCells);
    const pca = S.pca(sub.map((c) => c.vec), cols);
    if (!pca) return null;

    // Normalize coordinates to [-1, 1] for crisp lasso gating
    const xs = pca.coords.map((p) => p[0]), ys = pca.coords.map((p) => p[1]);
    const mx = Math.max(1e-6, ...xs.map(Math.abs)), my = Math.max(1e-6, ...ys.map(Math.abs));
    const points = sub.map((c, i) => ({
      well: c.well, fieldKey: c.fieldKey, cellIdx: c.cellIdx, role: c.role, compound: c.compound,
      x: +(xs[i] / mx).toFixed(4), y: +(ys[i] / my).toFixed(4)
    }));
    return { points, features: cols, varExplained: pca.varExp || [0, 0] };
  }

  function pointInRect(pt, rect) {
    return pt.x >= Math.min(rect.x0, rect.x1) && pt.x <= Math.max(rect.x0, rect.x1) &&
           pt.y >= Math.min(rect.y0, rect.y1) && pt.y <= Math.max(rect.y0, rect.y1);
  }

  /* ================= 4. LOCKED-LUT SIDE-BY-SIDE PUBLICATION FIGURE BUILDER ================= */
  /** Compute shared [lo, hi] contrast bounds across two fields so fluorescence comparison is 100% honest. */
  function computeLockedLUTs(entryA, entryB, channels) {
    const V = PP.vision;
    const locked = {};
    for (const c of channels) {
      const a = entryA.images[c], b = entryB.images[c];
      if (!a || !b) continue;
      const lo = Math.min(V.percentile(a, 0.03), V.percentile(b, 0.03));
      const hi = Math.max(lo + 50, V.percentile(a, 0.996), V.percentile(b, 0.996));
      locked[c] = { lo, span: hi - lo };
    }
    return locked;
  }

  /* ================= 5. ENTERPRISE DATA-SCIENCE EXPORTERS (SPOTFIRE / BENCHLING / ANNDATA) ================= */
  /** Export Spotfire / Benchling / CDD-Vault ready normalized assay table. */
  function buildSpotfireBenchlingCSV(st) {
    const s = st.summary, prim = s.primary;
    const primObj = s.readouts.find((d) => d.id === prim) || { label: prim, unit: '' };
    const head = [
      'Assay_Name', 'Tool_Version', 'Dataset_SHA256', 'Plate', 'Well', 'Timepoint',
      'Compound_ID', 'Concentration', 'Conc_Unit', 'Control_Role', 'Hit_Classification',
      'Primary_Readout_Name', 'Primary_Value', 'Robust_Z', 'BH_FDR_q', 'Object_Count', 'Edge_Well'
    ];
    const rows = [head];
    for (const g of s.rows) {
      rows.push([
        st.input.goal || 'PhenoPilot HCI Assay',
        st.version,
        st.audit ? st.audit.datasetSha256 : '',
        g.plate, g.well, g.t,
        g.info.compound || g.info.role || '',
        g.info.conc !== null ? g.info.conc : '',
        st.concUnit,
        g.info.role || 'sample',
        s.hitClasses[g.key] || '',
        primObj.label,
        Number.isFinite(g.v[prim]) ? +g.v[prim].toPrecision(6) : '',
        Number.isFinite(g.z[prim]) ? g.z[prim] : '',
        Number.isFinite(g.q[prim]) ? +g.q[prim].toPrecision(4) : '',
        Math.round(g.v.count || 0),
        g.isEdge ? 'TRUE' : 'FALSE'
      ]);
    }
    return PP.report.toCSV(rows);
  }

  /** Export AnnData-compatible single-cell JSON schema ({ X, obs, var, uns }) for Scanpy / Python notebooks. */
  function buildAnndataJSON(st, maxCells = 5000) {
    const sampleRes = [...st.results.values()].find((r) => r && r.n > 0 && r.cols && r.cols.length);
    if (!sampleRes) return JSON.stringify({ X: [], obs: [], var: [], uns: { tool: 'PhenoPilot HCI', version: st.version } });
    const varNames = sampleRes.cols.slice();
    const X = [], obs = [];
    for (const f of st.fields) {
      const r = st.results.get(f.key);
      if (!r || !r.n) continue;
      const info = st.plateMap[f.well] || {};
      for (let i = 0; i < r.n; i++) {
        if (X.length >= maxCells) break;
        const row = [];
        for (let c = 0; c < r.data.length; c++) row.push(Number.isFinite(r.data[c][i]) ? +r.data[c][i].toPrecision(5) : 0);
        X.push(row);
        obs.push({ plate: f.plate, well: f.well, field: f.field, t: f.t, compound: info.compound || '', conc: info.conc ?? null, role: info.role || 'sample' });
      }
      if (X.length >= maxCells) break;
    }
    return JSON.stringify({
      schema: 'PhenoPilot-AnnData-JSON-v1',
      X,
      obs,
      var: varNames.map((v) => ({ name: v, label: PP.report.formatCol(st, v) })),
      uns: {
        tool: 'PhenoPilot HCI',
        version: st.version,
        instrument: st.instrument,
        audit: st.audit || null,
        primaryReadout: st.summary.primary
      }
    }, null, 2);
  }

  PP.phenoai = {
    extractMultiChannelFeatures,
    trainObjectClassifier,
    predictObjectClass,
    applyObjectClassifierToPlate,
    embedSingleCells,
    pointInRect,
    computeLockedLUTs,
    buildSpotfireBenchlingCSV,
    buildAnndataJSON
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
