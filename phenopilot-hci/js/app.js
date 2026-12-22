/* PhenoPilot HCI — Interactive Workbench Controller */
(function () {
  'use strict';
  const PP = window.PP;
  const $ = (id) => document.getElementById(id);
  const esc = PP.report.esc;
  const fmt = PP.agents.fmt;

  const LUTS = [
    { name: 'Cyan/Blue', rgb: [75, 175, 255], hex: '#4bafff' },
    { name: 'Emerald', rgb: [60, 235, 120], hex: '#3ceb78' },
    { name: 'Amber/Red', rgb: [255, 145, 70], hex: '#ff9146' },
    { name: 'Magenta', rgb: [240, 110, 240], hex: '#f06ef0' }
  ];

  const app = {
    st: null,
    inputFiles: null,
    plateMapOverride: null,
    recipeOverride: null,
    orch: null,
    fieldIdx: 0,
    fieldCache: new Map(), // key -> { images, width, height, labels, cellLabels, spotCoords, res }
    chVis: {},
    zoom: 1,
    splitRaw: false,
    selectedCell: null,
    sortCol: 'z',
    sortDir: -1,
    model: null
  };

  function createPool() {
    const useWorkers = typeof Worker !== 'undefined' && /^https?:$/.test(location.protocol);
    if (!useWorkers) return { size: 1, run: (job) => PP.measure.handle(job), terminate: () => {} };
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2)));
    const workers = [];
    const pending = new Map();
    const queue = [];
    let seq = 0, dead = false;
    const fallbackAll = (errReason) => {
      if (dead) return;
      dead = true;
      workers.forEach((w) => { try { w.terminate(); } catch (_) {} });
      workers.length = 0;
      const inflight = [...pending.values()];
      pending.clear();
      const queued = queue.splice(0);
      for (const item of [...inflight, ...queued]) {
        if (errReason) item.no(errReason);
        else PP.measure.handle(item.job).then(item.ok, item.no);
      }
    };
    const pump = () => {
      if (dead) return;
      for (const w of workers) {
        if (w.busy || !queue.length) continue;
        const item = queue.shift();
        w.busy = true;
        pending.set(item.id, item);
        w.postMessage({ id: item.id, job: item.job });
      }
    };
    try {
      for (let i = 0; i < n; i++) {
        const w = new Worker('js/worker.js');
        w.busy = false;
        w.onmessage = (ev) => {
          const { id, ok, res, error } = ev.data;
          const p = pending.get(id);
          pending.delete(id);
          w.busy = false;
          if (p) ok ? p.ok(res) : p.no(new Error(error));
          pump();
        };
        w.onerror = () => fallbackAll(null);
        workers.push(w);
      }
    } catch (_) {
      return { size: 1, run: (job) => PP.measure.handle(job), terminate: () => {} };
    }
    return {
      size: workers.length,
      run: (job) => dead ? PP.measure.handle(job) : new Promise((ok, no) => { queue.push({ id: ++seq, job, ok, no }); pump(); }),
      terminate: () => fallbackAll(Object.assign(new Error('Stopped'), { stopped: true }))
    };
  }

  function showError(msg, needsCompanion) {
    const el = $('errBanner');
    el.hidden = false;
    el.innerHTML = esc(msg) + (needsCompanion
      ? `<pre>python3 bridge.py --root "/path/to/your/plates"   # or --s3 my-bucket/prefix</pre>`
      : '');
  }
  function clearError() { $('errBanner').hidden = true; $('errBanner').innerHTML = ''; }

  function setPhase(phase) {
    const order = ['scout', 'optics', 'plan', 'measure', 'critic', 'analyst'];
    const idx = phase === 'done' ? order.length : order.indexOf(phase);
    document.querySelectorAll('#pipeline li').forEach((li, i) => {
      li.classList.toggle('active', i === idx);
      li.classList.toggle('done', i < idx);
    });
  }

  function setProgress(pct, text) {
    $('progFill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (text) $('progText').textContent = text;
  }

  function parseChannelNames(str) {
    const out = {};
    if (!str) return out;
    for (const part of str.split(',')) {
      const m = /([^=]+)=(.+)/.exec(part);
      if (m) out[m[1].trim()] = m[2].trim();
    }
    return out;
  }

  function buildPlateMap(baseMap) {
    const map = Object.assign({}, baseMap || {});
    try {
      for (const w of PP.layout.parseWellList($('optNeg').value)) map[w] = Object.assign({}, map[w] || { compound: 'Neg Ctrl', conc: null }, { role: 'neg' });
      for (const w of PP.layout.parseWellList($('optPos').value)) map[w] = Object.assign({}, map[w] || { compound: 'Pos Ctrl', conc: null }, { role: 'pos' });
    } catch (e) {
      showError(e.message);
      throw e;
    }
    return map;
  }

  async function runAnalysis(dataset) {
    clearError();
    $('welcomePanel').hidden = true;
    $('btnGo').disabled = true;
    $('btnStop').hidden = false;
    $('traceList').innerHTML = '';
    setPhase('scout');
    setProgress(4, 'Initializing 6-agent analysis pipeline…');
    app.fieldCache.clear();
    const pool = createPool();
    const useModel = $('optLLM').checked && app.model ? app.model : null;

    const orch = new PP.agents.Orchestrator({
      pool,
      model: useModel,
      emit: (ev, payload) => {
        if (ev === 'phase') {
          const map = { scout: [8, 'Scout: discovering files & instrument layout…'], optics: [20, 'Optics: inspecting SNR, focus & illumination…'], plan: [32, 'Planner: running 12-config segmentation tournament…'], measure: [40, 'Vision: segmenting & measuring full plate…'], critic: [92, 'Critic: running QC & confounder guardrails…'], analyst: [96, 'Analyst: fitting 4PL curves, FDR & PCA…'], done: [100, 'Complete — review executive brief below.'] };
          const info = map[payload];
          setPhase(payload);
          if (info) setProgress(info[0], info[1]);
        } else if (ev === 'progress') {
          const pct = 40 + (payload.done / payload.total) * 50;
          setProgress(pct, `Vision: ${payload.done}/${payload.total} fields (well ${payload.well})${payload.rescued ? ` · ${payload.rescued} rescued` : ''}`);
        } else if (ev === 'log') {
          appendTrace(payload);
        }
      },
      approve: $('optPause').checked ? (recipe, st) => new Promise((resolve) => {
        const g = $('gateBanner');
        g.hidden = false;
        $('gateText').textContent = `Plan ready: ${st.goals.map((x) => x.label).join(', ')} using ${recipe.seg.method} (scale ${recipe.seg.scale}, diam ${recipe.seg.diam} px) on ${st.label(recipe.segChannel)} across ${st.fields.length} fields.`;
        $('btnGateApprove').onclick = () => { g.hidden = true; resolve(true); };
        $('btnGateCancel').onclick = () => { g.hidden = true; resolve(false); };
      }) : null
    });
    app.orch = orch;

    try {
      const mergedMap = buildPlateMap(dataset.plateMap || app.plateMapOverride || {});
      const names = Object.assign({}, dataset.channelNames || {}, parseChannelNames($('optNames').value));
      const st = await orch.run({
        entries: dataset.entries,
        xml: dataset.xml || null,
        goal: $('goalInput').value.trim() || dataset.goal || '',
        location: $('locInput').value.trim() || dataset.title || 'Selected files',
        plateMap: mergedMap,
        concUnit: dataset.concUnit || 'µM',
        channelNames: names,
        diameter: $('optDiam').value ? Number($('optDiam').value) : null,
        useFlatField: $('optFlatField').checked,
        recipe: app.recipeOverride || null
      });
      app.st = st;
      app.fieldIdx = 0;
      app.chVis = {};
      st.channels.forEach((c) => { app.chVis[c] = true; });
      if (useModel && useModel.interpret) {
        try { st.narrative = await useModel.interpret(st); } catch (_) {}
      }
      renderAll();
      $('resultsShell').hidden = false;
      setProgress(100, `Done: ${st.wells.length} wells, ${st.fields.length} fields analyzed (${st.qcStats.passedN} passed focus QC).`);
    } catch (err) {
      if (err && err.stopped) setProgress(0, 'Analysis stopped.');
      else { showError(err.message || String(err), err && err.needsCompanion); setProgress(0, 'Analysis halted.'); }
    } finally {
      pool.terminate();
      $('btnGo').disabled = false;
      $('btnStop').hidden = true;
      $('gateBanner').hidden = true;
    }
  }

  function appendTrace(e) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="trace-agent">[${esc(e.agent)}]</span><span class="${e.tone === 'warn' ? 'badge warn' : ''}" style="${e.tone === 'warn' ? 'margin-right:6px' : ''}">${e.tone === 'warn' ? 'Flag' : ''}</span>${esc(e.text)}${e.evidence ? `<small>${esc(e.evidence)}</small>` : ''}`;
    $('traceList').appendChild(li);
  }

  async function runDemo(id) {
    clearError();
    $('welcomePanel').hidden = true;
    setProgress(2, `Generating realistic 16-bit TIFF ${id.toUpperCase()} benchmark plate…`);
    const d = await PP.demo.dataset(id, (p) => setProgress(2 + p * 8, `Generating synthetic 16-bit TIFFs (${Math.round(p * 100)}%)…`));
    $('locInput').value = d.title;
    $('goalInput').value = d.goal;
    app.recipeOverride = null;
    await runAnalysis(d);
  }

  function renderAll() {
    const st = app.st;
    if (!st) return;
    renderExec();
    renderPlateSelect();
    renderPlate();
    renderQuad();
    renderFindings();
    renderQA();
    renderDose();
    renderTable();
    renderPCA();
    renderAgents();
    syncTuneControls();
    renderViewer();
  }

  function renderExec() {
    const st = app.st, s = st.summary, pm = s.zMetrics[s.primary];
    const prim = s.readouts.find((d) => d.id === s.primary);
    $('execHeadline').textContent = s.findings[0].text;
    $('execMeta').textContent = `${st.instrument} · ${st.format.name} · ${st.wells.length} wells, ${st.fields.length} fields · Primary: ${prim.label} · Planner: ${st.planner}`;
    const bestFit = s.fits.filter((f) => f.ok).sort((a, b) => a.ec50 - b.ec50)[0];
    const zp = pm.zPrime;
    const zpClass = !Number.isFinite(zp) ? '' : zp >= 0.5 ? 'ok' : zp >= 0 ? 'warn' : 'bad';
    const zpNote = !Number.isFinite(zp) ? 'Add ≥3 pos/neg ctrls' : zp >= 0.5 ? 'HTS-Ready (Excellent)' : zp >= 0 ? 'Marginal separation' : 'Poor separation';
    $('kpiStrip').innerHTML = `
      <div class="kpi ${zpClass}"><small>Assay Z&prime;</small><strong>${Number.isFinite(zp) ? zp.toFixed(2) : 'N/A'}</strong><span>${zpNote} · SSMD ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(1) : '—'}</span></div>
      <div class="kpi ${s.hits.length ? 'ok' : ''}"><small>Selective Active Hits</small><strong>${s.hits.length}</strong><span>${s.confoundedHits.length ? `${s.confoundedHits.length} toxic confounder(s) flagged` : 'Zero cytotoxic confounders'}</span></div>
      <div class="kpi"><small>Top Potency EC50</small><strong>${bestFit ? `${fmt(bestFit.ec50, 2)} ${esc(bestFit.concUnit)}` : '—'}</strong><span>${bestFit ? `${esc(bestFit.compound)} (95% CI ${fmt(bestFit.ci[0], 2)}–${fmt(bestFit.ci[1], 2)})` : 'No valid sigmoidal curve'}</span></div>
      <div class="kpi ${st.qcStats.blurredN || st.rescues.length ? 'warn' : 'ok'}"><small>Fields Passing QC</small><strong>${st.qcStats.passedN} / ${st.fields.length}</strong><span>${st.qcStats.blurredN} blurred · ${st.rescues.length} rescued</span></div>
    `;
  }

  function renderPlateSelect() {
    const sel = $('plateReadout');
    const prev = sel.value;
    sel.innerHTML = app.st.summary.readouts.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
    sel.value = app.st.summary.readouts.some((d) => d.id === prev) ? prev : app.st.summary.primary;
  }

  function renderPlate() {
    const st = app.st, s = st.summary, fmtP = st.format;
    const ro = $('plateReadout').value || s.primary;
    const byWell = new Map(s.rows.map((g) => [g.well, g]));
    const activeWell = (st.fields[app.fieldIdx] || {}).well;
    const grid = document.createElement('div');
    grid.className = 'plate-grid';
    grid.style.gridTemplateColumns = `24px repeat(${fmtP.cols}, minmax(0, 1fr))`;

    grid.appendChild(document.createElement('span'));
    for (let c = 1; c <= fmtP.cols; c++) {
      const h = document.createElement('span');
      h.className = 'plate-hdr';
      h.textContent = c;
      grid.appendChild(h);
    }
    for (let r = 0; r < fmtP.rows; r++) {
      const rl = PP.layout.ROWS[r];
      const rh = document.createElement('span');
      rh.className = 'plate-hdr';
      rh.textContent = rl;
      grid.appendChild(rh);
      for (let c = 1; c <= fmtP.cols; c++) {
        const well = rl + String(c).padStart(2, '0');
        const g = byWell.get(well);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'plate-well';
        if (!g) {
          btn.disabled = true;
          btn.style.background = 'var(--subtle)';
        } else {
          const cls = s.hitClasses[g.key];
          if (!g.used.length) btn.classList.add('off');
          else btn.style.background = PP.charts.divergingColor((g.z[ro] || 0) / 5);
          if (g.info.role === 'neg') btn.classList.add('neg');
          if (g.info.role === 'pos') btn.classList.add('pos');
          if (cls === 'cytotoxic-hit' || cls === 'toxic-only') btn.classList.add('toxic');
          if (well === activeWell) btn.classList.add('sel');
          const tip = `${well}${g.info.compound ? ' · ' + g.info.compound : ''}${g.info.conc !== null ? ' (' + g.info.conc + ' ' + st.concUnit + ')' : ''}\n${ro}: ${fmt(g.v[ro])} (z=${fmt(g.z[ro])})\nCells: ${Math.round(g.v.count)} · ${cls}`;
          btn.dataset.tip = tip;
          btn.onclick = () => jumpToWell(well);
        }
        grid.appendChild(btn);
      }
    }
    $('plateGrid').innerHTML = '';
    $('plateGrid').appendChild(grid);
  }

  function renderQuad() {
    $('quadChart').innerHTML = PP.charts.quadrantSVG(app.st, true);
    $('quadChart').querySelectorAll('[data-well]').forEach((el) => {
      el.onclick = () => jumpToWell(el.dataset.well);
    });
  }

  function renderFindings() {
    const st = app.st;
    let html = st.narrative ? `<li><span class="badge info">AI Brief</span><div><strong>Executive Narrative (${esc(st.planner)})</strong><small>${esc(st.narrative)}</small></div></li>` : '';
    html += st.summary.findings.map((f) => {
      const b = f.tone === 'warn' ? 'warn' : f.tone === 'ok' ? 'ok' : 'info';
      const label = f.tone === 'warn' ? 'Guardrail' : f.tone === 'ok' ? 'Result' : 'Insight';
      return `<li><span class="badge ${b}">${label}</span><div><strong>${esc(f.text)}</strong><small>${esc(f.evidence)}</small></div></li>`;
    }).join('');
    $('findingsList').innerHTML = html;
  }

  function renderQA() {
    $('qaMode').textContent = app.model && $('optLLM').checked ? `Powered by ${app.model.name} (summary only)` : 'Deterministic grounded Q&A';
    if (!$('qaLog').children.length) {
      const d = document.createElement('div');
      d.className = 'qa-item';
      d.textContent = app.orch.answer(app.st, 'executive summary');
      $('qaLog').appendChild(d);
    }
  }

  function renderDose() {
    const fits = app.st.summary.fits;
    if (!fits.length) {
      $('doseGrid').innerHTML = '<p style="color:var(--muted)">No compound concentration series found in plate map.</p>';
      return;
    }
    $('doseGrid').innerHTML = fits.map((f) => `
      <div class="dose-card">
        <h4>${esc(f.compound)} ${f.ok ? '<span class="badge ok">4PL Fit</span>' : '<span class="badge neutral">No Fit</span>'}</h4>
        <div class="dose-stats">${f.ok ? `EC50 = ${fmt(f.ec50, 2)} ${esc(f.concUnit)} (95% CI ${fmt(f.ci[0], 2)}–${fmt(f.ci[1], 2)}) · Hill ${f.hill.toFixed(2)} · R² ${f.r2.toFixed(2)}` : esc(f.reason)}</div>
        ${PP.charts.doseSVG(f)}
      </div>`).join('');
  }

  function renderTable() {
    const st = app.st, s = st.summary, prim = s.primary;
    const q = ($('wellFilter').value || '').toLowerCase().trim();
    const primObj = s.readouts.find((d) => d.id === prim);
    let rows = s.rows.filter((g) => {
      if (!q) return true;
      return `${g.well} ${g.info.compound} ${g.info.role} ${s.hitClasses[g.key]}`.toLowerCase().includes(q);
    });
    rows.sort((a, b) => {
      const val = (g) => {
        if (app.sortCol === 'well') return g.well;
        if (app.sortCol === 'compound') return g.info.compound || '';
        if (app.sortCol === 'val') return g.v[prim] ?? -Infinity;
        if (app.sortCol === 'q') return g.q[prim] ?? 1;
        if (app.sortCol === 'cells') return g.v.count ?? 0;
        return Math.abs(g.z[prim] || 0);
      };
      const av = val(a), bv = val(b);
      return (typeof av === 'string' ? av.localeCompare(bv) : av - bv) * app.sortDir;
    });
    const badgeCls = (c) => c === 'selective' ? 'ok' : c === 'cytotoxic-hit' ? 'bad' : c === 'toxic-only' ? 'warn' : 'neutral';
    const th = (id, lbl, cls = '') => `<th class="${cls}" data-sort="${id}">${lbl}${app.sortCol === id ? (app.sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    $('wellsTable').innerHTML = `<thead><tr>${th('well', 'Well')}${th('compound', 'Compound')}<th>Dose</th><th>Class</th>${th('val', esc(primObj.label), 'n')}${th('z', 'Robust z', 'n')}${th('q', 'FDR q', 'n')}${th('cells', 'Cells', 'n')}</tr></thead>
      <tbody>${rows.map((g) => `<tr class="clickable" data-well="${esc(g.well)}">
        <td><strong>${esc(g.well)}</strong>${g.isEdge ? ' <small style="color:var(--muted)">E</small>' : ''}</td>
        <td>${esc(g.info.compound || g.info.role)}</td>
        <td class="n">${g.info.conc !== null ? esc(g.info.conc + ' ' + st.concUnit) : '—'}</td>
        <td><span class="badge ${badgeCls(s.hitClasses[g.key])}">${esc(s.hitClasses[g.key])}</span></td>
        <td class="n">${fmt(g.v[prim])}</td>
        <td class="n">${fmt(g.z[prim])}</td>
        <td class="n">${Number.isFinite(g.q[prim]) ? g.q[prim].toExponential(1) : '—'}</td>
        <td class="n">${Math.round(g.v.count || 0)}</td>
      </tr>`).join('')}</tbody>`;
    $('wellsTable').querySelectorAll('th[data-sort]').forEach((h) => {
      h.onclick = () => {
        if (app.sortCol === h.dataset.sort) app.sortDir *= -1;
        else { app.sortCol = h.dataset.sort; app.sortDir = -1; }
        renderTable();
      };
    });
    $('wellsTable').querySelectorAll('tr[data-well]').forEach((tr) => {
      tr.onclick = () => jumpToWell(tr.dataset.well);
    });
  }

  function renderPCA() {
    $('pcaChart').innerHTML = PP.charts.pcaSVG(app.st);
    $('pcaChart').querySelectorAll('[data-well]').forEach((el) => {
      el.onclick = () => jumpToWell(el.dataset.well);
    });
    $('loadingsChart').innerHTML = PP.charts.loadingsSVG(app.st.summary.pca);
  }

  function renderAgents() {
    const st = app.st;
    $('tourChart').innerHTML = PP.charts.tournamentSVG(st.tournament);
    const qs = st.qcStats;
    const edge = st.summary.edgeTest;
    $('qcSummaryBox').innerHTML = `
      <div class="kv-grid" style="grid-template-columns:1fr;gap:8px">
        <div><span>Focus QC Median Score</span><strong>${qs.medFocus.toFixed(3)}</strong></div>
        <div><span>Auto-Excluded Out-of-Focus Fields</span><strong style="color:${qs.blurredN ? 'var(--amber)' : 'var(--accent)'}">${qs.blurredN}</strong></div>
        <div><span>Low Cell Count / Empty Fields</span><strong>${qs.lowN}</strong></div>
        <div><span>Adaptive Self-Healing Rescues</span><strong>${qs.rescuedN}</strong></div>
        <div><span>Illumination Vignetting Detected</span><strong>${st.vignettingDetected ? 'Yes (corner/center drift)' : 'No'}</strong></div>
        <div><span>Flat-Field Correction Applied</span><strong>${st.recipe.useFlatField ? 'Yes' : 'No (raw intensities)'}</strong></div>
        <div><span>Positional Edge Effect Test</span><strong style="color:${edge.flagged ? 'var(--amber)' : 'var(--accent)'}">${edge.tested ? (edge.flagged ? `FLAGGED (p=${edge.pValue})` : `Clean (p=${edge.pValue})`) : 'Not enough wells'}</strong></div>
      </div>
      ${st.rescues.length ? `<div style="margin-top:12px"><strong>Rescued Fields:</strong><br><small style="color:var(--muted)">${st.rescues.map((r) => `${r.well} f${r.field}: ${esc(r.note)}`).join('<br>')}</small></div>` : ''}
    `;
  }

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
    if (name === 'viewer' && app.st) renderViewer();
  }

  function jumpToWell(well) {
    const idx = app.st.fields.findIndex((f) => f.well === well);
    if (idx >= 0) {
      app.fieldIdx = idx;
      switchTab('viewer');
      renderPlate();
    }
  }

  function syncTuneControls() {
    if (!app.st) return;
    const s = app.st.recipe.seg;
    $('tuneMethod').value = s.method;
    $('tuneDiam').value = s.diam;
    $('tuneDiamVal').textContent = s.diam;
    $('tuneScale').value = s.scale;
    $('tuneScaleVal').textContent = Number(s.scale).toFixed(2);
    $('tuneSplit').value = s.split;
    $('tuneSplitVal').textContent = Number(s.split).toFixed(2);
  }

  async function ensureFieldLoaded(f, recipeOverride) {
    const key = f.key;
    let entry = app.fieldCache.get(key);
    if (!entry) {
      const loaded = await PP.measure.handle({ type: 'load', field: f });
      entry = { images: loaded.images, width: loaded.width, height: loaded.height };
      app.fieldCache.set(key, entry);
    }
    if (recipeOverride || !entry.res) {
      const rec = recipeOverride || app.st.recipe;
      const res = PP.measure.extractField(entry.images, entry.width, entry.height, rec, rec.useFlatField ? app.st.flatFields : null);
      entry.res = res;
    }
    return entry;
  }

  async function renderViewer() {
    const st = app.st;
    if (!st || !st.fields.length) return;
    $('cellPickLabel').textContent = 'Click any cell on the image';
    $('cellMetrics').innerHTML = '<div><span>Status</span><strong>Select a cell</strong></div>';
    const cc = $('cellCrop');
    cc.getContext('2d').fillStyle = '#000';
    cc.getContext('2d').fillRect(0, 0, cc.width, cc.height);
    const f = st.fields[app.fieldIdx];
    const g = st.summary.rows.find((r) => r.well === f.well);
    const qc = st.qc[f.key];
    $('viewerTitle').textContent = `${f.well} · Field ${f.field}${g && g.info.compound ? ' · ' + g.info.compound + (g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : '') : ''} — ${qc.fail ? 'QC EXCLUDED (' + qc.flags.join(', ') + ')' : qc.count + ' cells'}`;

    const entry = await ensureFieldLoaded(f);
    const { width: w, height: h, images, res } = entry;
    const cv = $('viewerCanvas');
    cv.width = w; cv.height = h;
    cv.style.width = `${app.zoom * 100}%`;
    const ctx = cv.getContext('2d');
    const imgData = ctx.createImageData(w, h);
    const px = imgData.data;

    // Render channel strip
    $('channelStrip').innerHTML = st.channels.map((c, i) => {
      const lut = LUTS[i % LUTS.length];
      return `<label class="ch-chip"><input type="checkbox" data-ch="${esc(c)}" ${app.chVis[c] ? 'checked' : ''}><i class="lut-dot" style="background:${lut.hex}"></i>${esc(st.label(c))}</label>`;
    }).join('');
    $('channelStrip').querySelectorAll('input[data-ch]').forEach((cb) => {
      cb.onchange = () => { app.chVis[cb.dataset.ch] = cb.checked; drawComposite(ctx, entry); };
    });

    drawComposite(ctx, entry);
    renderWellHist(f);
    // Cache current imageData ref for cell clicking
    app.currentEntry = entry;
    app.currentImgData = imgData;
    void px;
  }

  function drawComposite(ctx, entry) {
    const st = app.st;
    const { width: w, height: h, images, res } = entry;
    const imgData = ctx.createImageData(w, h);
    const px = imgData.data;
    const splitX = app.splitRaw ? Math.floor(w / 2) : -1;

    // Compute per-channel display percentile stretch
    const stretches = {};
    for (const c of st.channels) {
      const im = images[c];
      const lo = PP.vision.percentile(im, 0.04);
      const hi = Math.max(lo + 50, PP.vision.percentile(im, 0.996));
      stretches[c] = { lo, span: hi - lo };
    }

    for (let i = 0; i < w * h; i++) {
      let r = 0, g = 0, b = 0;
      st.channels.forEach((c, ci) => {
        if (!app.chVis[c]) return;
        const { lo, span } = stretches[c];
        const v = Math.max(0, Math.min(1, (images[c][i] - lo) / span));
        const rgb = LUTS[ci % LUTS.length].rgb;
        r += v * rgb[0]; g += v * rgb[1]; b += v * rgb[2];
      });
      px[i * 4] = Math.min(255, r);
      px[i * 4 + 1] = Math.min(255, g);
      px[i * 4 + 2] = Math.min(255, b);
      px[i * 4 + 3] = 255;
    }

    // Optional single-cell heatmap tint by primary readout
    const prim = st.summary.primary;
    const pIdx = res.cols.indexOf(prim);
    let pMax = 1;
    if (pIdx >= 0) for (let i = 0; i < res.n; i++) if (res.data[pIdx][i] > pMax) pMax = res.data[pIdx][i];

    const showNuc = $('ovNuclei').checked;
    const showBody = $('ovBodies').checked;
    const showHeat = $('ovHeat').checked && pIdx >= 0;

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        if (splitX >= 0 && x < splitX) continue;
        const p = row + x;
        const nid = res.labels[p];
        const cid = res.cellLabels[p];
        if (showHeat && nid) {
          const val = Math.max(0, Math.min(1, res.data[pIdx][nid - 1] / pMax));
          px[p * 4] = Math.min(255, px[p * 4] * 0.45 + 255 * val * 0.75);
          px[p * 4 + 1] = Math.min(255, px[p * 4 + 1] * 0.45 + 90 * (1 - val) * 0.5);
          px[p * 4 + 2] = Math.min(255, px[p * 4 + 2] * 0.45 + 220 * (1 - val) * 0.6);
        }
        if (showNuc && nid) {
          if (res.labels[p - 1] !== nid || res.labels[p + 1] !== nid || res.labels[p - w] !== nid || res.labels[p + w] !== nid) {
            px[p * 4] = 255; px[p * 4 + 1] = 255; px[p * 4 + 2] = 255;
          }
        } else if (showBody && cid) {
          if (res.cellLabels[p - 1] !== cid || res.cellLabels[p + 1] !== cid || res.cellLabels[p - w] !== cid || res.cellLabels[p + w] !== cid) {
            px[p * 4] = 56; px[p * 4 + 1] = 189; px[p * 4 + 2] = 248;
          }
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);

    // Draw detected foci crosshairs
    if ($('ovSpots').checked && res.spotCoords) {
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1;
      for (const coords of Object.values(res.spotCoords)) {
        for (const [sx, sy] of coords) {
          if (splitX >= 0 && sx < splitX) continue;
          ctx.beginPath();
          ctx.arc(sx + 0.5, sy + 0.5, 2.3, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    if (splitX >= 0) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(splitX, 0); ctx.lineTo(splitX, h); ctx.stroke();
      ctx.fillStyle = 'rgba(15,23,42,0.75)';
      ctx.fillRect(6, 6, 44, 18); ctx.fillRect(splitX + 6, 6, 68, 18);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 10px sans-serif';
      ctx.fillText('RAW', 16, 18); ctx.fillText('OVERLAY', splitX + 14, 18);
    }
  }

  function renderWellHist(f) {
    const st = app.st, s = st.summary;
    const prim = s.primary;
    const primObj = s.readouts.find((d) => d.id === prim);
    if (prim.startsWith('coloc|') || prim === 'count' || prim === 'focus') {
      $('histChart').innerHTML = `<p style="color:var(--muted);font-size:12px">Single-cell histogram available for per-cell features (foci, intensity, N/C ratio, DNA, area).</p>`;
      return;
    }
    const getVals = (res) => {
      const idx = res.cols.indexOf(prim);
      return idx >= 0 ? Array.from(res.data[idx]) : [];
    };
    const wVals = getVals(st.results.get(f.key));
    const negFields = st.fields.filter((ff) => (st.plateMap[ff.well] || {}).role === 'neg');
    const cVals = [];
    for (const nf of negFields.slice(0, 6)) cVals.push(...getVals(st.results.get(nf.key)));
    $('histSubtitle').textContent = `${f.well} (teal) vs Neg Ctrl (gray)`;
    $('histChart').innerHTML = PP.charts.histSVG(wVals, cVals, primObj.label);
  }

  function inspectCellAt(cx, cy) {
    const entry = app.currentEntry;
    if (!entry) return;
    const { width: w, height: h, res } = entry;
    const x = Math.max(0, Math.min(w - 1, Math.floor(cx)));
    const y = Math.max(0, Math.min(h - 1, Math.floor(cy)));
    const id = res.labels[y * w + x];
    if (!id) {
      $('cellPickLabel').textContent = 'Background pixel — click inside a nucleus';
      return;
    }
    const k = id - 1;
    $('cellPickLabel').textContent = `Cell #${id} (x=${x}, y=${y})`;
    const get = (col) => { const idx = res.cols.indexOf(col); return idx >= 0 ? res.data[idx][k] : NaN; };
    const tgt = app.st.recipe.targetChannel;
    const pairs = [
      ['Area', `${Math.round(get('area'))} px²`],
      ['Solidity', get('solidity').toFixed(2)],
      ['Circularity', get('circ').toFixed(2)],
      ['NND', `${get('nnd').toFixed(1)} px`]
    ];
    if (tgt) {
      pairs.push([`${app.st.label(tgt)} mean`, fmt(get(`${tgt}|nucMean`))]);
      pairs.push(['Nuc:Cyto', get(`${tgt}|ncRatio`).toFixed(2)]);
      const sp = get(`${tgt}|spots`);
      if (Number.isFinite(sp)) pairs.push(['Foci', Math.round(sp)]);
    }
    $('cellMetrics').innerHTML = pairs.map(([a, b]) => `<div><span>${esc(a)}</span><strong>${esc(b)}</strong></div>`).join('');

    // Draw 1:1 magnified cell crop
    const src = $('viewerCanvas');
    const dst = $('cellCrop');
    const dctx = dst.getContext('2d');
    dctx.fillStyle = '#000';
    dctx.fillRect(0, 0, dst.width, dst.height);
    const cropR = 26;
    const ccx = Math.round(get('cx')), ccy = Math.round(get('cy'));
    dctx.drawImage(src, Math.max(0, ccx - cropR), Math.max(0, ccy - cropR), cropR * 2, cropR * 2, 0, 0, dst.width, dst.height);
  }

  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleExport(kind) {
    const st = app.st;
    if (!st) return;
    if (kind === 'wells') download('phenopilot-wells.csv', PP.report.wellsCSV(st), 'text/csv;charset=utf-8');
    else if (kind === 'cells') download('phenopilot-cells.csv', PP.report.cellsBlob(st), 'text/csv;charset=utf-8');
    else if (kind === 'recipe') download('phenopilot-recipe.json', PP.report.recipeJSON(st), 'application/json');
    else if (kind === 'xlsx') download('phenopilot-results.xlsx', PP.report.workbookXLSX(st), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    else if (kind === 'report') {
      const svgs = [
        { title: 'Plate Heatmap', html: PP.charts.plateSVG(st, st.summary.primary) },
        { title: 'Efficacy vs. Viability Quadrant', html: PP.charts.quadrantSVG(st, false) },
        { title: 'Phenotypic Space (PCA)', html: PP.charts.pcaSVG(st) },
        ...st.summary.fits.map((f) => ({ title: `Dose Response: ${f.compound}`, html: PP.charts.doseSVG(f) }))
      ];
      download('phenopilot-executive-report.html', PP.report.htmlReport(st, svgs), 'text/html;charset=utf-8');
    }
  }

  // Event wiring
  function init() {
    // Theme toggle
    $('btnTheme').onclick = () => {
      const cur = document.documentElement.dataset.theme;
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      $('btnTheme').textContent = next === 'dark' ? 'Light Mode' : 'Dark Mode';
    };

    // Detect optional companion bridge
    PP.sources.detectCompanion().then(async (comp) => {
      if (comp && comp.ok) {
        $('whereText').textContent = `Bridge Connected (${comp.roots.length} root, ${comp.buckets.length} S3)`;
        const m = await PP.model.connect();
        if (m) {
          app.model = m;
          $('llmRow').hidden = false;
          $('llmName').textContent = m.name;
        }
      }
    });

    // Forms & pickers
    $('btnPickDir').onclick = () => $('inputDir').click();
    $('btnWelcomeDir').onclick = () => $('inputDir').click();
    $('btnPickFiles').onclick = () => $('inputFiles').click();
    $('inputDir').onchange = async (e) => {
      if (!e.target.files.length) return;
      try {
        const res = await PP.sources.fromFiles(e.target.files);
        app.inputFiles = res;
        if (res.plateMapText) {
          const pm = PP.layout.parsePlateMap(res.plateMapText);
          app.plateMapOverride = pm.map; res.concUnit = pm.concUnit;
        }
        $('locInput').value = `${res.entries.length} local images selected`;
        await runAnalysis(res);
      } catch (err) { showError(err.message); }
    };
    $('inputFiles').onchange = $('inputDir').onchange;
    $('optMap').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const pm = PP.layout.parsePlateMap(await f.text());
      app.plateMapOverride = pm.map;
      setProgress(0, `Loaded plate map: ${Object.keys(pm.map).length} wells.`);
    };
    $('optRecipe').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const j = JSON.parse(await f.text());
        app.recipeOverride = j.recipe || j;
        setProgress(0, 'Loaded locked recipe JSON — next run will apply identical settings.');
      } catch (_) { showError('Could not parse recipe JSON file.'); }
    };

    $('askForm').onsubmit = async (e) => {
      e.preventDefault();
      const loc = $('locInput').value.trim();
      if (loc && !app.inputFiles) {
        try {
          const res = await PP.sources.resolve(loc, (m) => setProgress(5, m));
          if (res.plateMapText) {
            const pm = PP.layout.parsePlateMap(res.plateMapText);
            res.plateMap = pm.map; res.concUnit = pm.concUnit;
          }
          await runAnalysis(res);
        } catch (err) { showError(err.message, err.needsCompanion); }
      } else if (app.inputFiles) {
        await runAnalysis(app.inputFiles);
      } else {
        await runDemo('ddr');
      }
    };

    $('btnDemoDDR').onclick = () => runDemo('ddr');
    $('btnWelcomeDemo').onclick = () => runDemo('ddr');
    $('btnDemoNFkB').onclick = () => runDemo('nfkb');
    $('btnDemoADC').onclick = () => runDemo('adc');
    $('btnStop').onclick = () => { if (app.orch) app.orch.stop(); };

    // Goal prompt chips
    document.querySelectorAll('.chip[data-goal]').forEach((c) => {
      c.onclick = () => { $('goalInput').value = c.dataset.goal; };
    });
    document.querySelectorAll('.chip[data-ask]').forEach((c) => {
      c.onclick = () => { $('qaInput').value = c.dataset.ask; $('qaForm').dispatchEvent(new Event('submit')); };
    });

    // Drag & Drop folders
    document.body.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropzone-active'); });
    document.body.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) document.body.classList.remove('dropzone-active'); });
    document.body.addEventListener('drop', async (e) => {
      e.preventDefault();
      document.body.classList.remove('dropzone-active');
      try {
        const res = await PP.sources.fromDrop(e.dataTransfer.items || []);
        app.inputFiles = res;
        if (res.plateMapText) {
          const pm = PP.layout.parsePlateMap(res.plateMapText);
          res.plateMap = pm.map; res.concUnit = pm.concUnit;
        }
        $('locInput').value = `Dropped ${res.entries.length} images`;
        await runAnalysis(res);
      } catch (err) { showError(err.message); }
    });

    // Tabs & Exports
    document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
    document.querySelectorAll('[data-export]').forEach((b) => { b.onclick = () => handleExport(b.dataset.export); });
    $('plateReadout').onchange = renderPlate;
    $('wellFilter').oninput = renderTable;

    // Q&A form
    $('qaForm').onsubmit = async (e) => {
      e.preventDefault();
      if (!app.st) return;
      const q = $('qaInput').value.trim();
      if (!q) return;
      $('qaInput').value = '';
      const u = document.createElement('div'); u.className = 'qa-item user'; u.textContent = q;
      $('qaLog').appendChild(u);
      const a = document.createElement('div'); a.className = 'qa-item';
      if (app.model && $('optLLM').checked) {
        a.textContent = 'Thinking…'; $('qaLog').appendChild(a);
        try { a.textContent = await app.model.ask(app.st, q); } catch (_) { a.textContent = app.orch.answer(app.st, q); }
      } else {
        a.textContent = app.orch.answer(app.st, q); $('qaLog').appendChild(a);
      }
      $('qaLog').scrollTop = $('qaLog').scrollHeight;
    };

    // Viewer controls
    $('btnPrevField').onclick = () => { if (!app.st) return; app.fieldIdx = (app.fieldIdx - 1 + app.st.fields.length) % app.st.fields.length; renderViewer(); renderPlate(); };
    $('btnNextField').onclick = () => { if (!app.st) return; app.fieldIdx = (app.fieldIdx + 1) % app.st.fields.length; renderViewer(); renderPlate(); };
    $('btnZoom').onclick = () => { app.zoom = app.zoom === 1 ? 2 : 1; $('btnZoom').textContent = app.zoom === 1 ? 'Zoom 2×' : 'Zoom 1×'; renderViewer(); };
    $('btnSplit').onclick = () => { app.splitRaw = !app.splitRaw; $('btnSplit').textContent = app.splitRaw ? 'Full Overlay' : 'Compare Raw'; if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); };
    ['ovNuclei', 'ovBodies', 'ovSpots', 'ovHeat'].forEach((id) => {
      $(id).onchange = () => { if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); };
    });
    $('viewerCanvas').onclick = (e) => {
      const rect = e.target.getBoundingClientRect();
      inspectCellAt(((e.clientX - rect.left) / rect.width) * e.target.width, ((e.clientY - rect.top) / rect.height) * e.target.height);
    };
    $('btnExField').onclick = () => {
      if (!app.st) return;
      const f = app.st.fields[app.fieldIdx];
      app.st.excluded[f.key] = !app.st.excluded[f.key];
      app.orch.conclude(app.st);
      renderAll();
    };
    $('btnExWell').onclick = () => {
      if (!app.st) return;
      const w = app.st.fields[app.fieldIdx].well;
      app.st.excluded[w] = !app.st.excluded[w];
      app.orch.conclude(app.st);
      renderAll();
    };

    // Manual tuning
    $('tuneDiam').oninput = () => { $('tuneDiamVal').textContent = $('tuneDiam').value; };
    $('tuneScale').oninput = () => { $('tuneScaleVal').textContent = Number($('tuneScale').value).toFixed(2); };
    $('tuneSplit').oninput = () => { $('tuneSplitVal').textContent = Number($('tuneSplit').value).toFixed(2); };
    const getTunedRecipe = () => {
      const rec = JSON.parse(JSON.stringify(app.st.recipe));
      rec.seg = { method: $('tuneMethod').value, diam: Number($('tuneDiam').value), scale: Number($('tuneScale').value), split: Number($('tuneSplit').value) };
      rec.locked = true;
      return rec;
    };
    $('btnTunePreview').onclick = async () => {
      if (!app.st) return;
      const f = app.st.fields[app.fieldIdx];
      const rec = getTunedRecipe();
      const entry = await ensureFieldLoaded(f, rec);
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      $('tuneScoreMsg').textContent = `Preview: ${entry.res.n} cells detected, morphological self-score ${entry.res.score.total.toFixed(3)}.`;
    };
    $('btnTuneApply').onclick = async () => {
      if (!app.st) return;
      const rec = getTunedRecipe();
      app.st.recipe = rec;
      app.fieldCache.clear();
      setProgress(10, 'Re-measuring entire plate with updated segmentation settings…');
      for (let i = 0; i < app.st.fields.length; i++) {
        const f = app.st.fields[i];
        const r = await PP.measure.handle({ type: 'measure', field: f, recipe: rec, flatFields: rec.useFlatField ? app.st.flatFields : null });
        app.st.results.set(f.key, r);
        setProgress(10 + ((i + 1) / app.st.fields.length) * 85, `Re-measuring ${i + 1}/${app.st.fields.length}…`);
      }
      app.orch.conclude(app.st);
      renderAll();
      setProgress(100, 'Re-run complete with updated manual parameters.');
    };

    // Global tooltip handler
    const tip = $('tip');
    document.addEventListener('pointermove', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!target) { tip.hidden = true; return; }
      tip.textContent = target.dataset.tip;
      tip.hidden = false;
      tip.style.left = Math.min(window.innerWidth - 290, e.clientX + 14) + 'px';
      tip.style.top = Math.min(window.innerHeight - 100, e.clientY + 14) + 'px';
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
