/* PhenoPilot HCI v5.0 — Interactive Workbench Controller
 * Wires all 16 assays, 3D Z-slice & orthogonal XZ/YZ views, 4D playback & lineage track tails,
 * multi-channel multi-class Pixel RF, single-cell Object Phenotype Classifier, SAM-style prompt click,
 * sandboxed custom metrics, Tukey B-score, oncology GR50/GRmax, Broad Grit scores, single-cell
 * interactive lasso gating, natural-language hypothesis comparisons, locked-LUT publication figure
 * builder with scale bars, multi-plate campaign aggregator, ground-truth IoU/F1/PQ benchmarking,
 * and Spotfire/Benchling/AnnData/Prism/Excel exports.
 */
(function () {
  'use strict';
  const PP = window.PP;
  const $ = (id) => document.getElementById(id);
  const esc = PP.report.esc;
  const fmt = PP.agents.fmt;

  const LUTS = [
    { name: 'Cyan/Blue', rgb: [75, 180, 255], hex: '#4bb4ff' },
    { name: 'Emerald', rgb: [60, 235, 120], hex: '#3ceb78' },
    { name: 'Gold/Amber', rgb: [245, 180, 50], hex: '#f5b432' },
    { name: 'Magenta', rgb: [240, 100, 210], hex: '#f064d2' }
  ];

  const RF_COLORS = [
    'rgba(240,100,210,0.82)', // Class 0: Background (Magenta)
    'rgba(60,235,120,0.82)',  // Class 1: Foreground / Nucleus (Emerald)
    'rgba(239,171,0,0.85)',   // Class 2: Membrane / Body (Gold)
    'rgba(0,229,255,0.85)'    // Class 3: Puncta / Debris (Cyan)
  ];

  const OBJ_CLASSES = ['Healthy', 'Mitotic', 'Apoptotic'];
  const OBJ_COLORS = ['#3ceb78', '#efab00', '#ff4d6d'];

  const app = {
    st: null,
    inputFiles: null,
    plateMapOverride: null,
    recipeOverride: null,
    orch: null,
    fieldIdx: 0,
    fieldCache: new Map(),
    chVis: {},
    zoom: 1,
    splitRaw: false,
    zSlice: -1, // -1 = MIP, 0..nZ-1 = specific Z-plane
    tPlayTimer: null,
    clickMode: 'inspect', // 'inspect' | 'missed' | 'fp' | 'paintFG' | 'prompt' | 'obj0' | 'obj1' | 'obj2'
    corrections: { missed: [], falsePos: [] },
    rfStrokes: [],
    rfModel: null,
    objSamples: [],
    objFeatCols: null,
    objModel: null,
    promptMask: null,
    scEmbed: null,
    lassoRect: null,
    lassoDrag: false,
    gatedCells: [],
    vendorData: null,
    bridgeBackends: null,
    sortCol: 'z',
    sortDir: -1,
    model: null
  };

  function stopPlayback() {
    if (app.tPlayTimer) {
      clearInterval(app.tPlayTimer);
      app.tPlayTimer = null;
      const btn = $('tPlayBtn');
      if (btn) btn.textContent = 'Play 4D';
    }
  }

  function createPool() {
    const useWorkers = typeof Worker !== 'undefined' && /^https?:$/.test(location.protocol);
    if (!useWorkers) return { size: 1, run: (job) => PP.measure.handle(job), terminate: () => {} };
    const n = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2));
    const workers = [], pending = new Map(), queue = [];
    let seq = 0, dead = false;
    const fallbackAll = (errReason) => {
      if (dead) return;
      dead = true;
      workers.forEach((w) => { try { w.terminate(); } catch (_) {} });
      workers.length = 0;
      const inflight = [...pending.values()]; pending.clear();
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
        w.busy = true; pending.set(item.id, item);
        w.postMessage({ id: item.id, job: item.job });
      }
    };
    try {
      for (let i = 0; i < n; i++) {
        const w = new Worker('js/worker.js?v=5.0');
        w.busy = false;
        w.onmessage = (ev) => {
          const { id, ok, res, error } = ev.data;
          const p = pending.get(id); pending.delete(id); w.busy = false;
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
      terminate: () => fallbackAll(Object.assign(new Error('Analysis stopped by user.'), { stopped: true }))
    };
  }

  function showError(msg, needsCompanion) {
    const el = $('errBanner');
    el.hidden = false;
    el.innerHTML = `<strong style="color:var(--mul)">Notice:</strong> ${esc(msg)}` + (needsCompanion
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
    } catch (e) { showError(e.message); throw e; }
    return map;
  }

  function askGate(text, needZ = false) {
    return new Promise((resolve) => {
      const g = $('gateBanner');
      g.hidden = false;
      $('gateText').textContent = text;
      $('gateZRow').hidden = !needZ;
      $('btnGateApprove').onclick = () => {
        g.hidden = true;
        resolve(needZ ? Number($('gateZInput').value) : true);
      };
      $('btnGateCancel').onclick = () => {
        g.hidden = true;
        resolve(needZ ? null : false);
      };
    });
  }

  async function runAnalysis(dataset) {
    clearError();
    stopPlayback();
    $('welcomePanel').hidden = true;
    $('btnGo').disabled = true;
    $('btnStop').hidden = false;
    $('traceList').innerHTML = '';
    $('qaLog').innerHTML = '';
    $('learnMsg').textContent = '';
    $('tuneScoreMsg').textContent = '';
    $('customMsg').textContent = '';
    $('grOut').innerHTML = '';
    $('compWellA').innerHTML = '';
    $('compWellB').innerHTML = '';
    $('btnApplyRF').hidden = true;
    $('btnDownloadFig').hidden = true;
    setPhase('scout');
    setProgress(4, 'Initializing 6-agent v5.0 pipeline…');
    app.fieldCache.clear();
    app.corrections = { missed: [], falsePos: [] };
    app.rfStrokes = [];
    app.rfModel = null;
    app.objSamples = [];
    app.objFeatCols = null;
    app.objModel = null;
    app.promptMask = null;
    app.zSlice = -1;
    app.scEmbed = null;
    app.lassoRect = null;
    app.gatedCells = [];
    updateLearnCount();

    const pool = createPool();
    const useModel = $('optLLM').checked && app.model ? app.model : null;

    const orch = new PP.agents.Orchestrator({
      pool,
      model: useModel,
      emit: (ev, payload) => {
        if (ev === 'phase') {
          const map = { scout: [8, 'Scout: discovering files & OME-Zarr / TIFF layout…'], optics: [20, 'Optics: inspecting SNR, focus, chromatic shift & illumination…'], plan: [32, 'Planner: calibrating blueprint, tournament & A/B critique…'], measure: [40, 'Vision: segmenting & measuring plate…'], critic: [92, 'Critic: running QC, confounders & review queue…'], analyst: [96, 'Analyst: synthesizing multi-part answer, 4PL, PCA, Grit & advisor…'], done: [100, 'Complete — review executive summary below.'] };
          const info = map[payload];
          setPhase(payload);
          if (info) setProgress(info[0], info[1]);
        } else if (ev === 'progress') {
          setProgress(40 + (payload.done / payload.total) * 50, `Vision: ${payload.done}/${payload.total} fields (well ${payload.well})${payload.rescued ? ` · ${payload.rescued} rescued` : ''}`);
        } else if (ev === 'log') {
          appendTrace(payload);
        }
      },
      askZStep: async (st) => askGate(`3D Z-stack detected (${st.zMax} Z-planes), but no z-step was found in file metadata. Enter the z-step (µm) used for this experiment:`, true),
      approve: $('optPause').checked ? (recipe, st) => askGate(`Plan ready (${recipe.mode.toUpperCase()}): ${st.goals.map((x) => x.label).join(' + ')} on ${st.label(recipe.segChannel)} (${recipe.seg.method}, diam ${recipe.seg.diam} px) across ${st.fields.length} fields. Proceed?`, false) : null
    });
    app.orch = orch;

    try {
      const mergedMap = buildPlateMap(dataset.plateMap || app.plateMapOverride || {});
      const names = Object.assign({}, dataset.channelNames || {}, parseChannelNames($('optNames').value));
      const deconvStrength = $('optDeconv').value;
      const st = await orch.run({
        entries: dataset.entries,
        xml: dataset.xml || null,
        goal: $('goalInput').value.trim() || dataset.goal || '',
        location: $('locInput').value.trim() || dataset.title || 'Selected files',
        plateMap: mergedMap,
        concUnit: dataset.concUnit || 'µM',
        channelNames: names,
        diameter: $('optDiam').value ? Number($('optDiam').value) : null,
        depth: $('optDepth').value,
        zStep: $('optZStep').value ? Number($('optZStep').value) : null,
        pixelSize: $('optPixel').value ? Number($('optPixel').value) : null,
        deconv: deconvStrength ? { strength: deconvStrength, spots: $('optDeconvSpots').checked } : null,
        useFlatField: $('optFlatField').checked,
        denoise: $('optDenoise').checked,
        unmix: $('optUnmix').checked,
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
      setProgress(100, `Done: ${st.wells.length} wells, ${st.fields.length} fields (${st.qcStats.passedN} passed QC; ${st.reviewQueue.length} in review queue).`);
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
    li.innerHTML = `<span class="trace-agent">[${esc(e.agent)}]</span>${e.tone === 'warn' ? '<span class="badge warn" style="margin-right:6px">Flag</span>' : ''}${esc(e.text)}${e.evidence ? `<small>${esc(e.evidence)}</small>` : ''}`;
    $('traceList').appendChild(li);
  }

  async function runDemo(id) {
    if (!id) return;
    clearError();
    $('welcomePanel').hidden = true;
    setProgress(2, `Generating realistic 16-bit TIFF ${id} benchmark plate…`);
    const d = await PP.demo.dataset(id, (p) => setProgress(2 + p * 8, `Generating 16-bit TIFFs (${Math.round(p * 100)}%)…`));
    $('locInput').value = d.title;
    $('goalInput').value = d.goal;
    app.inputFiles = null;
    app.recipeOverride = null;
    await runAnalysis(d);
  }

  function renderAll() {
    if (!app.st) return;
    renderExec();
    renderPlateSelect();
    renderPlate();
    renderDomainCard();
    renderQuad();
    renderFindings();
    renderAdvisor();
    renderReviewLists();
    renderQA();
    renderDose();
    renderTable();
    renderPCA();
    renderAgents();
    renderCampaignTab();
    syncTuneControls();
    renderViewer();
  }

  function renderExec() {
    const st = app.st, s = st.summary, pm = s.zMetrics[s.primary];
    const prim = s.readouts.find((d) => d.id === s.primary);
    $('execHeadline').textContent = s.headline;
    $('execMeta').textContent = `${st.instrument} · ${st.format.name} · Mode: ${st.recipe.mode.toUpperCase()} · ${st.wells.length} wells, ${st.fields.length} fields · Primary: ${prim.label}`;
    $('auditBadge').textContent = st.audit ? `FAIR SHA-256: ${st.audit.datasetSha256.slice(0, 12)}` : 'FAIR Audit Ready';

    const skill = PP.autonomy ? PP.autonomy.findMatchingSkill(st) : null;
    if (skill) {
      $('skillBanner').hidden = false;
      $('skillBanner').textContent = `Saved Lab Skill matched: ${skill.name}`;
      $('btnLoadSkill').hidden = false;
    } else {
      $('skillBanner').hidden = true;
      $('btnLoadSkill').hidden = true;
    }

    const sa = $('subAnswers');
    if (s.subAnswers && s.subAnswers.length > 1) {
      sa.hidden = false;
      sa.innerHTML = s.subAnswers.map((a, i) => `<div class="sub-ans-card"><strong>Part ${i + 1} (${esc(a.topic)}):</strong>${esc(a.text)}</div>`).join('');
    } else {
      sa.hidden = true; sa.innerHTML = '';
    }

    const bestFit = s.fits.filter((f) => f.ok).sort((a, b) => a.ec50 - b.ec50)[0];
    const zp = pm.zPrime;
    const zpNote = !Number.isFinite(zp) ? 'Add ≥3 pos & neg ctrls' : zp >= 0.5 ? 'HTS-Ready (Excellent)' : zp >= 0 ? 'Marginal separation' : 'Poor separation';
    const topMetricVal = bestFit
      ? `${fmt(bestFit.ec50, 2)} ${esc(bestFit.concUnit)}`
      : s.synergy
        ? `${s.synergy.meanBliss > 0 ? '+' : ''}${s.synergy.meanBliss}`
        : s.woundSummary && s.woundSummary.length
          ? `${Math.max(...s.woundSummary.map((w) => w.closurePct))}%`
          : s.cellPainting
            ? `${s.cellPainting.matches.length} matched`
            : fmt(pm.negMed);
    const topMetricSub = bestFit
      ? `${esc(bestFit.compound)} (CI ${fmt(bestFit.ci[0], 2)}–${fmt(bestFit.ci[1], 2)})`
      : s.synergy
        ? `Bliss ${s.synergy.verdict}${s.loeweZip ? ` · ZIP ${s.loeweZip.meanZIP > 0 ? '+' : ''}${s.loeweZip.meanZIP}` : ''}`
        : s.woundSummary && s.woundSummary.length
          ? 'Peak Wound Closure %'
          : s.cellPainting
            ? 'Cell Painting MoA'
            : `Baseline median (${esc(prim.unit)})`;
    $('kpiStrip').innerHTML = `
      <div class="kpi ${Number.isFinite(zp) && zp < 0.5 ? 'warn' : ''}"><small>Assay Z&prime;</small><strong>${Number.isFinite(zp) ? zp.toFixed(2) : 'N/A'}</strong><span>${zpNote} · SSMD ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(1) : '—'}</span></div>
      <div class="kpi ${s.confoundedHits.length ? 'warn' : ''}"><small>Selective Active Hits</small><strong>${s.hits.length}</strong><span>${s.confoundedHits.length ? `${s.confoundedHits.length} cytotoxic confounder(s) flagged` : 'Zero cytotoxic confounders'}</span></div>
      <div class="kpi"><small>Top Potency / Key Metric</small><strong>${topMetricVal}</strong><span>${topMetricSub}</span></div>
      <div class="kpi ${st.qcStats.blurredN || st.reviewQueue.length ? 'warn' : ''}"><small>Fields Passing QC</small><strong>${st.qcStats.passedN} / ${st.fields.length}</strong><span>${st.qcStats.blurredN} blurred · ${st.reviewQueue.length} in review queue</span></div>
    `;
  }

  function renderAdvisor() {
    const recs = (app.st && app.st.summary && app.st.summary.recommendations) || [];
    $('advisorCard').hidden = recs.length === 0;
    $('advisorList').innerHTML = recs.map((r) => `<li><span class="badge info">${esc(r.category)}</span><div><strong>${esc(r.action)}</strong><small>${esc(r.rationale)}</small></div></li>`).join('');
  }

  function renderDomainCard() {
    const st = app.st, s = st.summary, R = st.recipe, card = $('domainCard'), body = $('domainCardBody');
    if (s.woundSummary && s.woundSummary.length) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Brightfield Scratch / Wound-Healing Closure & Migration';
      $('domainCardSub').textContent = `Label-free texture confluency tracked across ${st.times.length} frames`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Treatment</th><th class="n">Start→End Conf %</th><th class="n">Closure %</th><th class="n">Velocity (µm/fr)</th></tr></thead><tbody>${s.woundSummary.map((w) => `<tr class="clickable" data-well="${esc(w.well)}"><td><strong>${esc(w.well)}</strong></td><td>${esc(w.compound || '')}</td><td class="n">${w.startConfluencyPct}% → ${w.endConfluencyPct}%</td><td class="n"><strong>${w.closurePct}%</strong></td><td class="n">${w.velocityUmPerFrame}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (R.fret) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Sensitized FRET Efficiency & Ratiometric Biosensor';
      $('domainCardSub').textContent = `Donor ${st.label(R.fret.donorChannel)} → Acceptor ${st.label(R.fret.acceptorChannel)} (bleed-through corrected)`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Condition</th><th class="n">Sensitized FRET E_app</th><th class="n">Acceptor / Donor Ratio</th></tr></thead><tbody>${s.evalRows.filter((g) => g.used.length).map((g) => `<tr class="clickable" data-well="${esc(g.well)}"><td><strong>${esc(g.well)}</strong></td><td>${esc(g.info.compound || g.info.role)}</td><td class="n"><strong>${fmt(g.v['fret|meanFRET'], 3)}</strong></td><td class="n">${fmt(g.v['fret|meanRatio'], 3)}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (R.mode === '3d') {
      card.hidden = false;
      $('domainCardTitle').textContent = 'True 3D Volumetric Spheroids & 3D EDT Watershed Nuclei';
      $('domainCardSub').textContent = `Z-step ${R.zStep} µm · Use Z-Plane slider & XZ/YZ orthogonal views in Tab 2`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Treatment</th><th class="n">Half-Pen z½ (µm)</th><th class="n">3D Volume (µm³)</th><th class="n">Sphericity</th><th class="n">3D WS Nuclei</th></tr></thead><tbody>${s.evalRows.filter((g) => g.used.length).map((g) => `<tr class="clickable" data-well="${esc(g.well)}"><td><strong>${esc(g.well)}</strong></td><td>${esc(g.info.compound || g.info.role)}</td><td class="n"><strong>${fmt(g.v['sph|halfPenDepthUm'], 1)}</strong></td><td class="n">${fmt(g.v['sph|volumeUm3'], 0)}</td><td class="n">${fmt(g.v['sph|sphericity3D'], 2)}</td><td class="n">${fmt(g.v['sph|nuc3DWatershed'], 0)}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (s.synergy) {
      card.hidden = false;
      const lz = s.loeweZip;
      const lzByWell = new Map(lz ? lz.pairs.map((p) => [p.well, p]) : []);
      $('domainCardTitle').textContent = `Drug Combination Synergy — ${s.synergy.drugA} + ${s.synergy.drugB}`;
      $('domainCardSub').textContent = `${s.synergy.verdict} (Bliss ${s.synergy.meanBliss}, HSA ${s.synergy.meanHSA}${lz ? `, ZIP ${lz.meanZIP > 0 ? '+' : ''}${lz.meanZIP}, Loewe CI ${lz.meanLoeweCI}` : ''})`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th class="n">${esc(s.synergy.drugA)}</th><th class="n">${esc(s.synergy.drugB)}</th><th class="n">Observed</th><th class="n">Bliss Excess</th><th class="n">HSA Excess</th>${lz ? '<th class="n">ZIP Δ</th><th class="n">Loewe CI</th>' : ''}</tr></thead><tbody>${s.synergy.pairs.map((p) => {
        const lp = lzByWell.get(p.well);
        return `<tr class="clickable" data-well="${esc(p.well)}"><td><strong>${esc(p.well)}</strong></td><td class="n">${p.concA}</td><td class="n">${p.concB}</td><td class="n">${p.obs}</td><td class="n"><strong>${p.blissExcess > 0 ? '+' : ''}${p.blissExcess}</strong></td><td class="n">${p.hsaExcess > 0 ? '+' : ''}${p.hsaExcess}</td>${lz ? `<td class="n">${lp ? (lp.zipDelta > 0 ? '+' : '') + lp.zipDelta : '—'}</td><td class="n">${lp ? lp.loeweCI : '—'}</td>` : ''}</tr>`;
      }).join('')}</tbody></table></div>`;
    } else if (s.cellPainting) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Cell Painting Mechanism-of-Action Matching';
      $('domainCardSub').textContent = `References: ${s.cellPainting.referenceClasses.join(', ')}`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Blinded Compound</th><th>Matched MoA</th><th class="n">Cosine r</th><th class="n">Margin</th><th>Runner-up</th></tr></thead><tbody>${s.cellPainting.matches.map((m) => `<tr class="clickable" data-well="${esc(m.well)}"><td><strong>${esc(m.well)}</strong></td><td>${esc(m.compound)}</td><td><span class="badge ok">${esc(m.matchedMoa)}</span></td><td class="n">${m.similarity}</td><td class="n">${m.margin}</td><td>${esc(m.runnerUp)}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (R.neurite) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Neurite Outgrowth, Sholl Branching & Synapses';
      $('domainCardSub').textContent = `Filament: ${st.label(R.neurite.filChannel)}${R.neurite.synChannel ? ` · Synapses: ${st.label(R.neurite.synChannel)}` : ''}`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Treatment</th><th class="n">Length / Neuron (µm)</th><th class="n">Sholl Peak</th><th class="n">Synapses / 100 µm</th></tr></thead><tbody>${s.evalRows.filter((g) => g.used.length).map((g) => `<tr class="clickable" data-well="${esc(g.well)}"><td><strong>${esc(g.well)}</strong></td><td>${esc(g.info.compound || g.info.role)}</td><td class="n"><strong>${fmt(g.v['neur|lengthPerNeuronUm'], 1)}</strong></td><td class="n">${fmt(g.v['neur|shollMax'], 0)}</td><td class="n">${fmt(g.v['neur|synPer100Um'], 2)}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (R.spatial) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Multiplexed Spatial Tissue Microenvironment';
      $('domainCardSub').textContent = 'Ripley L(r)−r clustering & CD8 Immune→Tumor infiltration';
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Arm</th><th class="n">Immune→Tumor (px)</th><th class="n">Ripley L(r)−r</th><th>Pattern</th></tr></thead><tbody>${s.evalRows.filter((g) => g.used.length).map((g) => { const sp = st.results.get(g.used[0].key).spatial || {}; return `<tr class="clickable" data-well="${esc(g.well)}"><td><strong>${esc(g.well)}</strong></td><td>${esc(g.info.compound || g.info.role)}</td><td class="n"><strong>${fmt(g.v['spat|immuneToTumorDistPx'], 1)}</strong></td><td class="n">${fmt(g.v['spat|ripleyLMinusR'], 1)}</td><td><span class="badge neutral">${esc(sp.spatialPattern || '—')}</span></td></tr>`; }).join('')}</tbody></table></div>`;
    } else if (R.superres) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Super-Resolution FRC Resolution QC & DBSCAN Nanoclusters';
      $('domainCardSub').textContent = `1/7 FRC threshold · Pixel size ${(R.pixelSize * 1000).toFixed(0)} nm`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Condition</th><th class="n">FRC Resolution (nm)</th><th class="n">DBSCAN Clusters</th><th class="n">Clustered %</th></tr></thead><tbody>${s.evalRows.filter((g) => g.used.length).map((g) => { const sr = st.results.get(g.used[0].key).superres || {}; return `<tr class="clickable" data-well="${esc(g.well)}"><td><strong>${esc(g.well)}</strong></td><td>${esc(g.info.compound || g.info.role)}</td><td class="n"><strong>${fmt(g.v['sr|resolutionNm'], 0)} nm</strong></td><td class="n">${fmt(g.v['sr|clusterCount'], 0)}</td><td class="n">${sr.clusteredPct ?? '—'}%</td></tr>`; }).join('')}</tbody></table></div>`;
    } else if (s.functional && s.functional.length) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Functional Microscopy Kinetics (FRAP & Ca²⁺ Oscillations)';
      $('domainCardSub').textContent = `Tracked across ${st.times.length} frames`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Condition</th><th class="n">FRAP Mobile Frac</th><th class="n">FRAP t½</th><th class="n">Ca²⁺ Spikes</th><th class="n">Spike Freq</th></tr></thead><tbody>${s.functional.map((fn) => `<tr class="clickable" data-well="${esc(fn.well)}"><td><strong>${esc(fn.well)}</strong></td><td>${esc(fn.info.compound || fn.info.role || '')}</td><td class="n">${fn.frap && fn.frap.ok ? (fn.frap.mobileFraction * 100).toFixed(0) + '%' : '—'}</td><td class="n">${fn.frap && fn.frap.ok ? fn.frap.tHalf : '—'}</td><td class="n"><strong>${fn.spikes.spikeCount}</strong></td><td class="n">${fn.spikes.frequency}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (s.cellCycle) {
      card.hidden = false;
      $('domainCardTitle').textContent = '4-Phase Cell Cycle & Single-Cell Responders';
      $('domainCardSub').textContent = `2N peak ${s.cellCycle.peak2N}${s.cellCycle.eduCh ? ' · EdU S-phase' : ''}${s.cellCycle.ph3Ch ? ' · pH3 M-phase' : ''}`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Compound</th><th class="n">G1 %</th><th class="n">S %</th><th class="n">G2 %</th><th class="n">M %</th>${s.responders ? '<th class="n">Responders %</th>' : ''}</tr></thead><tbody>${s.evalRows.filter((g) => s.cellCycle.byWell[g.key]).map((g) => { const c = s.cellCycle.byWell[g.key], rp = s.responders && s.responders.byWell[g.key]; return `<tr class="clickable" data-well="${esc(g.well)}"><td><strong>${esc(g.well)}</strong></td><td>${esc(g.info.compound || g.info.role)}</td><td class="n">${c.g1}%</td><td class="n">${c.s}%</td><td class="n">${c.g2}%</td><td class="n">${c.m}%</td>${s.responders ? `<td class="n"><strong>${rp ? rp.pct + '%' : '—'}</strong></td>` : ''}</tr>`; }).join('')}</tbody></table></div>`;
    } else if (s.uptakeKinetics && s.uptakeKinetics.length) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'ADC Internalization Uptake Kinetics';
      $('domainCardSub').textContent = 'First-order exponential fit (relative half-time in frames)';
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Treatment Arm</th><th>Fit</th><th class="n">t½ (frames)</th><th class="n">Plateau</th><th class="n">R²</th></tr></thead><tbody>${s.uptakeKinetics.map((k) => `<tr><td><strong>${esc(k.arm)}</strong></td><td><span class="badge ${k.ok ? 'ok' : 'neutral'}">${k.ok ? 'Fitted' : esc(k.reason)}</span></td><td class="n">${k.ok ? k.tHalf : '—'}</td><td class="n">${k.ok ? (k.plateau * 100).toFixed(0) + '%' : '—'}</td><td class="n">${Number.isFinite(k.r2) ? k.r2 : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (s.fate && s.fate.length) {
      card.hidden = false;
      $('domainCardTitle').textContent = '4D Live-Cell Lineage, Divisions & Migration Tracking';
      $('domainCardSub').textContent = 'LAP linking with 1-frame gap closing, lineage trees, speed & persistence';
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Compound</th><th class="n">Start→End</th><th class="n">Divided %</th><th class="n">Died %</th><th class="n">Speed (µm/fr)</th><th class="n">Persistence</th></tr></thead><tbody>${s.fate.map((f) => `<tr class="clickable" data-well="${esc(f.well)}"><td><strong>${esc(f.well)}</strong></td><td>${esc(f.info.compound || f.info.role || '')}</td><td class="n">${f.initialCells}→${f.finalCells}</td><td class="n">${f.divisionPct}%</td><td class="n">${f.deathPct}%</td><td class="n">${f.meanSpeedUmPerFrame ?? '—'}</td><td class="n">${f.meanPersistence ?? '—'}</td></tr>`).join('')}</tbody></table></div>`;
    } else if (s.organoidGrowth && s.organoidGrowth.length) {
      card.hidden = false;
      $('domainCardTitle').textContent = 'Brightfield Organoid Longitudinal Growth';
      $('domainCardSub').textContent = `Tracked across ${st.times.length} time points`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th>Compound</th><th class="n">Start Area</th><th class="n">End Area</th><th class="n">Fold Growth</th><th class="n">%/Frame</th></tr></thead><tbody>${s.organoidGrowth.map((o) => `<tr class="clickable" data-well="${esc(o.well)}"><td><strong>${esc(o.well)}</strong></td><td>${esc(o.compound || '')}</td><td class="n">${o.startArea}</td><td class="n">${o.endArea}</td><td class="n"><strong>${o.fold}×</strong></td><td class="n">${o.pctPerFrame > 0 ? '+' : ''}${o.pctPerFrame}%</td></tr>`).join('')}</tbody></table></div>`;
    } else {
      card.hidden = true; body.innerHTML = '';
    }
    body.querySelectorAll('tr[data-well]').forEach((tr) => { tr.onclick = () => jumpToWell(tr.dataset.well); });
  }

  function renderPlateSelect() {
    const sel = $('plateReadout'), prev = sel.value;
    sel.innerHTML = app.st.summary.readouts.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
    sel.value = app.st.summary.readouts.some((d) => d.id === prev) ? prev : app.st.summary.primary;
  }

  function renderPlate() {
    const st = app.st, s = st.summary, fmtP = st.format;
    const ro = $('plateReadout').value || s.primary;
    const byWell = new Map((s.evalRows || s.rows).map((g) => [g.well, g]));
    const activeWell = (st.fields[app.fieldIdx] || {}).well;
    const grid = document.createElement('div');
    grid.className = 'plate-grid';
    grid.style.gridTemplateColumns = `24px repeat(${fmtP.cols}, minmax(0, 1fr))`;
    grid.appendChild(document.createElement('span'));
    for (let c = 1; c <= fmtP.cols; c++) { const h = document.createElement('span'); h.className = 'plate-hdr'; h.textContent = c; grid.appendChild(h); }
    for (let r = 0; r < fmtP.rows; r++) {
      const rl = PP.layout.ROWS[r];
      const rh = document.createElement('span'); rh.className = 'plate-hdr'; rh.textContent = rl; grid.appendChild(rh);
      for (let c = 1; c <= fmtP.cols; c++) {
        const well = rl + String(c).padStart(2, '0'), g = byWell.get(well);
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'plate-well';
        if (!g) { btn.disabled = true; btn.style.background = '#fbf4f8'; }
        else {
          const cls = s.hitClasses[g.key];
          if (!g.used.length) btn.classList.add('off');
          else btn.style.background = PP.charts.divergingColor((g.z[ro] || 0) / 5);
          if (g.info.role === 'neg') btn.classList.add('neg');
          if (g.info.role === 'pos') btn.classList.add('pos');
          if (cls === 'cytotoxic-hit' || cls === 'toxic-only') btn.classList.add('toxic');
          if (well === activeWell) btn.classList.add('sel');
          btn.dataset.tip = `${well}${g.info.compound ? ' · ' + g.info.compound : ''}${g.info.conc !== null ? ' (' + g.info.conc + ' ' + st.concUnit + ')' : ''}\n${ro}: ${fmt(g.v[ro])} (z=${fmt(g.z[ro])})\nObjects: ${Math.round(g.v.count || 0)} · ${cls}`;
          btn.onclick = () => jumpToWell(well);
        }
        grid.appendChild(btn);
      }
    }
    $('plateGrid').innerHTML = ''; $('plateGrid').appendChild(grid);
  }

  function renderQuad() {
    $('quadChart').innerHTML = PP.charts.quadrantSVG(app.st, true);
    $('quadChart').querySelectorAll('[data-well]').forEach((el) => { el.onclick = () => jumpToWell(el.dataset.well); });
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

  function renderReviewLists() {
    const st = app.st, q = st.reviewQueue || [];
    const pending = q.filter((x) => x.verdict === 'pending').length;
    $('overviewReviewCard').hidden = q.length === 0;
    $('reviewCountLabel').textContent = `${pending} pending of ${q.length}`;
    const makeItems = (list) => list.length ? list.map((item) => `<li>
      <div><strong>${esc(item.well)} · Field ${item.field}${item.t > 1 ? ` · T${item.t}` : ''}</strong> <span class="badge ${item.verdict === 'approved' ? 'ok' : item.verdict === 'excluded' ? 'bad' : 'warn'}">${esc(item.verdict)}</span>
      <small>Reasons: ${esc(item.reasons.join(', '))} (uncertainty ${item.uncertainty})</small></div>
      <div class="inline-controls">
        <button type="button" class="sm" data-rjump="${esc(item.key)}">Inspect</button>
        <button type="button" class="sm" data-rverd="approved" data-rkey="${esc(item.key)}">Approve</button>
        <button type="button" class="sm danger" data-rverd="excluded" data-rkey="${esc(item.key)}">Exclude</button>
      </div>
    </li>`).join('') : '<li style="background:#fff">No doubtful fields flagged by the Critic agent.</li>';
    $('overviewReviewList').innerHTML = makeItems(q.slice(0, 5));
    $('fullReviewList').innerHTML = makeItems(q);
    document.querySelectorAll('[data-rjump]').forEach((b) => {
      b.onclick = () => {
        const idx = st.fields.findIndex((f) => f.key === b.dataset.rjump);
        if (idx >= 0) { app.fieldIdx = idx; switchTab('viewer'); renderPlate(); }
      };
    });
    document.querySelectorAll('[data-rverd]').forEach((b) => {
      b.onclick = () => {
        st.verdicts[b.dataset.rkey] = b.dataset.rverd;
        app.orch.log('Human', `Recorded review verdict "${b.dataset.rverd}" for ${b.dataset.rkey}.`);
        app.orch.conclude(st);
        renderAll();
      };
    });
  }

  function renderQA() {
    $('qaMode').textContent = app.model && $('optLLM').checked ? `Powered by ${app.model.name} (summary only)` : 'Grounded Q&A + live Welch t-test comparisons';
    if (!$('qaLog').children.length) {
      const d = document.createElement('div'); d.className = 'qa-item';
      d.textContent = app.orch.answer(app.st, 'executive summary');
      $('qaLog').appendChild(d);
    }
  }

  function renderDose() {
    const fits = app.st.summary.fits;
    if (!fits.length) { $('doseGrid').innerHTML = '<p>No single-agent concentration series (≥5 doses) found in plate map.</p>'; return; }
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
    let rows = (s.evalRows || s.rows).filter((g) => !q || `${g.well} ${g.info.compound} ${g.info.role} ${s.hitClasses[g.key]}`.toLowerCase().includes(q));
    rows.sort((a, b) => {
      const val = (g) => app.sortCol === 'well' ? g.well : app.sortCol === 'compound' ? (g.info.compound || '') : app.sortCol === 'val' ? (g.v[prim] ?? -Infinity) : app.sortCol === 'q' ? (g.q[prim] ?? 1) : app.sortCol === 'cells' ? (g.v.count ?? 0) : Math.abs(g.z[prim] || 0);
      const av = val(a), bv = val(b);
      return (typeof av === 'string' ? av.localeCompare(bv) : av - bv) * app.sortDir;
    });
    const badgeCls = (c) => c === 'selective' ? 'ok' : c === 'cytotoxic-hit' ? 'warn' : c === 'toxic-only' ? 'bad' : 'neutral';
    const th = (id, lbl, cls = '') => `<th class="${cls}" data-sort="${id}">${lbl}${app.sortCol === id ? (app.sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    $('wellsTable').innerHTML = `<thead><tr>${th('well', 'Well')}${th('compound', 'Compound')}<th>Dose</th><th>Class</th>${th('val', esc(primObj.label), 'n')}${th('z', 'Robust z', 'n')}${th('q', 'FDR q', 'n')}${th('cells', 'Objects', 'n')}</tr></thead>
      <tbody>${rows.map((g) => `<tr class="clickable" data-well="${esc(g.well)}">
        <td><strong>${esc(g.well)}</strong>${g.isEdge ? ' <small>(E)</small>' : ''}</td>
        <td>${esc(g.info.compound || g.info.role)}</td>
        <td class="n">${g.info.conc !== null ? esc(g.info.conc + ' ' + st.concUnit) : '—'}</td>
        <td><span class="badge ${badgeCls(s.hitClasses[g.key])}">${esc(s.hitClasses[g.key])}</span></td>
        <td class="n">${fmt(g.v[prim])}</td>
        <td class="n">${fmt(g.z[prim])}</td>
        <td class="n">${Number.isFinite(g.q[prim]) ? g.q[prim].toExponential(1) : '—'}</td>
        <td class="n">${Math.round(g.v.count || 0)}</td>
      </tr>`).join('')}</tbody>`;
    $('wellsTable').querySelectorAll('th[data-sort]').forEach((h) => {
      h.onclick = () => { if (app.sortCol === h.dataset.sort) app.sortDir *= -1; else { app.sortCol = h.dataset.sort; app.sortDir = -1; } renderTable(); };
    });
    $('wellsTable').querySelectorAll('tr[data-well]').forEach((tr) => { tr.onclick = () => jumpToWell(tr.dataset.well); });
  }

  function renderPCA() {
    $('pcaChart').innerHTML = PP.charts.pcaSVG(app.st);
    $('pcaChart').querySelectorAll('[data-well]').forEach((el) => { el.onclick = () => jumpToWell(el.dataset.well); });
    $('loadingsChart').innerHTML = PP.charts.loadingsSVG(app.st.summary.pca);

    // Broad Institute Grit Score & Mahalanobis Distance table
    const gr = app.st.summary.gritScores;
    if (gr && gr.perturbations && gr.perturbations.length) {
      $('gritTableBox').innerHTML = `<div class="table-scroll"><table><thead><tr><th>Perturbation</th><th class="n">Wells</th><th class="n">Grit Score</th><th class="n">Mahalanobis</th><th>Activity</th></tr></thead><tbody>${gr.perturbations.slice(0, 14).map((p) => `<tr><td><strong>${esc(p.compound)}</strong></td><td class="n">${p.nWells}</td><td class="n"><strong>${p.grit}</strong></td><td class="n">${p.mahalanobis}</td><td><span class="badge ${p.active ? 'ok' : 'neutral'}">${p.active ? 'Reproducible Hit' : 'Baseline'}</span></td></tr>`).join('')}</tbody></table></div>`;
    } else {
      $('gritTableBox').innerHTML = '<small>Grit &amp; Mahalanobis profiling requires ≥4 valid wells and ≥2 numeric features.</small>';
    }

    // Single-cell 2D embedding for interactive lasso gating
    app.scEmbed = PP.phenoai ? PP.phenoai.embedSingleCells(app.st, 800) : null;
    drawSingleCellEmbed();
  }

  function drawSingleCellEmbed() {
    const cv = $('scEmbedCanvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height, pad = 26;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#e5dce2';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);
    ctx.beginPath();
    ctx.moveTo(W / 2, pad); ctx.lineTo(W / 2, H - pad);
    ctx.moveTo(pad, H / 2); ctx.lineTo(W - pad, H / 2);
    ctx.stroke();

    const emb = app.scEmbed;
    if (!emb || !emb.points.length) {
      ctx.fillStyle = '#6b7280';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Single-cell embedding available on 2D multi-feature cellular assays.', W / 2, H / 2);
      return;
    }

    const toX = (x) => pad + ((x + 1) / 2) * (W - pad * 2);
    const toY = (y) => pad + ((1 - y) / 2) * (H - pad * 2);
    const gatedSet = new Set(app.gatedCells.map((c) => `${c.fieldKey}:${c.cellIdx}`));

    for (const pt of emb.points) {
      const px = toX(pt.x), py = toY(pt.y);
      const isGated = gatedSet.has(`${pt.fieldKey}:${pt.cellIdx}`);
      ctx.beginPath();
      ctx.arc(px, py, isGated ? 3.8 : 2.6, 0, Math.PI * 2);
      ctx.fillStyle = isGated ? '#8a0051' : pt.role === 'neg' ? '#efab00' : pt.role === 'pos' ? '#8a0051' : '#3b82f6';
      ctx.globalAlpha = app.gatedCells.length && !isGated ? 0.28 : 0.82;
      ctx.fill();
      if (isGated) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    if (app.lassoRect) {
      const r = app.lassoRect;
      const x0 = toX(Math.min(r.x0, r.x1)), x1 = toX(Math.max(r.x0, r.x1));
      const y0 = toY(Math.max(r.y0, r.y1)), y1 = toY(Math.min(r.y0, r.y1));
      ctx.fillStyle = 'rgba(239,171,0,0.16)';
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = '#8a0051';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }

    const pc1Pct = (emb.varExplained && Number.isFinite(emb.varExplained[0])) ? (emb.varExplained[0] * 100).toFixed(0) : '0';
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`PC1 (${pc1Pct}%) · ${emb.points.length} cells`, pad, 16);
    ctx.textAlign = 'right';
    ctx.fillText('Gold = Neg · Mulberry = Pos / Gated · Blue = Sample', W - pad, 16);
  }

  function renderAgents() {
    const st = app.st, qs = st.qcStats, edge = st.summary.edgeTest;
    $('tourChart').innerHTML = PP.charts.tournamentSVG(st.tournament);
    $('qcSummaryBox').innerHTML = `<div class="kv-grid" style="grid-template-columns:1fr;gap:6px">
      <div><span>Analysis Mode</span><strong>${st.recipe.mode.toUpperCase()}${st.recipe.mode === '3d' ? ` (z-step ${st.recipe.zStep} µm)` : ''}${st.recipe.rfModel ? ' · Custom Pixel RF' : ''}</strong></div>
      <div><span>Focus QC Median / Excluded</span><strong>${qs.medFocus.toFixed(3)} (${qs.blurredN} blurred, ${qs.damagedN} damaged)</strong></div>
      <div><span>Adaptive Self-Healing Rescues</span><strong>${qs.rescuedN}</strong></div>
      <div><span>Optics Processing</span><strong>${st.vignettingDetected ? 'Vignetting' : 'Uniform'} · ${st.recipe.useFlatField ? 'Flat-Field' : 'Raw'}${st.recipe.denoise ? ' · Denoised' : ''}${st.recipe.unmixMatrix ? ' · Unmixed' : ''}</strong></div>
      <div><span>Positional Edge Effect Test</span><strong>${edge.tested ? (edge.flagged ? `FLAGGED (p=${edge.pValue})` : `Clean (p=${edge.pValue})`) : 'Too few wells'}</strong></div>
    </div>`;
    const ab = st.critiqueAB || [];
    $('critiqueABBox').innerHTML = ab.length
      ? `<div style="font-weight:800;font-size:12.5px;margin-bottom:6px">Closed-Loop Self-Critique A/B Log</div>` +
        ab.map((c) => `<div class="ab-item"><strong>${c.adopted ? 'ADOPTED' : 'DIAGNOSED'}:</strong> ${esc(c.diagnosis)}<br>${esc(c.hypothesis)} (${c.beforeScore} → ${c.afterScore})</div>`).join('')
      : '';
  }

  function renderCampaignTab() {
    const st = app.st;
    if (!st) return;
    const optsHtml = st.wells.map((w) => {
      const info = st.plateMap[w] || {};
      const lbl = `${w}${info.compound ? ' · ' + info.compound : ''}${info.conc !== null && info.conc !== undefined ? ' (' + info.conc + st.concUnit + ')' : ''}${info.role && info.role !== 'sample' ? ' [' + info.role + ']' : ''}`;
      return `<option value="${esc(w)}">${esc(lbl)}</option>`;
    }).join('');
    const selA = $('compWellA'), selB = $('compWellB');
    const prevA = selA.value, prevB = selB.value;
    selA.innerHTML = optsHtml;
    selB.innerHTML = optsHtml;
    const negW = st.wells.find((w) => (st.plateMap[w] || {}).role === 'neg') || st.wells[0];
    const hitW = (st.summary.hits[0] && st.summary.hits[0].split('|')[1]) || st.wells.find((w) => (st.plateMap[w] || {}).role === 'pos') || st.wells[st.wells.length - 1];
    selA.value = st.wells.includes(prevA) ? prevA : negW;
    selB.value = st.wells.includes(prevB) ? prevB : hitW;

    const hasWebGPU = typeof navigator !== 'undefined' && !!navigator.gpu;
    const br = app.bridgeBackends;
    const brTxt = br
      ? Object.entries(br).map(([k, v]) => `${k}: ${v.available ? 'Ready' : 'Not installed'}`).join(' · ')
      : 'Local bridge.py not connected (browser CPU/Worker engine active; start bridge.py for Cellpose/StarDist/.nd2/.czi/.lif)';
    $('webgpuStatus').innerHTML = `<strong>Compute &amp; Backend Status:</strong> Browser WebGPU: <span class="badge ${hasWebGPU ? 'ok' : 'neutral'}">${hasWebGPU ? 'Available' : 'CPU Fallback'}</span> &middot; ${esc(brTxt)}`;
  }

  function switchTab(name) {
    stopPlayback();
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
    if (name === 'viewer' && app.st) renderViewer();
    if (name === 'pca' && app.st) drawSingleCellEmbed();
    if (name === 'campaign' && app.st) renderCampaignTab();
  }

  function jumpToWell(well) {
    const idx = app.st.fields.findIndex((f) => f.well === well);
    if (idx >= 0) { app.fieldIdx = idx; app.zSlice = -1; switchTab('viewer'); renderPlate(); }
  }

  function syncTuneControls() {
    if (!app.st) return;
    const s = app.st.recipe.seg;
    $('tuneMethod').value = s.method;
    $('tuneDiam').value = s.diam; $('tuneDiamVal').textContent = s.diam;
    $('tuneScale').value = s.scale; $('tuneScaleVal').textContent = Number(s.scale).toFixed(2);
    $('tuneSplit').value = s.split; $('tuneSplitVal').textContent = Number(s.split).toFixed(2);
  }

  function setClickMode(mode) {
    app.clickMode = mode;
    const map = {
      inspect: 'modeInspect',
      missed: 'modeMissed',
      fp: 'modeFP',
      paintFG: 'modePaintFG',
      prompt: 'modePrompt',
      obj0: 'modeObj0',
      obj1: 'modeObj1',
      obj2: 'modeObj2'
    };
    for (const [m, id] of Object.entries(map)) {
      const el = $(id);
      if (el) el.classList.toggle('active-tool', mode === m);
    }
  }

  function updateLearnCount() {
    const marks = app.corrections.missed.length + app.corrections.falsePos.length;
    const strokes = app.rfStrokes.length;
    const objs = app.objSamples.length;
    $('learnCount').textContent = `${marks} marks · ${strokes} pixel strokes · ${objs} object labels`;
  }

  async function ensureFieldLoaded(f, recipeOverride) {
    const key = f.key;
    let entry = app.fieldCache.get(key);
    if (!entry) {
      const keepZ = app.st.recipe.mode === '3d' || (app.st.zMax || 1) > 1;
      const loaded = await PP.measure.handle({ type: 'load', field: f, keepZ });
      entry = { images: loaded.images, zStacks: loaded.zStacks, width: loaded.width, height: loaded.height };
      app.fieldCache.set(key, entry);
    }
    if (recipeOverride || !entry.res) {
      const rec = recipeOverride || app.st.recipe;
      entry.res = PP.measure.extractField(entry.images, entry.width, entry.height, rec, rec.useFlatField ? app.st.flatFields : null, entry.zStacks);
    }
    return entry;
  }

  function drawOrthoViews(entry) {
    const st = app.st;
    const zStack = entry.zStacks && entry.zStacks[st.recipe.segChannel];
    if (!zStack || zStack.length < 2) return;
    const nZ = zStack.length, w = entry.width, h = entry.height;
    const midY = Math.floor(h / 2), midX = Math.floor(w / 2);
    const midPlane = zStack[Math.floor(nZ / 2)];
    const lo = PP.vision.percentile(midPlane, 0.03);
    const hi = Math.max(lo + 40, PP.vision.percentile(midPlane, 0.995));
    const span = hi - lo;

    const renderCut = (canvas, len, sampleFn) => {
      canvas.width = len;
      canvas.height = Math.max(42, nZ * 7);
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(canvas.width, canvas.height);
      const bandH = canvas.height / nZ;
      for (let py = 0; py < canvas.height; py++) {
        const z = Math.min(nZ - 1, Math.floor(py / bandH));
        for (let px = 0; px < len; px++) {
          const val = Math.max(0, Math.min(1, (sampleFn(z, px) - lo) / span));
          const off = (py * len + px) * 4;
          img.data[off] = Math.min(255, val * 165);
          img.data[off + 1] = Math.min(255, val * 220);
          img.data[off + 2] = Math.min(255, val * 255);
          img.data[off + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      if (app.zSlice >= 0) {
        const yLine = (app.zSlice + 0.5) * bandH;
        ctx.strokeStyle = '#efab00';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(0, yLine); ctx.lineTo(canvas.width, yLine); ctx.stroke();
      }
    };

    renderCut($('orthoXZ'), w, (z, x) => zStack[z][midY * w + x]);
    renderCut($('orthoYZ'), h, (z, y) => zStack[z][y * w + midX]);
  }

  async function renderViewer() {
    const st = app.st;
    if (!st || !st.fields.length) return;
    $('cellPickLabel').textContent = 'Click any cell on the image';
    $('cellMetrics').innerHTML = '<div><span>Status</span><strong>Select a cell</strong></div>';
    const cc = $('cellCrop'); cc.getContext('2d').fillStyle = '#000'; cc.getContext('2d').fillRect(0, 0, cc.width, cc.height);
    const f = st.fields[app.fieldIdx];
    const g = (st.summary.evalRows || st.summary.rows).find((r) => r.well === f.well);
    const qc = st.qc[f.key];
    $('viewerTitle').textContent = `${f.well} · Field ${f.field}${f.t > 1 ? ` · T${f.t}` : ''}${g && g.info.compound ? ' · ' + g.info.compound + (g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : '') : ''} — ${qc.fail ? 'QC EXCLUDED (' + qc.flags.join(', ') + ')' : qc.count + ' objects'}`;

    const entry = await ensureFieldLoaded(f);
    const cv = $('viewerCanvas');
    cv.width = entry.width; cv.height = entry.height;
    cv.style.width = `${app.zoom * 100}%`;
    const ctx = cv.getContext('2d');

    // Configure 3D Z-Slice & Orthogonal XZ/YZ bar
    const zStack = entry.zStacks && entry.zStacks[st.recipe.segChannel];
    const hasZ = !!(zStack && zStack.length > 1);
    $('zBar').hidden = !hasZ;
    if (hasZ) {
      const nZ = zStack.length;
      if (app.zSlice >= nZ) app.zSlice = -1;
      $('zSliceSlider').max = String(nZ - 1);
      $('zSliceSlider').value = String(app.zSlice);
      $('zSliceVal').textContent = app.zSlice < 0 ? `MIP (${nZ} Z)` : `Z${app.zSlice + 1}/${nZ} (${(app.zSlice * (st.recipe.zStep || 1)).toFixed(1)} µm)`;
      drawOrthoViews(entry);
    }

    // Configure 4D Time-Lapse scrubber bar
    const wellFrames = st.fields.filter((ff) => ff.well === f.well && ff.field === f.field).sort((a, b) => a.t - b.t);
    const hasT = st.times.length > 1 && wellFrames.length > 1;
    $('tBar').hidden = !hasT;
    if (hasT) {
      const ti = Math.max(0, wellFrames.findIndex((ff) => ff.key === f.key));
      $('tSlider').max = String(wellFrames.length - 1);
      $('tSlider').value = String(ti);
      $('tSliderVal').textContent = `T${f.t} (${ti + 1}/${wellFrames.length})`;
    }

    $('channelStrip').innerHTML = st.channels.map((c, i) => {
      const lut = LUTS[i % LUTS.length];
      return `<label class="ch-chip"><input type="checkbox" data-ch="${esc(c)}" ${app.chVis[c] ? 'checked' : ''}><i class="lut-dot" style="background:${lut.hex}"></i>${esc(st.label(c))}</label>`;
    }).join('');
    $('channelStrip').querySelectorAll('input[data-ch]').forEach((cb) => {
      cb.onchange = () => { app.chVis[cb.dataset.ch] = cb.checked; drawComposite(ctx, entry); };
    });

    app.currentEntry = entry;
    drawComposite(ctx, entry);
    renderWellHist(f);
  }

  function drawComposite(ctx, entry) {
    const st = app.st;
    const f = st.fields[app.fieldIdx];
    const { width: w, height: h, images, res, zStacks } = entry;
    const imgData = ctx.createImageData(w, h);
    const px = imgData.data;
    const splitX = app.splitRaw ? Math.floor(w / 2) : -1;
    const isBF = st.recipe.mode === 'brightfield' || st.recipe.mode === 'wound';
    const useDepthMIP = !!(zStacks && zStacks[st.recipe.segChannel] && zStacks[st.recipe.segChannel].length > 1 && app.zSlice < 0 && $('optDepthMIP').checked);

    const activePlane = (c) => (zStacks && zStacks[c] && app.zSlice >= 0 && app.zSlice < zStacks[c].length) ? zStacks[c][app.zSlice] : images[c];

    if (useDepthMIP) {
      const stack = zStacks[st.recipe.segChannel];
      const nZ = stack.length;
      const lo = PP.vision.percentile(images[st.recipe.segChannel], 0.04);
      const hi = Math.max(lo + 50, PP.vision.percentile(images[st.recipe.segChannel], 0.996));
      const span = hi - lo;
      for (let i = 0; i < w * h; i++) {
        let bestV = -1, bestZ = 0;
        for (let z = 0; z < nZ; z++) {
          if (stack[z][i] > bestV) { bestV = stack[z][i]; bestZ = z; }
        }
        const amp = Math.max(0, Math.min(1, (bestV - lo) / span));
        const frac = nZ > 1 ? bestZ / (nZ - 1) : 0.5;
        // Shallow Gold -> Mid Mulberry -> Deep Cyan
        const r = frac < 0.5 ? 239 * (1 - frac * 2) + 180 * (frac * 2) : 180 * (1 - (frac - 0.5) * 2) + 40 * ((frac - 0.5) * 2);
        const g = frac < 0.5 ? 171 * (1 - frac * 2) + 30 * (frac * 2) : 30 * (1 - (frac - 0.5) * 2) + 210 * ((frac - 0.5) * 2);
        const b = frac < 0.5 ? 20 * (1 - frac * 2) + 140 * (frac * 2) : 140 * (1 - (frac - 0.5) * 2) + 255 * ((frac - 0.5) * 2);
        px[i * 4] = Math.min(255, r * amp);
        px[i * 4 + 1] = Math.min(255, g * amp);
        px[i * 4 + 2] = Math.min(255, b * amp);
        px[i * 4 + 3] = 255;
      }
    } else {
      const stretches = {};
      for (const c of st.channels) {
        const im = activePlane(c);
        const lo = PP.vision.percentile(im, 0.03);
        const hi = Math.max(lo + 50, PP.vision.percentile(im, 0.996));
        stretches[c] = { lo, span: hi - lo, im };
      }

      for (let i = 0; i < w * h; i++) {
        let r = 0, g = 0, b = 0;
        if (isBF) {
          const c0 = st.channels[0], { lo, span, im } = stretches[c0];
          const v = Math.max(0, Math.min(255, ((im[i] - lo) / span) * 255));
          r = g = b = v;
        } else {
          st.channels.forEach((c, ci) => {
            if (!app.chVis[c]) return;
            const { lo, span, im } = stretches[c];
            const v = Math.max(0, Math.min(1, (im[i] - lo) / span));
            const rgb = LUTS[ci % LUTS.length].rgb;
            r += v * rgb[0]; g += v * rgb[1]; b += v * rgb[2];
          });
        }
        px[i * 4] = Math.min(255, r); px[i * 4 + 1] = Math.min(255, g); px[i * 4 + 2] = Math.min(255, b); px[i * 4 + 3] = 255;
      }
    }

    const prim = st.summary.primary;
    const pIdx = res.cols.indexOf(prim);
    let pMax = 1;
    if (pIdx >= 0) for (let i = 0; i < res.n; i++) if (res.data[pIdx][i] > pMax) pMax = res.data[pIdx][i];
    const showNuc = $('ovNuclei').checked, showBody = $('ovBodies').checked, showHeat = $('ovHeat').checked && pIdx >= 0;

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        if (splitX >= 0 && x < splitX) continue;
        const p = row + x;
        const nid = res.labels[p], cid = res.cellLabels[p];
        if (showHeat && nid) {
          const val = Math.max(0, Math.min(1, res.data[pIdx][nid - 1] / pMax));
          px[p * 4] = Math.min(255, px[p * 4] * 0.4 + 239 * val * 0.8);
          px[p * 4 + 1] = Math.min(255, px[p * 4 + 1] * 0.4 + 171 * (1 - val) * 0.5);
          px[p * 4 + 2] = Math.min(255, px[p * 4 + 2] * 0.4 + 130 * val * 0.6);
        }
        if (app.promptMask && app.promptMask.length === w * h && app.promptMask[p] &&
          (!app.promptMask[p - 1] || !app.promptMask[p + 1] || !app.promptMask[p - w] || !app.promptMask[p + w])) {
          px[p * 4] = 0; px[p * 4 + 1] = 255; px[p * 4 + 2] = 255;
        } else if (showNuc && nid && (res.labels[p - 1] !== nid || res.labels[p + 1] !== nid || res.labels[p - w] !== nid || res.labels[p + w] !== nid)) {
          px[p * 4] = 255; px[p * 4 + 1] = 255; px[p * 4 + 2] = 255;
        } else if (showBody && cid && (res.cellLabels[p - 1] !== cid || res.cellLabels[p + 1] !== cid || res.cellLabels[p - w] !== cid || res.cellLabels[p + w] !== cid)) {
          px[p * 4] = 239; px[p * 4 + 1] = 171; px[p * 4 + 2] = 0;
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);

    // 4D Time-Lapse Lineage Track Tails across frames up to current timepoint
    if ($('ovTracks').checked && st.times.length > 1) {
      const seq = st.fields.filter((ff) => ff.well === f.well && ff.field === f.field && ff.t <= f.t).sort((a, b) => a.t - b.t);
      if (seq.length >= 2) {
        ctx.strokeStyle = 'rgba(239,171,0,0.85)';
        ctx.lineWidth = 1.4;
        for (let ti = 1; ti < seq.length; ti++) {
          const prevR = st.results.get(seq[ti - 1].key), curR = st.results.get(seq[ti].key);
          if (!prevR || !curR || !prevR.n || !curR.n) continue;
          const pix = prevR.cols.indexOf('cx'), piy = prevR.cols.indexOf('cy');
          const cix = curR.cols.indexOf('cx'), ciy = curR.cols.indexOf('cy');
          if (pix < 0 || cix < 0) continue;
          for (let j = 0; j < curR.n; j++) {
            const x1 = curR.data[cix][j], y1 = curR.data[ciy][j];
            if (splitX >= 0 && x1 < splitX) continue;
            let bestD = 26, bx = -1, by = -1;
            for (let i = 0; i < prevR.n; i++) {
              const d = Math.hypot(prevR.data[pix][i] - x1, prevR.data[piy][i] - y1);
              if (d < bestD) { bestD = d; bx = prevR.data[pix][i]; by = prevR.data[piy][i]; }
            }
            if (bx >= 0) {
              ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(x1, y1); ctx.stroke();
            }
          }
        }
      }
    }

    if ($('ovSpots').checked && res.spotCoords) {
      ctx.strokeStyle = '#efab00'; ctx.lineWidth = 1;
      for (const coords of Object.values(res.spotCoords)) {
        for (const [sx, sy] of coords) {
          if (splitX >= 0 && sx < splitX) continue;
          ctx.beginPath(); ctx.arc(sx + 0.5, sy + 0.5, 2.3, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }

    // Highlight Lasso-Gated Single Cells from Tab 4
    if (app.gatedCells.length && res.cols.includes('cx')) {
      const ix = res.cols.indexOf('cx'), iy = res.cols.indexOf('cy');
      const here = app.gatedCells.filter((c) => c.fieldKey === f.key);
      ctx.strokeStyle = '#efab00';
      ctx.lineWidth = 2;
      for (const gc of here) {
        if (gc.cellIdx < res.n) {
          ctx.beginPath();
          ctx.arc(res.data[ix][gc.cellIdx], res.data[iy][gc.cellIdx], 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // Draw user Active Learning correction pins
    for (const pt of app.corrections.missed) {
      ctx.strokeStyle = '#3ceb78'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(pt.x - 4, pt.y); ctx.lineTo(pt.x + 4, pt.y); ctx.moveTo(pt.x, pt.y - 4); ctx.lineTo(pt.x, pt.y + 4); ctx.stroke();
    }
    for (const pt of app.corrections.falsePos) {
      ctx.strokeStyle = '#ff4d6d'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(pt.x - 4, pt.y - 4); ctx.lineTo(pt.x + 4, pt.y + 4); ctx.moveTo(pt.x + 4, pt.y - 4); ctx.lineTo(pt.x - 4, pt.y + 4); ctx.stroke();
    }
    // Draw Multi-Class Random Forest brushstrokes
    for (const stPt of app.rfStrokes) {
      ctx.fillStyle = RF_COLORS[stPt.cls % RF_COLORS.length];
      ctx.beginPath(); ctx.arc(stPt.x, stPt.y, 3.2, 0, Math.PI * 2); ctx.fill();
    }
    // Draw Object Phenotype Classifier labels in active field
    for (const os of app.objSamples) {
      if (os.fieldKey !== f.key) continue;
      ctx.fillStyle = OBJ_COLORS[os.cls % OBJ_COLORS.length];
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(os.x, os.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (splitX >= 0) {
      ctx.strokeStyle = '#efab00'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(splitX, 0); ctx.lineTo(splitX, h); ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,0.8)'; ctx.fillRect(6, 6, 40, 17); ctx.fillRect(splitX + 6, 6, 64, 17);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 10px sans-serif';
      ctx.fillText('RAW', 14, 18); ctx.fillText('OVERLAY', splitX + 13, 18);
    }
  }

  function renderWellHist(f) {
    const st = app.st, s = st.summary, prim = s.primary;
    const primObj = s.readouts.find((d) => d.id === prim);
    const sampleR = st.results.get(f.key);
    if (!sampleR || !sampleR.cols.includes(prim)) {
      $('histChart').innerHTML = '<p style="font-size:12px">Per-cell histogram displays for single-cell features (foci, intensity, N/C ratio, membrane ratio, DNA).</p>';
      return;
    }
    const getVals = (r) => { const idx = r.cols.indexOf(prim); return idx >= 0 ? Array.from(r.data[idx]) : []; };
    const wVals = getVals(sampleR);
    const negFields = st.fields.filter((ff) => (st.plateMap[ff.well] || {}).role === 'neg');
    const cVals = [];
    for (const nf of negFields.slice(0, 6)) cVals.push(...getVals(st.results.get(nf.key)));
    $('histSubtitle').textContent = `${f.well} (Mulberry) vs Neg Ctrl (Gold)`;
    $('histChart').innerHTML = PP.charts.histSVG(wVals, cVals, primObj.label);
  }

  function inspectCellAt(cx, cy) {
    const entry = app.currentEntry;
    if (!entry) return;
    const f = app.st.fields[app.fieldIdx];
    const { width: w, height: h, res } = entry;
    const x = Math.max(0, Math.min(w - 1, Math.floor(cx))), y = Math.max(0, Math.min(h - 1, Math.floor(cy)));
    if (app.clickMode === 'missed') {
      app.corrections.missed.push({ x, y });
      updateLearnCount();
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      return;
    }
    if (app.clickMode === 'fp') {
      app.corrections.falsePos.push({ x, y });
      updateLearnCount();
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      return;
    }
    if (app.clickMode === 'paintFG') {
      const cls = Number($('rfClassSel').value);
      app.rfStrokes.push({ x, y, cls, radius: 3 });
      updateLearnCount();
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      return;
    }
    if (app.clickMode === 'prompt' && PP.classifier) {
      const segIm = entry.images[app.st.recipe.segChannel];
      const pr = PP.classifier.segmentFromPrompts(segIm, w, h, [{ x, y, pos: true }]);
      app.promptMask = pr.mask;
      $('learnMsg').textContent = `Promptable Geodesic Mask: segmented object at (${x}, ${y}) — area ${pr.area} px² (outlined in cyan).`;
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      return;
    }
    const id = res.labels[y * w + x];
    if (!id) { $('cellPickLabel').textContent = 'Background pixel — click inside a segmented object'; return; }
    const k = id - 1;

    // Object-Level Phenotype Classifier labeling (Healthy=0, Mitotic=1, Apoptotic=2)
    if (app.clickMode === 'obj0' || app.clickMode === 'obj1' || app.clickMode === 'obj2') {
      const cls = Number(app.clickMode.slice(3));
      const skip = new Set(['cx', 'cy', 'edge']);
      const featCols = app.objFeatCols || res.cols.filter((c) => !skip.has(c));
      app.objFeatCols = featCols;
      const vec = featCols.map((c) => {
        const ci = res.cols.indexOf(c);
        return ci >= 0 && Number.isFinite(res.data[ci][k]) ? res.data[ci][k] : 0;
      });
      const ix = res.cols.indexOf('cx'), iy = res.cols.indexOf('cy');
      const ox = ix >= 0 ? res.data[ix][k] : x, oy = iy >= 0 ? res.data[iy][k] : y;
      app.objSamples.push({ fieldKey: f.key, well: f.well, cellIdx: k, x: ox, y: oy, cls, vec });
      updateLearnCount();
      $('learnMsg').textContent = `Labeled Object #${id} in ${f.well} as ${OBJ_CLASSES[cls]} (${app.objSamples.length} total examples).`;
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      return;
    }

    $('cellPickLabel').textContent = `Object #${id} (x=${x}, y=${y})`;
    const get = (col) => { const idx = res.cols.indexOf(col); return idx >= 0 ? res.data[idx][k] : NaN; };
    const tgt = app.st.recipe.targetChannel;
    const pairs = [['Area', `${Math.round(get('area'))} px²`], ['Solidity', Number.isFinite(get('solidity')) ? get('solidity').toFixed(2) : '—']];
    if (Number.isFinite(get('circ'))) pairs.push(['Circularity', get('circ').toFixed(2)]);
    if (Number.isFinite(get('nnd'))) pairs.push(['NND', `${get('nnd').toFixed(1)} px`]);
    if (Number.isFinite(get('mem|completeness'))) pairs.push(['Membrane QC', `${(get('mem|completeness') * 100).toFixed(0)}%`]);
    if (tgt && Number.isFinite(get(`${tgt}|nucMean`))) {
      pairs.push([`${app.st.label(tgt)} mean`, fmt(get(`${tgt}|nucMean`))]);
      pairs.push(['Nuc:Cyto', get(`${tgt}|ncRatio`).toFixed(2)]);
      if (Number.isFinite(get(`${tgt}|spots`))) pairs.push(['Foci', Math.round(get(`${tgt}|spots`))]);
    }
    $('cellMetrics').innerHTML = pairs.map(([a, b]) => `<div><span>${esc(a)}</span><strong>${esc(b)}</strong></div>`).join('');
    const src = $('viewerCanvas'), dst = $('cellCrop'), dctx = dst.getContext('2d');
    dctx.fillStyle = '#000'; dctx.fillRect(0, 0, dst.width, dst.height);
    const cropR = 26, ccx = Math.round(get('cx') || x), ccy = Math.round(get('cy') || y);
    dctx.drawImage(src, Math.max(0, ccx - cropR), Math.max(0, ccy - cropR), cropR * 2, cropR * 2, 0, 0, dst.width, dst.height);
  }

  async function buildLockedLUTFigure() {
    const st = app.st;
    if (!st || !PP.phenoai) return;
    const wA = $('compWellA').value, wB = $('compWellB').value;
    const fA = st.fields.find((f) => f.well === wA), fB = st.fields.find((f) => f.well === wB);
    if (!fA || !fB) return;
    const entryA = await ensureFieldLoaded(fA);
    const entryB = await ensureFieldLoaded(fB);
    const locked = PP.phenoai.computeLockedLUTs(entryA, entryB, st.channels);
    const isBF = st.recipe.mode === 'brightfield' || st.recipe.mode === 'wound';

    const cv = $('pubFigCanvas');
    const pad = 18, headerH = 44, footerH = 30, gap = 16;
    const imgW = Math.min(340, Math.max(220, entryA.width));
    const scale = imgW / entryA.width;
    const imgH = Math.round(entryA.height * scale);
    cv.width = pad * 2 + imgW * 2 + gap;
    cv.height = headerH + imgH + footerH;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);

    const renderPanel = (entry, ox, title) => {
      const off = document.createElement('canvas');
      off.width = entry.width; off.height = entry.height;
      const octx = off.getContext('2d');
      const id = octx.createImageData(entry.width, entry.height);
      const px = id.data;
      const n = entry.width * entry.height;
      for (let i = 0; i < n; i++) {
        let r = 0, g = 0, b = 0;
        if (isBF) {
          const c0 = st.channels[0], bnd = locked[c0];
          const v = bnd ? Math.max(0, Math.min(255, ((entry.images[c0][i] - bnd.lo) / bnd.span) * 255)) : 0;
          r = g = b = v;
        } else {
          st.channels.forEach((c, ci) => {
            if (!app.chVis[c] || !locked[c]) return;
            const { lo, span } = locked[c];
            const v = Math.max(0, Math.min(1, (entry.images[c][i] - lo) / span));
            const rgb = LUTS[ci % LUTS.length].rgb;
            r += v * rgb[0]; g += v * rgb[1]; b += v * rgb[2];
          });
        }
        px[i * 4] = Math.min(255, r); px[i * 4 + 1] = Math.min(255, g); px[i * 4 + 2] = Math.min(255, b); px[i * 4 + 3] = 255;
      }
      octx.putImageData(id, 0, 0);
      ctx.drawImage(off, ox, headerH, imgW, imgH);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.strokeRect(ox, headerH, imgW, imgH);
      ctx.fillStyle = '#000000';
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(title, ox, headerH - 12);
    };

    const infoA = st.plateMap[wA] || {}, infoB = st.plateMap[wB] || {};
    const labelOf = (w, info) => `${w} · ${info.compound || info.role || 'Sample'}${info.conc !== null && info.conc !== undefined ? ` (${info.conc} ${st.concUnit})` : ''}`;
    renderPanel(entryA, pad, labelOf(wA, infoA));
    renderPanel(entryB, pad + imgW + gap, labelOf(wB, infoB));

    // Calibrated crisp white scale bar on right panel
    const scaleUm = Math.max(1, Number($('compScaleUm').value) || 25);
    const pxSize = st.recipe.pixelSize || 1.0;
    const barPx = Math.max(18, Math.min(imgW * 0.45, (scaleUm / pxSize) * scale));
    const bx = pad + imgW + gap + imgW - barPx - 12, by = headerH + imgH - 14;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(bx - 6, by - 16, barPx + 12, 22);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(bx, by, barPx, 3);
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${scaleUm} µm`, bx + barPx / 2, by - 4);

    // Locked LUT caption at bottom (strictly bounded within canvas width)
    const lutTxt = st.channels.filter((c) => locked[c]).map((c) => `${st.label(c)}: [${Math.round(locked[c].lo)}–${Math.round(locked[c].lo + locked[c].span)}]`).join('  |  ');
    ctx.fillStyle = '#000000';
    ctx.font = '10.5px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Locked LUTs (16-bit): ${lutTxt}`, pad, headerH + imgH + 20, cv.width - pad * 2);
    $('btnDownloadFig').hidden = false;
  }

  function renderCampaignResult(camp) {
    const svg = PP.campaign.campaignQCChartSVG(camp);
    const platesHtml = `<div class="table-scroll" style="margin-top:8px"><table><thead><tr><th>Plate</th><th>Instrument</th><th class="n">Assay Z′</th><th class="n">Passed</th><th>SHA-256</th></tr></thead><tbody>${camp.plates.map((p) => `<tr><td><strong>${esc(p.label)}</strong></td><td>${esc(p.instrument)}</td><td class="n"><strong>${Number.isFinite(p.zPrime) ? p.zPrime.toFixed(2) : '—'}</strong></td><td class="n">${p.passedFields ?? '—'}</td><td><code>${esc(p.sha256)}</code></td></tr>`).join('')}</tbody></table></div>`;
    const ecHtml = camp.pooledEC50.length
      ? `<h4 style="margin:12px 0 6px;font-size:13px">Biological-Replicate Pooled Potency (Geometric Mean EC50 &amp; pEC50 ± SD)</h4><div class="table-scroll"><table><thead><tr><th>Compound</th><th class="n">Plates</th><th class="n">Geom Mean EC50</th><th class="n">Fold SD</th><th class="n">pEC50 ± SD</th></tr></thead><tbody>${camp.pooledEC50.map((c) => `<tr><td><strong>${esc(c.compound)}</strong></td><td class="n">${c.nPlates}</td><td class="n"><strong>${c.geomMeanEC50} µM</strong></td><td class="n">${c.foldSD}×</td><td class="n">${c.meanPEC50} ± ${c.sdPEC50}</td></tr>`).join('')}</tbody></table></div>`
      : '';
    $('campaignOut').innerHTML = `<div style="font-size:12.5px;margin-bottom:6px"><strong>${camp.plateCount} plates aggregated</strong> · Campaign Mean Z′ = <strong>${Number.isFinite(camp.meanZPrime) ? camp.meanZPrime : 'N/A'}</strong></div>${svg}${platesHtml}${ecHtml}`;
  }

  function renderGTBenchmark(bm, label) {
    $('gtBenchOut').innerHTML = `
      <div style="font-size:12px;margin-bottom:8px"><strong>${esc(label)}</strong> (IoU threshold ≥ ${bm.iouThresh}) · Pred: ${bm.predObjects} vs GT: ${bm.gtObjects} (TP ${bm.tp}, FP ${bm.fp}, FN ${bm.fn})</div>
      <div class="kpi-strip" style="margin:0">
        <div class="kpi"><small>Object F1</small><strong>${bm.f1.toFixed(3)}</strong><span>Prec ${bm.precision.toFixed(2)} · Rec ${bm.recall.toFixed(2)}</span></div>
        <div class="kpi"><small>Mean IoU (SQ)</small><strong>${bm.meanIoU.toFixed(3)}</strong><span>Matched object overlap</span></div>
        <div class="kpi"><small>Panoptic Quality</small><strong>${bm.panopticQuality.toFixed(3)}</strong><span>PQ = SQ × F1</span></div>
        <div class="kpi"><small>Pixel Dice</small><strong>${bm.pixelDice.toFixed(3)}</strong><span>Foreground overlap</span></div>
      </div>`;
  }

  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleExport(kind) {
    const st = app.st; if (!st) return;
    if (kind === 'wells') download('phenopilot-wells.csv', PP.report.wellsCSV(st), 'text/csv;charset=utf-8');
    else if (kind === 'cells') download('phenopilot-cells.csv', PP.report.cellsBlob(st), 'text/csv;charset=utf-8');
    else if (kind === 'recipe') download('phenopilot-recipe.json', PP.report.recipeJSON(st), 'application/json');
    else if (kind === 'xlsx') download('phenopilot-results.xlsx', PP.report.workbookXLSX(st), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    else if (kind === 'prism' && PP.concordance) download('phenopilot-prism.pzfx', PP.concordance.buildPrismPZFX(st), 'application/xml;charset=utf-8');
    else if (kind === 'spotfire' && PP.phenoai) download('phenopilot-spotfire-benchling.csv', PP.phenoai.buildSpotfireBenchlingCSV(st), 'text/csv;charset=utf-8');
    else if (kind === 'anndata' && PP.phenoai) download('phenopilot-anndata.json', PP.phenoai.buildAnndataJSON(st), 'application/json');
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

  function init() {
    PP.sources.detectCompanion().then(async (comp) => {
      if (comp && comp.ok) {
        app.bridgeBackends = comp.backends || null;
        const availBackends = comp.backends ? Object.entries(comp.backends).filter(([, v]) => v.available).map(([k]) => k) : [];
        $('whereText').textContent = `Bridge Connected (${comp.roots.length} root, ${comp.buckets.length} S3${availBackends.length ? ' · ' + availBackends.join('/') : ''})`;
        const m = await PP.model.connect();
        if (m) { app.model = m; $('llmRow').hidden = false; $('llmName').textContent = m.name; }
      }
    });

    $('btnPickDir').onclick = () => $('inputDir').click();
    $('btnWelcomeDir').onclick = () => $('inputDir').click();
    $('btnPickFiles').onclick = () => $('inputFiles').click();
    $('inputDir').onchange = async (e) => {
      if (!e.target.files.length) return;
      try {
        const res = await PP.sources.fromFiles(e.target.files);
        app.inputFiles = res;
        if (res.plateMapText) { const pm = PP.layout.parsePlateMap(res.plateMapText); app.plateMapOverride = pm.map; res.concUnit = pm.concUnit; }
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
      try { const j = JSON.parse(await f.text()); app.recipeOverride = j.recipe || j; setProgress(0, 'Loaded locked recipe JSON — identical settings will be applied.'); }
      catch (_) { showError('Could not parse recipe JSON file.'); }
    };

    $('askForm').onsubmit = async (e) => {
      e.preventDefault();
      const loc = $('locInput').value.trim();
      if (loc && !app.inputFiles) {
        try {
          const res = await PP.sources.resolve(loc, (m) => setProgress(5, m));
          if (res.plateMapText) { const pm = PP.layout.parsePlateMap(res.plateMapText); res.plateMap = pm.map; res.concUnit = pm.concUnit; }
          await runAnalysis(res);
        } catch (err) { showError(err.message, err.needsCompanion); }
      } else if (app.inputFiles) await runAnalysis(app.inputFiles);
      else await runDemo('ddr');
    };

    $('demoSelect').onchange = (e) => { const v = e.target.value; e.target.value = ''; if (v) runDemo(v); };
    $('btnWelcomeDemo').onclick = () => runDemo('ddr');
    $('btnWelcomeSpatial').onclick = () => runDemo('spatial');
    $('btnWelcomeWound').onclick = () => runDemo('wound');
    $('btnWelcomeMembrane').onclick = () => runDemo('membrane');
    $('btnStop').onclick = () => { stopPlayback(); if (app.orch) app.orch.stop(); };

    document.querySelectorAll('.chip[data-goal]').forEach((c) => { c.onclick = () => { $('goalInput').value = c.dataset.goal; }; });
    document.querySelectorAll('.chip[data-ask]').forEach((c) => { c.onclick = () => { $('qaInput').value = c.dataset.ask; $('qaForm').dispatchEvent(new Event('submit')); }; });

    document.body.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropzone-active'); });
    document.body.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) document.body.classList.remove('dropzone-active'); });
    document.body.addEventListener('drop', async (e) => {
      e.preventDefault(); document.body.classList.remove('dropzone-active');
      try {
        const res = await PP.sources.fromDrop(e.dataTransfer.items || []);
        app.inputFiles = res;
        if (res.plateMapText) { const pm = PP.layout.parsePlateMap(res.plateMapText); res.plateMap = pm.map; res.concUnit = pm.concUnit; }
        $('locInput').value = `Dropped ${res.entries.length} images`;
        await runAnalysis(res);
      } catch (err) { showError(err.message); }
    });

    document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
    document.querySelectorAll('[data-export]').forEach((b) => { b.onclick = () => handleExport(b.dataset.export); });
    $('plateReadout').onchange = renderPlate;
    $('wellFilter').oninput = renderTable;

    // Tukey Median-Polish B-Score Spatial Bias Fix
    $('btnBScore').onclick = () => {
      if (!app.st || !PP.campaign) return;
      const ro = $('plateReadout').value || app.st.summary.primary;
      const res = PP.campaign.computeBScore(app.st, ro);
      if (!res.ok) { setProgress(100, res.reason); return; }
      renderPlateSelect();
      $('plateReadout').value = res.id;
      renderPlate();
      app.orch.log('Human', `Applied Tukey median-polish B-Score spatial bias correction to ${ro} (MAD scale ${res.madScale}).`);
      setProgress(100, `Applied B-Score spatial bias correction (${res.label}, MAD scale ${res.madScale}).`);
    };

    // Oncology Growth-Rate GR50 / GRmax
    $('btnComputeGR').onclick = () => {
      if (!app.st || !PP.campaign) return;
      const t0 = Number($('grT0Input').value);
      const gr = PP.campaign.computeGRMetrics(app.st, t0);
      if (!gr.ok) {
        $('grOut').innerHTML = `<small style="color:var(--mul)">${esc(gr.reason)}</small>`;
        return;
      }
      $('grOut').innerHTML = `<div style="font-size:12.5px;margin-bottom:6px"><strong>Hafner GR Metrics</strong> (T₀ = ${gr.t0Count} cells/field, Neg Ctrl = ${gr.controlCount} cells/field, ${gr.doublings} doublings)</div>` +
        `<div class="table-scroll"><table><thead><tr><th>Compound</th><th class="n">GR50</th><th class="n">GRmax</th><th>Mechanism Class</th></tr></thead><tbody>${gr.results.map((r) => `<tr><td><strong>${esc(r.compound)}</strong></td><td class="n">${r.gr50 !== null ? `${r.gr50} ${esc(r.concUnit)}` : 'Not reached'}</td><td class="n"><strong>${r.grMax}</strong></td><td><span class="badge ${r.grMax < -0.1 ? 'bad' : r.grMax < 0.35 ? 'warn' : 'neutral'}">${esc(r.effectClass)}</span></td></tr>`).join('')}</tbody></table></div>`;
    };

    // Lab Assay Skill Memory (Save / Apply across plates)
    $('btnSaveSkill').onclick = () => {
      if (!app.st || !PP.autonomy) return;
      const sk = PP.autonomy.saveSkill(app.st, null, { rfModel: app.rfModel || app.st.recipe.rfModel });
      $('skillBanner').hidden = false;
      $('skillBanner').textContent = `Saved Lab Skill: ${sk.name}`;
      $('btnLoadSkill').hidden = false;
      app.orch.log('Human', `Saved persistent Lab Assay Skill "${sk.name}" (${sk.signature}).`);
    };
    $('btnLoadSkill').onclick = async () => {
      if (!app.st || !PP.autonomy) return;
      const sk = PP.autonomy.findMatchingSkill(app.st);
      if (!sk || !sk.recipe) return;
      const rec = JSON.parse(JSON.stringify(sk.recipe));
      rec.locked = true;
      if (sk.rfModel) rec.rfModel = sk.rfModel;
      app.st.recipe = rec;
      app.fieldCache.clear();
      setProgress(15, `Applying saved Lab Skill "${sk.name}" across plate…`);
      for (let i = 0; i < app.st.fields.length; i++) {
        const f = app.st.fields[i];
        const r = await PP.measure.handle({ type: 'measure', field: f, recipe: rec, flatFields: rec.useFlatField ? app.st.flatFields : null });
        app.st.results.set(f.key, r);
      }
      app.orch.conclude(app.st);
      renderAll();
      setProgress(100, `Applied saved Lab Skill "${sk.name}" to entire plate.`);
    };

    // Custom Metric Formula Studio (zero-eval AST)
    document.querySelectorAll('[data-cmexpr]').forEach((btn) => {
      btn.onclick = () => {
        $('customName').value = btn.dataset.cmname;
        $('customExpr').value = btn.dataset.cmexpr;
        $('customMetricForm').dispatchEvent(new Event('submit'));
      };
    });
    $('customMetricForm').onsubmit = (e) => {
      e.preventDefault();
      if (!app.st || !PP.autonomy) return;
      const name = $('customName').value.trim(), expr = $('customExpr').value.trim();
      if (!name || !expr) { $('customMsg').textContent = 'Enter both a readout name and formula.'; return; }
      try {
        const res = PP.autonomy.runCustomMetric(app.st, name, expr);
        app.st.customMetrics = app.st.customMetrics || [];
        app.st.customMetrics.push(res);
        renderPlateSelect();
        $('plateReadout').value = res.id;
        renderPlate();
        const zm = app.st.summary.zMetrics[res.id];
        $('customMsg').textContent = `Added live readout "${res.label}" (${res.unit}) — baseline median ${fmt(zm.negMed)}, Z′ = ${Number.isFinite(zm.zPrime) ? zm.zPrime.toFixed(2) : 'N/A'}. Selected on Plate Heatmap.`;
        app.orch.log('Human', `Computed custom single-cell readout "${res.label}" = ${expr}.`);
      } catch (err) {
        $('customMsg').textContent = `Formula error: ${err.message}`;
      }
    };

    // Side-by-Side Vendor Concordance (Harmony / MetaXpress / CellProfiler)
    $('vendorCsvFile').onchange = async (e) => {
      const f = e.target.files[0]; if (!f || !PP.concordance) return;
      try {
        const parsed = PP.concordance.parseVendorCSV(await f.text());
        app.vendorData = parsed;
        $('vendorColSelect').innerHTML = parsed.numericCols.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
        $('vendorColSelect').hidden = false;
        $('btnRunConcordance').hidden = false;
        $('concordanceOut').innerHTML = `<small>Loaded ${parsed.rows.length} vendor wells with ${parsed.numericCols.length} numeric column(s). Choose a column and click Compare.</small>`;
      } catch (err) {
        $('concordanceOut').innerHTML = `<small style="color:var(--mul)">${esc(err.message)}</small>`;
      }
    };
    $('btnRunConcordance').onclick = () => {
      if (!app.st || !app.vendorData || !PP.concordance) return;
      try {
        const vCol = $('vendorColSelect').value;
        const ro = $('plateReadout').value || app.st.summary.primary;
        const conc = PP.concordance.computeConcordance(app.st, ro, app.vendorData.rows, vCol);
        $('concordanceOut').innerHTML = `
          <div class="kpi-strip" style="margin:0 0 12px">
            <div class="kpi"><small>Lin's CCC</small><strong>${conc.linsCCC}</strong><span>n = ${conc.n} matched wells</span></div>
            <div class="kpi"><small>Pearson r / R²</small><strong>${conc.pearsonR}</strong><span>R² = ${conc.r2} · Spearman ρ = ${conc.spearmanRho}</span></div>
            <div class="kpi"><small>OLS Slope / RMSE</small><strong>${conc.slope}</strong><span>Intercept ${conc.intercept} · RMSE ${conc.rmse}</span></div>
            <div class="kpi"><small>Bland–Altman Bias</small><strong>${conc.bias}</strong><span>95% LoA [${conc.loaLow}, ${conc.loaHigh}]</span></div>
          </div>
          ${PP.concordance.concordanceSVG(conc)}`;
      } catch (err) {
        $('concordanceOut').innerHTML = `<small style="color:var(--mul)">${esc(err.message)}</small>`;
      }
    };

    // Ask Analyst & Natural-Language Hypothesis Engine
    $('qaForm').onsubmit = async (e) => {
      e.preventDefault(); if (!app.st) return;
      const q = $('qaInput').value.trim(); if (!q) return;
      $('qaInput').value = '';
      const u = document.createElement('div'); u.className = 'qa-item user'; u.textContent = q; $('qaLog').appendChild(u);
      const a = document.createElement('div'); a.className = 'qa-item';
      const hyp = PP.campaign ? PP.campaign.runHypothesisQuery(app.st, q) : { matched: false };
      if (hyp && hyp.matched) {
        a.innerHTML = `<div>${esc(hyp.text)}</div>${hyp.svg || ''}`;
        $('qaLog').appendChild(a);
      } else if (app.model && $('optLLM').checked) {
        a.textContent = 'Thinking…'; $('qaLog').appendChild(a);
        try { a.textContent = await app.model.ask(app.st, q); } catch (_) { a.textContent = app.orch.answer(app.st, q); }
      } else {
        a.textContent = app.orch.answer(app.st, q);
        $('qaLog').appendChild(a);
      }
      $('qaLog').scrollTop = $('qaLog').scrollHeight;
    };

    // Viewer navigation, 3D Z-slice, 4D playback, overlays & exclusions
    $('btnPrevField').onclick = () => { if (!app.st) return; stopPlayback(); app.fieldIdx = (app.fieldIdx - 1 + app.st.fields.length) % app.st.fields.length; app.zSlice = -1; app.corrections = { missed: [], falsePos: [] }; app.rfStrokes = []; app.promptMask = null; updateLearnCount(); renderViewer(); renderPlate(); };
    $('btnNextField').onclick = () => { if (!app.st) return; stopPlayback(); app.fieldIdx = (app.fieldIdx + 1) % app.st.fields.length; app.zSlice = -1; app.corrections = { missed: [], falsePos: [] }; app.rfStrokes = []; app.promptMask = null; updateLearnCount(); renderViewer(); renderPlate(); };
    $('btnZoom').onclick = () => { app.zoom = app.zoom === 1 ? 2 : 1; $('btnZoom').textContent = app.zoom === 1 ? 'Zoom 2×' : 'Zoom 1×'; renderViewer(); };
    $('btnSplit').onclick = () => { app.splitRaw = !app.splitRaw; $('btnSplit').textContent = app.splitRaw ? 'Full Overlay' : 'Compare Raw'; if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); };
    ['ovNuclei', 'ovBodies', 'ovSpots', 'ovHeat', 'ovTracks', 'optDepthMIP'].forEach((id) => {
      $(id).onchange = () => { if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); };
    });

    $('zSliceSlider').oninput = () => {
      app.zSlice = Number($('zSliceSlider').value);
      if (app.st && app.currentEntry) {
        const zStack = app.currentEntry.zStacks && app.currentEntry.zStacks[app.st.recipe.segChannel];
        const nZ = zStack ? zStack.length : 1;
        $('zSliceVal').textContent = app.zSlice < 0 ? `MIP (${nZ} Z)` : `Z${app.zSlice + 1}/${nZ} (${(app.zSlice * (app.st.recipe.zStep || 1)).toFixed(1)} µm)`;
        drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry);
        drawOrthoViews(app.currentEntry);
      }
    };

    $('tSlider').oninput = () => {
      if (!app.st) return;
      const curF = app.st.fields[app.fieldIdx];
      const wellFrames = app.st.fields.filter((ff) => ff.well === curF.well && ff.field === curF.field).sort((a, b) => a.t - b.t);
      const target = wellFrames[Number($('tSlider').value)];
      if (target) {
        app.fieldIdx = app.st.fields.findIndex((ff) => ff.key === target.key);
        renderViewer();
      }
    };

    $('tPlayBtn').onclick = () => {
      if (!app.st) return;
      if (app.tPlayTimer) { stopPlayback(); return; }
      $('tPlayBtn').textContent = 'Pause 4D';
      app.tPlayTimer = setInterval(() => {
        if (!app.st) { stopPlayback(); return; }
        const curF = app.st.fields[app.fieldIdx];
        const wellFrames = app.st.fields.filter((ff) => ff.well === curF.well && ff.field === curF.field).sort((a, b) => a.t - b.t);
        if (wellFrames.length < 2) { stopPlayback(); return; }
        const ci = wellFrames.findIndex((ff) => ff.key === curF.key);
        const nxt = wellFrames[(ci + 1) % wellFrames.length];
        app.fieldIdx = app.st.fields.findIndex((ff) => ff.key === nxt.key);
        renderViewer();
      }, 550);
    };

    $('viewerCanvas').onclick = (e) => {
      const rect = e.target.getBoundingClientRect();
      inspectCellAt(((e.clientX - rect.left) / rect.width) * e.target.width, ((e.clientY - rect.top) / rect.height) * e.target.height);
    };
    $('btnApproveField').onclick = () => { if (!app.st) return; const f = app.st.fields[app.fieldIdx]; app.st.verdicts[f.key] = 'approved'; app.st.excluded[f.key] = false; app.orch.conclude(app.st); renderAll(); };
    $('btnExField').onclick = () => { if (!app.st) return; const f = app.st.fields[app.fieldIdx]; app.st.excluded[f.key] = !app.st.excluded[f.key]; app.st.verdicts[f.key] = app.st.excluded[f.key] ? 'excluded' : 'pending'; app.orch.conclude(app.st); renderAll(); };
    $('btnExWell').onclick = () => { if (!app.st) return; const w = app.st.fields[app.fieldIdx].well; app.st.excluded[w] = !app.st.excluded[w]; app.orch.conclude(app.st); renderAll(); };

    // Interactive AI Studio controls (Active Learning, Multi-Class Pixel RF, Object Classifier, Prompt Click)
    $('modeInspect').onclick = () => setClickMode('inspect');
    $('modeMissed').onclick = () => setClickMode('missed');
    $('modeFP').onclick = () => setClickMode('fp');
    $('modePaintFG').onclick = () => setClickMode('paintFG');
    $('modePrompt').onclick = () => setClickMode('prompt');
    $('modeObj0').onclick = () => setClickMode('obj0');
    $('modeObj1').onclick = () => setClickMode('obj1');
    $('modeObj2').onclick = () => setClickMode('obj2');
    $('btnClearCorr').onclick = () => {
      app.corrections = { missed: [], falsePos: [] };
      app.rfStrokes = [];
      app.objSamples = [];
      app.promptMask = null;
      updateLearnCount();
      $('learnMsg').textContent = '';
      if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry);
    };

    $('btnLearn').onclick = async () => {
      if (!app.st || !app.currentEntry) return;
      if (!app.corrections.missed.length && !app.corrections.falsePos.length) {
        $('learnMsg').textContent = 'Click "+ Missed Cell" or "− False Pos" and click on the image first.';
        return;
      }
      const entry = app.currentEntry;
      const segIm = entry.images[app.st.recipe.segChannel];
      const learned = PP.vision.learnFromCorrections(segIm, entry.width, entry.height, app.st.recipe.seg, app.corrections);
      if (!learned) return;
      const best = learned.after.cfg;
      $('tuneMethod').value = best.method;
      $('tuneDiam').value = best.diam; $('tuneDiamVal').textContent = best.diam;
      $('tuneScale').value = best.scale; $('tuneScaleVal').textContent = Number(best.scale).toFixed(2);
      $('tuneSplit').value = best.split; $('tuneSplitVal').textContent = Number(best.split).toFixed(2);
      const rec = JSON.parse(JSON.stringify(app.st.recipe));
      rec.seg = best; rec.locked = true;
      const updated = await ensureFieldLoaded(app.st.fields[app.fieldIdx], rec);
      drawComposite($('viewerCanvas').getContext('2d'), updated);
      const msg = `Learned config: ${best.method} (scale ${best.scale}, diam ${best.diam}px, split ${best.split}) — score ${learned.before.objective} → ${learned.after.objective} (captured ${learned.after.hitMissed}/${learned.missedTotal} missed, rejected ${learned.after.rejectedFP}/${learned.fpTotal} FPs). Click "Apply to Whole Plate" under Manual Tuning to propagate.`;
      $('learnMsg').textContent = msg;
      app.orch.log('Human-Learn', msg);
    };

    $('btnTrainRF').onclick = async () => {
      if (!app.st || !app.currentEntry || !PP.classifier) return;
      const classesPresent = new Set(app.rfStrokes.map((s) => s.cls));
      if (classesPresent.size < 2) {
        $('learnMsg').textContent = 'Paint strokes from at least 2 classes (e.g. Class 1 Foreground AND Class 0 Background) using "Paint Pixel Class" first.';
        return;
      }
      try {
        const entry = app.currentEntry;
        const multiCh = $('rfMultiCh').checked && app.st.channels.length > 1 && PP.phenoai;
        const bank = multiCh
          ? PP.phenoai.extractMultiChannelFeatures(entry.images, app.st.channels, entry.width, entry.height)
          : PP.classifier.extractFeatureBank(entry.images[app.st.recipe.segChannel], entry.width, entry.height);
        const rf = PP.classifier.trainRandomForest(bank, app.rfStrokes, { nTrees: 12, maxDepth: 5 });
        rf.multiChannel = !!multiCh;
        const selCls = Number($('rfClassSel').value);
        rf.targetClass = selCls > 0 && classesPresent.has(selCls) ? selCls : ([...classesPresent].find((c) => c > 0) || 1);
        app.rfModel = rf;
        const rec = JSON.parse(JSON.stringify(app.st.recipe));
        rec.rfModel = rf; rec.locked = true;
        const updated = await ensureFieldLoaded(app.st.fields[app.fieldIdx], rec);
        drawComposite($('viewerCanvas').getContext('2d'), updated);
        $('btnApplyRF').hidden = false;
        const msg = `Trained ${multiCh ? `${app.st.channels.length}-channel (${bank.features.length}-feat)` : '10-feature'} Multi-Class Pixel RF (${rf.nTrees} trees, ${classesPresent.size} classes, OOB ${(rf.oobAccuracy * 100).toFixed(1)}%, ${rf.sampleCount} pixels) → preview detected ${updated.res.n} objects. Click "Apply RF to Plate" to propagate.`;
        $('learnMsg').textContent = msg;
        app.orch.log('Human-RF', msg);
      } catch (err) {
        $('learnMsg').textContent = `RF training error: ${err.message}`;
      }
    };

    $('btnApplyRF').onclick = async () => {
      if (!app.st || !app.rfModel) return;
      const rec = JSON.parse(JSON.stringify(app.st.recipe));
      rec.rfModel = app.rfModel; rec.locked = true;
      app.st.recipe = rec;
      app.fieldCache.clear();
      setProgress(10, 'Applying trained Multi-Class Pixel RF classifier to whole plate…');
      for (let i = 0; i < app.st.fields.length; i++) {
        const f = app.st.fields[i];
        const r = await PP.measure.handle({ type: 'measure', field: f, recipe: rec, flatFields: rec.useFlatField ? app.st.flatFields : null });
        app.st.results.set(f.key, r);
        setProgress(10 + ((i + 1) / app.st.fields.length) * 85, `RF classifying ${i + 1}/${app.st.fields.length}…`);
      }
      app.orch.conclude(app.st);
      renderAll();
      setProgress(100, 'Multi-Class Pixel RF applied across entire plate.');
    };

    $('btnTrainObjRF').onclick = () => {
      if (!app.st || !PP.phenoai) return;
      try {
        const model = PP.phenoai.trainObjectClassifier(app.objSamples, OBJ_CLASSES);
        app.objModel = model;
        const classIds = PP.phenoai.applyObjectClassifierToPlate(app.st, model, app.objFeatCols);
        renderPlateSelect();
        const pick = classIds.find((c) => c.ci > 0) || classIds[0];
        if (pick) $('plateReadout').value = pick.id;
        renderPlate();
        const msg = `Trained Object Phenotype Classifier (${model.nTrees} trees, OOB ${(model.oobAccuracy * 100).toFixed(1)}%, ${model.sampleCount} cells) → registered ${classIds.map((c) => c.label).join(', ')} live on Plate Heatmap!`;
        $('learnMsg').textContent = msg;
        app.orch.log('Human-ObjRF', msg);
      } catch (err) {
        $('learnMsg').textContent = `Object Classifier: ${err.message}`;
      }
    };

    // Single-Cell Embedding Interactive Lasso Gate (Tab 4)
    const scCv = $('scEmbedCanvas');
    scCv.style.touchAction = 'none';
    const scEventToNorm = (e) => {
      const rect = scCv.getBoundingClientRect();
      const pad = 26;
      const px = ((e.clientX - rect.left) / rect.width) * scCv.width;
      const py = ((e.clientY - rect.top) / rect.height) * scCv.height;
      return {
        x: Math.max(-1, Math.min(1, ((px - pad) / (scCv.width - pad * 2)) * 2 - 1)),
        y: Math.max(-1, Math.min(1, 1 - ((py - pad) / (scCv.height - pad * 2)) * 2))
      };
    };
    const updateLassoSelection = () => {
      if (!app.scEmbed || !app.lassoRect) return;
      app.gatedCells = app.scEmbed.points.filter((pt) => PP.phenoai.pointInRect(pt, app.lassoRect));
      drawSingleCellEmbed();
      if (!app.gatedCells.length) {
        $('lassoSummary').textContent = 'Gate contains 0 cells — drag a wider box around a subpopulation.';
        $('btnInspectGated').hidden = true;
      } else {
        const byComp = new Map();
        for (const c of app.gatedCells) byComp.set(c.compound, (byComp.get(c.compound) || 0) + 1);
        const top = [...byComp.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(', ');
        $('lassoSummary').textContent = `Gated ${app.gatedCells.length} / ${app.scEmbed.points.length} cells (${((100 * app.gatedCells.length) / app.scEmbed.points.length).toFixed(1)}%) — top groups: ${top}.`;
        $('btnInspectGated').hidden = false;
      }
    };
    scCv.addEventListener('pointerdown', (e) => {
      if (!app.scEmbed) return;
      e.preventDefault();
      const pt = scEventToNorm(e);
      app.lassoDrag = true;
      app.lassoRect = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      drawSingleCellEmbed();
    });
    scCv.addEventListener('pointermove', (e) => {
      if (!app.lassoDrag || !app.lassoRect) return;
      const pt = scEventToNorm(e);
      app.lassoRect.x1 = pt.x;
      app.lassoRect.y1 = pt.y;
      updateLassoSelection();
    });
    const finishLasso = () => {
      if (!app.lassoDrag) return;
      app.lassoDrag = false;
      updateLassoSelection();
    };
    scCv.addEventListener('pointerup', finishLasso);
    window.addEventListener('pointerup', finishLasso);

    $('btnClearLasso').onclick = () => {
      app.lassoRect = null;
      app.gatedCells = [];
      $('btnInspectGated').hidden = true;
      $('lassoSummary').textContent = 'Drag a box across any subpopulation to gate single cells and highlight them on the microscopy viewer.';
      drawSingleCellEmbed();
    };
    $('btnInspectGated').onclick = () => {
      if (!app.gatedCells.length || !app.st) return;
      const byField = new Map();
      for (const c of app.gatedCells) byField.set(c.fieldKey, (byField.get(c.fieldKey) || 0) + 1);
      const topKey = [...byField.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const idx = app.st.fields.findIndex((ff) => ff.key === topKey);
      if (idx >= 0) { app.fieldIdx = idx; switchTab('viewer'); renderPlate(); }
    };

    // Tab 6: Locked-LUT Publication Figure Builder
    $('btnBuildFigure').onclick = () => buildLockedLUTFigure();
    $('btnDownloadFig').onclick = () => {
      const a = document.createElement('a');
      a.href = $('pubFigCanvas').toDataURL('image/png');
      a.download = 'phenopilot-locked-lut-figure.png';
      document.body.appendChild(a); a.click(); a.remove();
    };

    // Tab 6: Multi-Plate Campaign Aggregator
    $('campaignFiles').onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length || !PP.campaign) return;
      try {
        const texts = await Promise.all(files.map((f) => f.text()));
        renderCampaignResult(PP.campaign.aggregateCampaign(texts));
      } catch (err) {
        $('campaignOut').innerHTML = `<small style="color:var(--mul)">Campaign import error: ${esc(err.message)}</small>`;
      }
    };
    $('btnDemoCampaign').onclick = () => {
      if (!app.st || !PP.campaign) return;
      const base = JSON.parse(PP.report.recipeJSON(app.st));
      const hasFits = (base.doseResponse || []).some((f) => f.ok);
      const makePlate = (idx, zShift, ecMult) => {
        const cp = JSON.parse(JSON.stringify(base));
        cp.location = `Replicate Plate ${idx}`;
        cp.instrument = (base.instrument || 'HCI').split(/[/(]/)[0].trim();
        const zVal = Math.max(0.35, Math.min(0.95, (Number.isFinite(app.st.summary.zMetrics[app.st.summary.primary].zPrime) ? app.st.summary.zMetrics[app.st.summary.primary].zPrime : 0.72) + zShift));
        cp.findings = [{ text: `Assay QC Z′ = ${zVal.toFixed(2)}`, evidence: 'Synthetic multi-plate demonstration replicate' }];
        cp.doseResponse = hasFits
          ? cp.doseResponse.map((f) => f.ok ? Object.assign({}, f, { ec50: +(f.ec50 * ecMult).toPrecision(3) }) : f)
          : [
              { compound: 'Olaparib-Ref', ok: true, ec50: +(0.42 * ecMult).toPrecision(3), r2: 0.96 },
              { compound: 'AZD-Lead-14', ok: true, ec50: +(1.35 * ecMult).toPrecision(3), r2: 0.94 }
            ];
        return cp;
      };
      const camp = PP.campaign.aggregateCampaign([makePlate(1, 0.0, 1.0), makePlate(2, -0.04, 1.18), makePlate(3, 0.03, 0.89)]);
      renderCampaignResult(camp);
    };

    // Tab 6: Ground-Truth Mask Benchmarking (IoU / F1 / Panoptic Quality)
    $('gtMaskFile').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f || !app.st || !PP.microscopy5) return;
      try {
        const entry = app.currentEntry || await ensureFieldLoaded(app.st.fields[app.fieldIdx]);
        const dec = await PP.imgio.decodeImage(await f.arrayBuffer(), f.name);
        if (dec.width !== entry.width || dec.height !== entry.height) {
          throw new Error(`Mask dimensions (${dec.width}×${dec.height}) do not match active field (${entry.width}×${entry.height}).`);
        }
        const gtLabels = Int32Array.from(dec.data, (v) => Math.round(v));
        const bm = PP.microscopy5.benchmarkMasks(entry.res.labels, gtLabels, 0.5);
        renderGTBenchmark(bm, `Uploaded GT Mask: ${f.name}`);
      } catch (err) {
        $('gtBenchOut').innerHTML = `<small style="color:var(--mul)">Benchmark error: ${esc(err.message)}</small>`;
      }
    };
    $('btnSelfBench').onclick = async () => {
      if (!app.st || !PP.microscopy5) return;
      const entry = app.currentEntry || await ensureFieldLoaded(app.st.fields[app.fieldIdx]);
      const w = entry.width, h = entry.height, pred = entry.res.labels;
      // Construct a 1-px shifted synthetic reference mask to verify IoU/F1/PQ computation transparently
      const synthGT = new Int32Array(w * h);
      for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) synthGT[y * w + x] = pred[(y - 1) * w + (x - 1)];
      const bm = PP.microscopy5.benchmarkMasks(pred, synthGT, 0.5);
      renderGTBenchmark(bm, 'Synthetic 1-px Shifted Self-Consistency Check (upload a real manual mask for true validation)');
    };

    // Manual Segmentation Tuning
    $('tuneDiam').oninput = () => { $('tuneDiamVal').textContent = $('tuneDiam').value; };
    $('tuneScale').oninput = () => { $('tuneScaleVal').textContent = Number($('tuneScale').value).toFixed(2); };
    $('tuneSplit').oninput = () => { $('tuneSplitVal').textContent = Number($('tuneSplit').value).toFixed(2); };
    const getTunedRecipe = () => {
      const rec = JSON.parse(JSON.stringify(app.st.recipe));
      rec.seg = { method: $('tuneMethod').value, diam: Number($('tuneDiam').value), scale: Number($('tuneScale').value), split: Number($('tuneSplit').value) };
      rec.rfModel = null;
      rec.locked = true;
      return rec;
    };
    $('btnTunePreview').onclick = async () => {
      if (!app.st) return;
      const entry = await ensureFieldLoaded(app.st.fields[app.fieldIdx], getTunedRecipe());
      drawComposite($('viewerCanvas').getContext('2d'), entry);
      $('tuneScoreMsg').textContent = `Preview: ${entry.res.n} objects detected, self-score ${entry.res.score.total.toFixed(3)}.`;
    };
    $('btnTuneApply').onclick = async () => {
      if (!app.st) return;
      const rec = getTunedRecipe();
      app.st.recipe = rec;
      app.fieldCache.clear();
      setProgress(10, 'Re-measuring entire plate with learned/tuned parameters…');
      for (let i = 0; i < app.st.fields.length; i++) {
        const f = app.st.fields[i];
        const r = await PP.measure.handle({ type: 'measure', field: f, recipe: rec, flatFields: rec.useFlatField ? app.st.flatFields : null });
        app.st.results.set(f.key, r);
        setProgress(10 + ((i + 1) / app.st.fields.length) * 85, `Re-measuring ${i + 1}/${app.st.fields.length}…`);
      }
      app.orch.conclude(app.st);
      renderAll();
      setProgress(100, 'Re-run complete with updated parameters.');
    };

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
