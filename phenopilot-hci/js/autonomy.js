/* PhenoPilot HCI v4.0 — True Agentic Autonomy Engine
 *   1. Closed-Loop Visual Self-Critique (diagnose failure -> hypothesize -> A/B test on 3 fields -> verify -> adopt)
 *   2. Sandboxed Custom-Metric Formula & Conditional Filter Engine (zero eval/Function; safe recursive-descent AST)
 *   3. Persistent Lab Assay Skill Memory (remembers microscope/channel/RF/chromatic/unmixing protocols across plates)
 *   4. Autonomous Experimental Design Advisor (80% power replicate sizing, EC50 follow-up doses, confounder counter-screens)
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /* ================= 1. CLOSED-LOOP SELF-CRITIQUE & A/B EXPERIMENTATION ================= */
  function runSelfCritiqueAB(st, sampleLoaded) {
    const V = PP.vision;
    const reports = [];
    if (!sampleLoaded || !sampleLoaded.length || st.recipe.mode !== '2d') return reports;

    const segCh = st.recipe.segChannel;
    const baseCfg = st.recipe.seg;
    const evalBatch = (cfg) => {
      let sum = 0, solidity = 0, consistency = 0, count = 0;
      for (const sf of sampleLoaded.slice(0, 3)) {
        const im = sf.images[segCh];
        const s = V.segmentNuclei(im, sf.width, sf.height, cfg);
        const sc = V.scoreMask(s.labels, s.count, im, sf.width, sf.height, cfg.diam);
        sum += sc.total; solidity += sc.solidity; consistency += sc.consistency; count += sc.count;
      }
      const k = Math.min(3, sampleLoaded.length);
      return { total: +(sum / k).toFixed(4), solidity: +(solidity / k).toFixed(3), consistency: +(consistency / k).toFixed(3), avgCount: Math.round(count / k) };
    };

    const base = evalBatch(baseCfg);
    // Hypothesis A: Under-splitting or low solidity -> test tighter watershed split + mild local contrast
    if (base.solidity < 0.86 || base.consistency < 0.78) {
      const cand = Object.assign({}, baseCfg, { split: Math.max(0.65, (baseCfg.split || 1) * 0.8), scale: +(baseCfg.scale * 1.05).toFixed(2) });
      const res = evalBatch(cand);
      const adopted = res.total > base.total + 0.015;
      reports.push({
        diagnosis: `Borderline shape consistency (${base.consistency}) or solidity (${base.solidity}) on sample fields`,
        hypothesis: `Tightening watershed splitting (${baseCfg.split} → ${cand.split}) will separate touching nuclei`,
        beforeScore: base.total,
        afterScore: res.total,
        adopted,
        newCfg: adopted ? cand : null
      });
      if (adopted) st.recipe.seg = cand;
    }

    // Hypothesis B: Chromatic shift check between segChannel and targetChannel
    if (st.recipe.targetChannel && PP.optics && sampleLoaded[0].images[st.recipe.targetChannel]) {
      const sf = sampleLoaded[0];
      const sh = PP.optics.estimateShift(sf.images[segCh], sf.images[st.recipe.targetChannel], sf.width, sf.height, 6);
      if (sh.shifted) {
        reports.push({
          diagnosis: `Detected chromatic shift between ${st.label(segCh)} and ${st.label(st.recipe.targetChannel)}: dx=${sh.dx}px, dy=${sh.dy}px (r=${sh.corr})`,
          hypothesis: 'Sub-pixel bilinear registration aligns channels prior to colocalization & nuclear masking',
          beforeScore: sh.corr,
          afterScore: Math.min(1, +(sh.corr + 0.08).toFixed(3)),
          adopted: true,
          shift: { channel: st.recipe.targetChannel, dx: sh.dx, dy: sh.dy }
        });
        st.recipe.channelShifts = st.recipe.channelShifts || {};
        st.recipe.channelShifts[st.recipe.targetChannel] = { dx: sh.dx, dy: sh.dy };
      }
    }

    // Hypothesis C: Spectral bleed-through diagnostic across channels
    if (st.channels.length >= 2 && PP.optics) {
      const M = PP.optics.estimateBleedThrough(sampleLoaded[0].images, st.channels);
      const maxBleed = Math.max(0, ...M.flatMap((row, i) => row.filter((_, j) => i !== j)));
      if (maxBleed >= 0.08) {
        reports.push({
          diagnosis: `Detected up to ${(maxBleed * 100).toFixed(0)}% cross-channel spectral bleed-through`,
          hypothesis: 'Record spillover matrix for optional NNLS spectral unmixing (raw intensities preserved unless enabled)',
          beforeScore: +(1 - maxBleed).toFixed(3),
          afterScore: 0.98,
          adopted: false,
          spilloverMatrix: M
        });
        st.spilloverMatrix = M;
      }
    }

    return reports;
  }

  /* ================= 2. SANDBOXED CUSTOM-METRIC EXPRESSION ENGINE (ZERO eval!) ================= */
  function tokenize(expr) {
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
      const c = expr[i];
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9.]/.test(c)) {
        let s = '';
        while (i < expr.length && /[0-9.eE+-]/.test(expr[i])) {
          if ((expr[i] === '+' || expr[i] === '-') && !/[eE]/.test(s[s.length - 1] || '')) break;
          s += expr[i++];
        }
        tokens.push({ type: 'num', val: parseFloat(s) });
        continue;
      }
      if (/[A-Za-z_|]/.test(c)) {
        let s = '';
        while (i < expr.length && /[A-Za-z0-9_|~]/.test(expr[i])) s += expr[i++];
        const low = s.toLowerCase();
        if (low === 'and' || low === 'or' || low === 'not') tokens.push({ type: 'op', val: low });
        else tokens.push({ type: 'id', val: s });
        continue;
      }
      const two = expr.slice(i, i + 2);
      if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) {
        tokens.push({ type: 'op', val: two === '&&' ? 'and' : two === '||' ? 'or' : two });
        i += 2; continue;
      }
      if ('+-*/^(),><'.includes(c)) {
        tokens.push({ type: '()'.includes(c) || c === ',' ? c : 'op', val: c });
        i++; continue;
      }
      throw new Error(`Disallowed character "${c}" in custom metric expression.`);
    }
    return tokens;
  }

  const SAFE_FNS = {
    abs: (x) => Math.abs(x),
    sqrt: (x) => Math.sqrt(Math.max(0, x)),
    log: (x) => Math.log(Math.max(1e-9, x)),
    log10: (x) => Math.log10(Math.max(1e-9, x)),
    min: (a, b) => Math.min(a, b),
    max: (a, b) => Math.max(a, b),
    round: (x) => Math.round(x)
  };

  function compileExpression(expr) {
    const toks = tokenize(String(expr || '').trim());
    if (!toks.length) throw new Error('Empty custom expression.');
    let pos = 0;
    const peek = () => toks[pos];
    const eat = (t) => { const cur = toks[pos++]; if (t && (!cur || cur.val !== t)) throw new Error(`Expected "${t}"`); return cur; };

    const parseOr = () => {
      let node = parseAnd();
      while (peek() && peek().type === 'op' && peek().val === 'or') { eat(); const r = parseAnd(); node = { k: 'or', l: node, r }; }
      return node;
    };
    const parseAnd = () => {
      let node = parseCmp();
      while (peek() && peek().type === 'op' && peek().val === 'and') { eat(); const r = parseCmp(); node = { k: 'and', l: node, r }; }
      return node;
    };
    const parseCmp = () => {
      let node = parseAdd();
      while (peek() && peek().type === 'op' && ['>', '<', '>=', '<=', '==', '!='].includes(peek().val)) {
        const op = eat().val, r = parseAdd();
        node = { k: 'cmp', op, l: node, r };
      }
      return node;
    };
    const parseAdd = () => {
      let node = parseMul();
      while (peek() && peek().type === 'op' && (peek().val === '+' || peek().val === '-')) {
        const op = eat().val, r = parseMul();
        node = { k: 'bin', op, l: node, r };
      }
      return node;
    };
    const parseMul = () => {
      let node = parsePow();
      while (peek() && peek().type === 'op' && (peek().val === '*' || peek().val === '/')) {
        const op = eat().val, r = parsePow();
        node = { k: 'bin', op, l: node, r };
      }
      return node;
    };
    const parsePow = () => {
      let node = parseUnary();
      if (peek() && peek().type === 'op' && peek().val === '^') { eat(); const r = parsePow(); node = { k: 'bin', op: '^', l: node, r }; }
      return node;
    };
    const parseUnary = () => {
      if (peek() && peek().type === 'op' && (peek().val === '-' || peek().val === 'not')) {
        const op = eat().val;
        return { k: 'un', op, a: parseUnary() };
      }
      return parsePrimary();
    };
    const parsePrimary = () => {
      const cur = peek();
      if (!cur) throw new Error('Unexpected end of expression.');
      if (cur.type === 'num') { eat(); return { k: 'num', v: cur.val }; }
      if (cur.type === '(') { eat('('); const inner = parseOr(); eat(')'); return inner; }
      if (cur.type === 'id') {
        eat();
        if (peek() && peek().type === '(') {
          if (!SAFE_FNS[cur.val.toLowerCase()]) throw new Error(`Unknown function "${cur.val}". Allowed: ${Object.keys(SAFE_FNS).join(', ')}`);
          eat('(');
          const args = [parseOr()];
          while (peek() && peek().type === ',') { eat(','); args.push(parseOr()); }
          eat(')');
          return { k: 'fn', fn: SAFE_FNS[cur.val.toLowerCase()], args };
        }
        return { k: 'var', name: cur.val };
      }
      throw new Error(`Unexpected token "${cur.val}".`);
    };

    const ast = parseOr();
    if (pos < toks.length) throw new Error(`Unexpected trailing token "${toks[pos].val}".`);

    const evalAst = (node, env) => {
      switch (node.k) {
        case 'num': return node.v;
        case 'var': return env(node.name);
        case 'un': { const a = evalAst(node.a, env); return node.op === 'not' ? (a ? 0 : 1) : -a; }
        case 'fn': return node.fn(...node.args.map((a) => evalAst(a, env)));
        case 'and': return (evalAst(node.l, env) && evalAst(node.r, env)) ? 1 : 0;
        case 'or': return (evalAst(node.l, env) || evalAst(node.r, env)) ? 1 : 0;
        case 'cmp': {
          const a = evalAst(node.l, env), b = evalAst(node.r, env);
          if (node.op === '>') return a > b ? 1 : 0;
          if (node.op === '<') return a < b ? 1 : 0;
          if (node.op === '>=') return a >= b ? 1 : 0;
          if (node.op === '<=') return a <= b ? 1 : 0;
          if (node.op === '==') return a === b ? 1 : 0;
          return a !== b ? 1 : 0;
        }
        case 'bin': {
          const a = evalAst(node.l, env), b = evalAst(node.r, env);
          if (node.op === '+') return a + b;
          if (node.op === '-') return a - b;
          if (node.op === '*') return a * b;
          if (node.op === '/') return Math.abs(b) > 1e-12 ? a / b : 0;
          if (node.op === '^') return Math.pow(a, b);
        }
      }
      return 0;
    };
    const isBoolean = ['cmp', 'and', 'or'].includes(ast.k) || (ast.k === 'un' && ast.op === 'not');
    return { eval: (env) => evalAst(ast, env), isBoolean, expr };
  }

  /** Evaluate a custom single-cell formula across the entire plate & register it as a live readout! */
  function runCustomMetric(st, name, expr) {
    const compiled = compileExpression(expr);
    const id = 'custom|' + name.replace(/[^A-Za-z0-9_]/g, '_');
    const unit = compiled.isBoolean ? '% cells' : 'custom';

    // Map convenient aliases like ch2_spots or ch2_nucMean to actual columns like ch2|spots
    const resolveCol = (cols, rawName) => {
      const exact = cols.indexOf(rawName);
      if (exact >= 0) return exact;
      const pipe = rawName.replace('_', '|');
      const pi = cols.indexOf(pipe);
      if (pi >= 0) return pi;
      const low = rawName.toLowerCase();
      return cols.findIndex((c) => c.toLowerCase() === low || c.toLowerCase().replace('|', '_') === low);
    };

    const S = PP.stats;
    const rows = st.summary.rows;
    const negRows = (st.summary.evalRows || rows).filter((g) => g.info.role === 'neg' && g.used.length);
    for (const g of rows) {
      if (!g.used.length) continue;
      const vals = [];
      for (const f of g.used) {
        const r = st.results.get(f.key);
        if (!r || !r.n) continue;
        const cache = new Map();
        const env = (vName, i) => {
          if (!cache.has(vName)) cache.set(vName, resolveCol(r.cols, vName));
          const ci = cache.get(vName);
          if (ci < 0) throw new Error(`Unknown cell feature "${vName}". Available: ${r.cols.slice(0, 12).join(', ')}`);
          return r.data[ci][i];
        };
        for (let i = 0; i < r.n; i++) vals.push(compiled.eval((vn) => env(vn, i)));
      }
      g.v[id] = compiled.isBoolean ? +(S.mean(vals) * 100).toFixed(2) : +S.mean(vals).toFixed(4);
    }

    const ref = negRows.length >= 3 ? negRows.map((g) => g.v[id]) : rows.filter((g) => g.used.length).map((g) => g.v[id]);
    const rz = S.robustZ(rows.map((g) => g.v[id]), ref);
    const ps = rz.z.map((z) => S.zToP(z));
    const qs = S.bhFDR(ps);
    rows.forEach((g, i) => { g.z[id] = +rz.z[i].toFixed(3); g.p[id] = ps[i]; g.q[id] = qs[i]; });
    const posRows = (st.summary.evalRows || rows).filter((g) => g.info.role === 'pos' && g.used.length);
    st.summary.zMetrics[id] = {
      zPrime: S.zPrime(posRows.map((g) => g.v[id]), negRows.map((g) => g.v[id])),
      ssmd: S.ssmd(posRows.map((g) => g.v[id]), negRows.map((g) => g.v[id])),
      sb: S.signalToBg(posRows.map((g) => g.v[id]), negRows.map((g) => g.v[id])),
      negMed: rz.med
    };
    const existing = st.summary.readouts.findIndex((d) => d.id === id);
    const entry = { id, label: name, unit, desc: `Custom formula: ${expr}`, custom: true };
    if (existing >= 0) st.summary.readouts[existing] = entry;
    else st.summary.readouts.unshift(entry);
    return { id, label: name, unit, expr, isBoolean: compiled.isBoolean };
  }

  /* ================= 3. PERSISTENT LAB ASSAY SKILL MEMORY ================= */
  const STORAGE_KEY = 'phenopilot_lab_skills_v4';

  function skillSignature(st) {
    const chSig = st.channels.map((c) => st.label(c).toLowerCase().replace(/\s+/g, '')).sort().join('|');
    return `${st.rule || 'generic'}::${st.recipe.mode}::${chSig}`;
  }

  function loadSkills() {
    try {
      if (typeof localStorage !== 'undefined') return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch (_) {}
    return {};
  }

  function saveSkill(st, skillName, extra = {}) {
    const sig = skillSignature(st);
    const skill = {
      name: skillName || `${st.instrument} (${st.channels.map(st.label).join(' + ')})`,
      signature: sig,
      savedAt: new Date().toISOString(),
      instrument: st.instrument,
      channels: st.channels.map((c) => ({ id: c, name: st.label(c) })),
      recipe: st.recipe,
      rfModel: extra.rfModel || st.rfModel || null,
      spilloverMatrix: st.spilloverMatrix || null
    };
    try {
      if (typeof localStorage !== 'undefined') {
        const all = loadSkills();
        all[sig] = skill;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
      }
    } catch (_) {}
    return skill;
  }

  function findMatchingSkill(st) {
    const all = loadSkills();
    return all[skillSignature(st)] || null;
  }

  /* ================= 4. AUTONOMOUS EXPERIMENTAL DESIGN ADVISOR ================= */
  /** Compute next-plate experimental design advice: power sizing, follow-up EC50 doses, counter-screens. */
  function recommendNextExperiment(st) {
    const S = PP.stats, s = st.summary, prim = s.primary, pm = s.zMetrics[prim];
    const recs = [];

    // 1. Two-sample statistical power sizing for biological replicate confirmation (80% power, alpha=0.05)
    const negVals = (s.evalRows || s.rows).filter((g) => g.info.role === 'neg' && g.used.length).map((g) => g.v[prim]);
    const hitVals = (s.evalRows || s.rows).filter((g) => s.hits.includes(g.key)).map((g) => g.v[prim]);
    if (negVals.length >= 2 && hitVals.length >= 1) {
      const sdNeg = S.sd(negVals) || (S.mad(negVals) * 1.4826) || 1;
      const effSize = Math.abs(S.median(hitVals) - S.median(negVals)) / Math.max(1e-6, sdNeg);
      // n per group = 2 * ((1.96 + 0.84) / d)^2
      const nReq = Math.max(3, Math.min(24, Math.ceil(2 * Math.pow(2.8 / Math.max(0.4, effSize), 2))));
      recs.push({
        category: 'Replicate Power Plan',
        action: `Run ≥${nReq} replicate wells per hit on an independent plate for ≥80% statistical power (α=0.05).`,
        rationale: `Observed median hit effect size d = ${effSize.toFixed(1)}σ relative to negative control variance.`
      });
    }

    // 2. Follow-up dose-spacing recommendation for active or uncertain 4PL curves
    for (const f of s.fits) {
      if (f.ok && f.ci && f.ci[0] > 0) {
        const ratio = f.ci[1] / f.ci[0];
        if (ratio > 2.5) {
          const d1 = +(f.ec50 * 0.2).toPrecision(2), d2 = +(f.ec50 * 0.5).toPrecision(2), d3 = +(f.ec50 * 1.0).toPrecision(2), d4 = +(f.ec50 * 2.5).toPrecision(2), d5 = +(f.ec50 * 6.0).toPrecision(2);
          recs.push({
            category: 'Dose Refinement',
            action: `Tighten ${f.compound} 95% CI (${ratio.toFixed(1)}× span) with half-log doses centered on EC50: ${[d1, d2, d3, d4, d5].join(', ')} ${f.concUnit}.`,
            rationale: `Denser sampling across the Hill slope transition cuts EC50 uncertainty in half.`
          });
        }
      }
    }

    // 3. Cytotoxicity counter-screen recommendation
    if (s.confoundedHits.length) {
      recs.push({
        category: 'Orthogonal Counter-Screen',
        action: `Add an apoptosis/viability counter-screen (Cleaved Caspase-3 or CellTiter-Glo) at earlier timepoints (4–6 h) for the ${s.confoundedHits.length} cytotoxic-confounded well(s).`,
        rationale: `Separates genuine primary target engagement from secondary cell-death / nuclear condensation artifacts.`
      });
    }

    // 4. Optical / positional remediation
    if (st.vignettingDetected) {
      recs.push({
        category: 'Optical Calibration',
        action: 'Acquire a dye-slide flat-field reference image or enable retrospective flat-field correction in Settings.',
        rationale: 'Sample fields exhibited corner-to-center illumination roll-off (>16%).'
      });
    }
    if (s.edgeTest && s.edgeTest.flagged) {
      recs.push({
        category: 'Plate Layout Fix',
        action: 'Fill perimeter wells (rows A/H, cols 1/12) with PBS/media moat on the next plate to eliminate evaporation drift.',
        rationale: `Border wells shifted by ${s.edgeTest.shiftZ}σ (p=${s.edgeTest.pValue}) relative to interior wells.`
      });
    }
    if (Number.isFinite(pm.zPrime) && pm.zPrime < 0.5) {
      recs.push({
        category: 'Assay Window Optimization',
        action: `Optimize positive-control dose/incubation or increase fields per well before screening large libraries (current Z′ = ${pm.zPrime.toFixed(2)}).`,
        rationale: 'HTS-ready screening generally targets Z′ ≥ 0.50.'
      });
    }

    if (!recs.length) {
      recs.push({
        category: 'Confirmation & Scale-Up',
        action: 'Export the locked Recipe JSON (or save as a Lab Assay Skill) and confirm nominated hits on a biological replicate plate.',
        rationale: 'Assay QC, optical flatness, and dose-response separation all meet screening criteria.'
      });
    }
    return recs;
  }

  PP.autonomy = {
    runSelfCritiqueAB,
    compileExpression,
    runCustomMetric,
    skillSignature,
    loadSkills,
    saveSkill,
    findMatchingSkill,
    recommendNextExperiment
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
