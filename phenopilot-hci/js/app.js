/* PhenoPilot HCI v4.0 — Interactive Workbench Controller
 * Wires all 14 assays, closed-loop A/B self-critique, brushstroke Random Forest pixel classifier,
 * SAM-style promptable click segmentation, sandboxed custom metric formulas, Lab Assay Skill memory,
 * autonomous experimental design advisor, side-by-side vendor concordance, and GraphPad Prism export.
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
    clickMode: 'inspect', // 'inspect' | 'missed' | 'fp' | 'paintFG' | 'paintBG' | 'prompt'
    corrections: { missed: [], falsePos: [] },
    rfStrokes: [],
    rfModel: null,
    promptMask: null,
    vendorData: null,
    sortCol: 'z',
    sortDir: -1,
    model: null
  };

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
        const w = new Worker('js/worker.js?v=4.0');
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
    $('welcomePanel').hidden = true;
    $('btnGo').disabled = true;
    $('btnStop').hidden = false;
    $('traceList').innerHTML = '';
    $('qaLog').innerHTML = '';
    $('learnMsg').textContent = '';
    $('tuneScoreMsg').textContent = '';
    $('customMsg').textContent = '';
    $('btnApplyRF').hidden = true;
    setPhase('scout');
    setProgress(4, 'Initializing 6-agent v4.0 pipeline…');
    app.fieldCache.clear();
    app.corrections = { missed: [], falsePos: [] };
    app.rfStrokes = [];
    app.rfModel = null;
    app.promptMask = null;
    updateLearnCount();

    const pool = createPool();
    const useModel = $('optLLM').checked && app.model ? app.model : null;

    const orch = new PP.agents.Orchestrator({
      pool,
      model: useModel,
      emit: (ev, payload) => {
        if (ev === 'phase') {
          const map = { scout: [8, 'Scout: discovering files & OME-Zarr / TIFF layout…'], optics: [20, 'Optics: inspecting SNR, focus, chromatic shift & illumination…'], plan: [32, 'Planner: calibrating blueprint, tournament & A/B critique…'], measure: [40, 'Vision: segmenting & measuring plate…'], critic: [92, 'Critic: running QC, confounders & review queue…'], analyst: [96, 'Analyst: synthesizing multi-part answer, 4PL, PCA & advisor…'], done: [100, 'Complete — review executive summary below.'] };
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
    syncTuneControls();
    renderViewer();
  }

  function renderExec() {
    const st = app.st, s = st.summary, pm = s.zMetrics[s.primary];
    const prim = s.readouts.find((d) => d.id === s.primary);
    $('execHeadline').textContent = s.headline;
    $('execMeta').textContent = `${st.instrument} · ${st.format.name} · Mode: ${st.recipe.mode.toUpperCase()} · ${st.wells.length} wells, ${st.fields.length} fields · Primary: ${prim.label}`;
    $('auditBadge').textContent = st.audit ? `FAIR SHA-256: ${st.audit.datasetSha256.slice(0, 12)}` : 'FAIR Audit Ready';

    // Check Lab Assay Skill Memory for matching microscope/channel signature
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
    $('kpiStrip').innerHTML = `
      <div class="kpi ${Number.isFinite(zp) && zp < 0.5 ? 'warn' : ''}"><small>Assay Z&prime;</small><strong>${Number.isFinite(zp) ? zp.toFixed(2) : 'N/A'}</strong><span>${zpNote} · SSMD ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(1) : '—'}</span></div>
      <div class="kpi ${s.confoundedHits.length ? 'warn' : ''}"><small>Selective Active Hits</small><strong>${s.hits.length}</strong><span>${s.confoundedHits.length ? `${s.confoundedHits.length} cytotoxic confounder(s) flagged` : 'Zero cytotoxic confounders'}</span></div>
      <div class="kpi"><small>Top Potency / Key Metric</small><strong>${bestFit ? `${fmt(bestFit.ec50, 2)} ${esc(bestFit.concUnit)}` : s.synergy ? `${s.synergy.meanBliss > 0 ? '+' : ''}${s.synergy.meanBliss}` : s.cellPainting ? `${s.cellPainting.matches.length} matched` : fmt(pm.negMed)}</strong><span>${bestFit ? `${esc(bestFit.compound)} (CI ${fmt(bestFit.ci[0], 2)}–${fmt(bestFit.ci[1], 2)})` : s.synergy ? `Bliss ${s.synergy.verdict}` : s.cellPainting ? 'Cell Painting MoA' : `Baseline median (${esc(prim.unit)})`}</span></div>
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
    if (s.synergy) {
      card.hidden = false;
      $('domainCardTitle').textContent = `Drug Combination Synergy — ${s.synergy.drugA} + ${s.synergy.drugB}`;
      $('domainCardSub').textContent = `${s.synergy.verdict} (Mean Bliss ${s.synergy.meanBliss}, HSA ${s.synergy.meanHSA})`;
      body.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Well</th><th class="n">${esc(s.synergy.drugA)}</th><th class="n">${esc(s.synergy.drugB)}</th><th class="n">Observed</th><th class="n">Bliss Exp</th><th class="n">Bliss Excess</th><th class="n">HSA Excess</th></tr></thead><tbody>${s.synergy.pairs.map((p) => `<tr class="clickable" data-well="${esc(p.well)}"><td><strong>${esc(p.well)}</strong></td><td class="n">${p.concA}</td><td class="n">${p.concB}</td><td class="n">${p.obs}</td><td class="n">${p.blissExpected}</td><td class="n"><strong>${p.blissExcess > 0 ? '+' : ''}${p.blissExcess}</strong></td><td class="n">${p.hsaExcess > 0 ? '+' : ''}${p.hsaExcess}</td></tr>`).join('')}</tbody></table></div>`;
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
    $('qaMode').textContent = app.model && $('optLLM').checked ? `Powered by ${app.model.name} (summary only)` : 'Deterministic grounded Q&A';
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
  }

  function renderAgents() {
    const st = app.st, qs = st.qcStats, edge = st.summary.edgeTest;
    $('tourChart').innerHTML = PP.charts.tournamentSVG(st.tournament);
    $('qcSummaryBox').innerHTML = `<div class="kv-grid" style="grid-template-columns:1fr;gap:6px">
      <div><span>Analysis Mode</span><strong>${st.recipe.mode.toUpperCase()}${st.recipe.mode === '3d' ? ` (z-step ${st.recipe.zStep} µm)` : ''}${st.recipe.rfModel ? ' · Custom RF Classifier' : ''}</strong></div>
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

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
    if (name === 'viewer' && app.st) renderViewer();
  }

  function jumpToWell(well) {
    const idx = app.st.fields.findIndex((f) => f.well === well);
    if (idx >= 0) { app.fieldIdx = idx; switchTab('viewer'); renderPlate(); }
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
    $('modeInspect').classList.toggle('active-tool', mode === 'inspect');
    $('modeMissed').classList.toggle('active-tool', mode === 'missed');
    $('modeFP').classList.toggle('active-tool', mode === 'fp');
    $('modePaintFG').classList.toggle('active-tool', mode === 'paintFG');
    $('modePaintBG').classList.toggle('active-tool', mode === 'paintBG');
    $('modePrompt').classList.toggle('active-tool', mode === 'prompt');
  }

  function updateLearnCount() {
    const fgN = app.rfStrokes.filter((s) => s.cls === 1).length;
    const bgN = app.rfStrokes.filter((s) => s.cls === 0).length;
    $('learnCount').textContent = `${app.corrections.missed.length} missed (+), ${app.corrections.falsePos.length} FP (−) · ${fgN} FG / ${bgN} BG strokes`;
  }

  async function ensureFieldLoaded(f, recipeOverride) {
    const key = f.key;
    let entry = app.fieldCache.get(key);
    if (!entry) {
      const keepZ = app.st.recipe.mode === '3d';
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

    $('channelStrip').innerHTML = st.channels.map((c, i) => {
      const lut = LUTS[i % LUTS.length];
      return `<label class="ch-chip"><input type="checkbox" data-ch="${esc(c)}" ${app.chVis[c] ? 'checked' : ''}><i class="lut-dot" style="background:${lut.hex}"></i>${esc(st.label(c))}</label>`;
    }).join('');
    $('channelStrip').querySelectorAll('input[data-ch]').forEach((cb) => {
      cb.onchange = () => { app.chVis[cb.dataset.ch] = cb.checked; drawComposite(ctx, entry); };
    });

    drawComposite(ctx, entry);
    renderWellHist(f);
    app.currentEntry = entry;
  }

  function drawComposite(ctx, entry) {
    const st = app.st;
    const { width: w, height: h, images, res } = entry;
    const imgData = ctx.createImageData(w, h);
    const px = imgData.data;
    const splitX = app.splitRaw ? Math.floor(w / 2) : -1;
    const isBF = st.recipe.mode === 'brightfield';

    const stretches = {};
    for (const c of st.channels) {
      const im = images[c];
      const lo = PP.vision.percentile(im, 0.03);
      const hi = Math.max(lo + 50, PP.vision.percentile(im, 0.996));
      stretches[c] = { lo, span: hi - lo };
    }

    for (let i = 0; i < w * h; i++) {
      let r = 0, g = 0, b = 0;
      if (isBF) {
        const c0 = st.channels[0], { lo, span } = stretches[c0];
        const v = Math.max(0, Math.min(255, ((images[c0][i] - lo) / span) * 255));
        r = g = b = v;
      } else {
        st.channels.forEach((c, ci) => {
          if (!app.chVis[c]) return;
          const { lo, span } = stretches[c];
          const v = Math.max(0, Math.min(1, (images[c][i] - lo) / span));
          const rgb = LUTS[ci % LUTS.length].rgb;
          r += v * rgb[0]; g += v * rgb[1]; b += v * rgb[2];
        });
      }
      px[i * 4] = Math.min(255, r); px[i * 4 + 1] = Math.min(255, g); px[i * 4 + 2] = Math.min(255, b); px[i * 4 + 3] = 255;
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

    if ($('ovSpots').checked && res.spotCoords) {
      ctx.strokeStyle = '#efab00'; ctx.lineWidth = 1;
      for (const coords of Object.values(res.spotCoords)) {
        for (const [sx, sy] of coords) {
          if (splitX >= 0 && sx < splitX) continue;
          ctx.beginPath(); ctx.arc(sx + 0.5, sy + 0.5, 2.3, 0, Math.PI * 2); ctx.stroke();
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
    // Draw Random Forest brushstrokes (Emerald = Foreground, Magenta = Background)
    for (const stPt of app.rfStrokes) {
      ctx.fillStyle = stPt.cls === 1 ? 'rgba(60,235,120,0.75)' : 'rgba(240,100,210,0.75)';
      ctx.beginPath(); ctx.arc(stPt.x, stPt.y, 3.2, 0, Math.PI * 2); ctx.fill();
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
    if (app.clickMode === 'paintFG' || app.clickMode === 'paintBG') {
      app.rfStrokes.push({ x, y, cls: app.clickMode === 'paintFG' ? 1 : 0, radius: 3 });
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
    $('btnWelcomeMembrane').onclick = () => runDemo('membrane');
    $('btnStop').onclick = () => { if (app.orch) app.orch.stop(); };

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

    $('qaForm').onsubmit = async (e) => {
      e.preventDefault(); if (!app.st) return;
      const q = $('qaInput').value.trim(); if (!q) return;
      $('qaInput').value = '';
      const u = document.createElement('div'); u.className = 'qa-item user'; u.textContent = q; $('qaLog').appendChild(u);
      const a = document.createElement('div'); a.className = 'qa-item';
      if (app.model && $('optLLM').checked) {
        a.textContent = 'Thinking…'; $('qaLog').appendChild(a);
        try { a.textContent = await app.model.ask(app.st, q); } catch (_) { a.textContent = app.orch.answer(app.st, q); }
      } else { a.textContent = app.orch.answer(app.st, q); $('qaLog').appendChild(a); }
      $('qaLog').scrollTop = $('qaLog').scrollHeight;
    };

    $('btnPrevField').onclick = () => { if (!app.st) return; app.fieldIdx = (app.fieldIdx - 1 + app.st.fields.length) % app.st.fields.length; app.corrections = { missed: [], falsePos: [] }; app.rfStrokes = []; app.promptMask = null; updateLearnCount(); renderViewer(); renderPlate(); };
    $('btnNextField').onclick = () => { if (!app.st) return; app.fieldIdx = (app.fieldIdx + 1) % app.st.fields.length; app.corrections = { missed: [], falsePos: [] }; app.rfStrokes = []; app.promptMask = null; updateLearnCount(); renderViewer(); renderPlate(); };
    $('btnZoom').onclick = () => { app.zoom = app.zoom === 1 ? 2 : 1; $('btnZoom').textContent = app.zoom === 1 ? 'Zoom 2×' : 'Zoom 1×'; renderViewer(); };
    $('btnSplit').onclick = () => { app.splitRaw = !app.splitRaw; $('btnSplit').textContent = app.splitRaw ? 'Full Overlay' : 'Compare Raw'; if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); };
    ['ovNuclei', 'ovBodies', 'ovSpots', 'ovHeat'].forEach((id) => { $(id).onchange = () => { if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); }; });
    $('viewerCanvas').onclick = (e) => {
      const rect = e.target.getBoundingClientRect();
      inspectCellAt(((e.clientX - rect.left) / rect.width) * e.target.width, ((e.clientY - rect.top) / rect.height) * e.target.height);
    };
    $('btnApproveField').onclick = () => { if (!app.st) return; const f = app.st.fields[app.fieldIdx]; app.st.verdicts[f.key] = 'approved'; app.st.excluded[f.key] = false; app.orch.conclude(app.st); renderAll(); };
    $('btnExField').onclick = () => { if (!app.st) return; const f = app.st.fields[app.fieldIdx]; app.st.excluded[f.key] = !app.st.excluded[f.key]; app.st.verdicts[f.key] = app.st.excluded[f.key] ? 'excluded' : 'pending'; app.orch.conclude(app.st); renderAll(); };
    $('btnExWell').onclick = () => { if (!app.st) return; const w = app.st.fields[app.fieldIdx].well; app.st.excluded[w] = !app.st.excluded[w]; app.orch.conclude(app.st); renderAll(); };

    // Interactive AI Studio controls (Active Learning, Brushstroke RF, Prompt Click)
    $('modeInspect').onclick = () => setClickMode('inspect');
    $('modeMissed').onclick = () => setClickMode('missed');
    $('modeFP').onclick = () => setClickMode('fp');
    $('modePaintFG').onclick = () => setClickMode('paintFG');
    $('modePaintBG').onclick = () => setClickMode('paintBG');
    $('modePrompt').onclick = () => setClickMode('prompt');
    $('btnClearCorr').onclick = () => { app.corrections = { missed: [], falsePos: [] }; app.rfStrokes = []; app.promptMask = null; updateLearnCount(); $('learnMsg').textContent = ''; if (app.currentEntry) drawComposite($('viewerCanvas').getContext('2d'), app.currentEntry); };

    $('btnLearn').onclick = async () => {
      if (!app.st || !app.currentEntry) return;
      if (!app.corrections.missed.length && !app.corrections.falsePos.length) {
        $('learnMsg').textContent = 'Click "+ Missed Cell" or "− False Positive" and click on the image first.';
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
      const fgN = app.rfStrokes.filter((s) => s.cls === 1).length;
      const bgN = app.rfStrokes.filter((s) => s.cls === 0).length;
      if (!fgN || !bgN) {
        $('learnMsg').textContent = 'Paint at least 1 Foreground ("Paint FG (RF)") and 1 Background ("Paint BG (RF)") stroke on the image first.';
        return;
      }
      try {
        const entry = app.currentEntry;
        const segIm = entry.images[app.st.recipe.segChannel];
        const bank = PP.classifier.extractFeatureBank(segIm, entry.width, entry.height);
        const rf = PP.classifier.trainRandomForest(bank, app.rfStrokes, { nTrees: 12, maxDepth: 5 });
        app.rfModel = rf;
        const rec = JSON.parse(JSON.stringify(app.st.recipe));
        rec.rfModel = rf; rec.locked = true;
        const updated = await ensureFieldLoaded(app.st.fields[app.fieldIdx], rec);
        drawComposite($('viewerCanvas').getContext('2d'), updated);
        $('btnApplyRF').hidden = false;
        const msg = `Trained 10-feature Random Forest (${rf.nTrees} trees, OOB accuracy ${(rf.oobAccuracy * 100).toFixed(1)}%, ${rf.sampleCount} pixels) → preview detected ${updated.res.n} objects. Click "Apply RF to Plate" to propagate.`;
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
      setProgress(10, 'Applying trained Random Forest pixel classifier to whole plate…');
      for (let i = 0; i < app.st.fields.length; i++) {
        const f = app.st.fields[i];
        const r = await PP.measure.handle({ type: 'measure', field: f, recipe: rec, flatFields: rec.useFlatField ? app.st.flatFields : null });
        app.st.results.set(f.key, r);
        setProgress(10 + ((i + 1) / app.st.fields.length) * 85, `RF classifying ${i + 1}/${app.st.fields.length}…`);
      }
      app.orch.conclude(app.st);
      renderAll();
      setProgress(100, 'Random Forest pixel classifier applied across entire plate.');
    };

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
