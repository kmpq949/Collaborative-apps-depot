/* PhenoPilot HCI — 6-Agent Closed-Loop Autonomous Analysis Orchestrator
 * Agents: Scout (Ingestion), Optics (Illumination & Focus QC), Planner (Intent->Blueprint),
 * Vision (Self-Tuning Tournament + Adaptive Rescue), Critic (QC & Confounder Guardrails),
 * Analyst (Inference, Hits, 4PL, PCA MoA Clusters, Grounded Q&A).
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const VERSION = '2.0.0';

  const plural = (n, s, p) => `${n} ${n === 1 ? s : p || s + 's'}`;
  const fmt = (v, d = 2) => (!Number.isFinite(v) ? '—' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toPrecision(d + 1));

  const GOAL_RULES = [
    { id: 'spots', label: 'Puncta / Foci Induction', re: /foci|focus|spot|puncta|dot|γh2ax|yh2ax|gh2ax|53bp1|rad51|lc3|autophag|granule|internaliz|vesicl|endosom|lysosom|traffick/i },
    { id: 'translocation', label: 'Nuclear Translocation', re: /transloc|shuttl|nf-?κ?b|nfkb|p65|foxo|yap|taz|stat|nuclear.*cyto|cyto.*nuc|ratio/i },
    { id: 'coloc', label: 'Cross-Channel Colocalization', re: /coloc|co-?loc|overlap|lamp1|eea1|traffick|co-?stain|pearson|manders|adc/i },
    { id: 'cellcycle', label: 'DNA Content Cell Cycle', re: /cell.?cycle|dna.?content|g1|g2|s.?phase|mitot|polyploid|ploidy|arrest/i },
    { id: 'count', label: 'Cell Viability / Proliferation', re: /viabil|surviv|cytotox|toxic|kill|count|prolif|how many|cell number|nuclei/i },
    { id: 'intensity', label: 'Fluorescence Marker Intensity', re: /intensit|express|level|bright|signal|staining|ki67|cc3|caspase|ph3/i }
  ];

  function parseGoal(text) {
    const q = String(text || '');
    const hits = [];
    for (const r of GOAL_RULES) {
      const m = r.re.exec(q);
      if (m) hits.push({ id: r.id, label: r.label, at: m.index });
    }
    hits.sort((a, b) => a.at - b.at);
    return hits.length ? hits : [{ id: 'phenotype', label: 'Multi-Parametric Phenotypic Profile', at: 0 }];
  }

  function pickSample(fields, n, plateMap) {
    const picked = [];
    const add = (f) => { if (f && !picked.includes(f)) picked.push(f); };
    if (plateMap) {
      for (const role of ['neg', 'pos']) add(fields.find((f) => plateMap[f.well] && plateMap[f.well].role === role));
    }
    for (let i = 0; picked.length < Math.min(n, fields.length) && i < fields.length * 2; i++) {
      add(fields[Math.floor(((i + 0.5) * fields.length) / Math.min(n, fields.length)) % fields.length]);
    }
    for (const f of fields) if (picked.length < Math.min(n, fields.length)) add(f);
    return picked;
  }

  function expandStacks(planes, info) {
    const total = info.pages * info.bands;
    if (total <= 1) return { planes, note: null };
    if (info.bands > 1) {
      const nm = info.bands === 3 ? ['Red', 'Green', 'Blue'] : null;
      return {
        planes: planes.flatMap((p) => Array.from({ length: Math.min(info.bands, 5) }, (_, i) => Object.assign({}, p, { band: i, channel: nm ? nm[i] : p.channel + '.' + (i + 1) }))),
        note: `${info.bands}-band composite decoded as separate channels`
      };
    }
    let C = info.sizeC || 1, Z = info.sizeZ || 1, T = info.sizeT || 1, guessed = false;
    if (C * Z * T !== info.pages) {
      guessed = true;
      if (info.pages <= 5) { C = info.pages; Z = 1; T = 1; }
      else { Z = info.pages; C = 1; T = 1; }
    }
    const size = { C, Z, T }, out = [];
    for (const p of planes) {
      for (let i = 0; i < info.pages; i++) {
        let rem = i;
        const ix = {};
        for (const ax of (info.order || 'CZT')) { ix[ax] = rem % size[ax]; rem = Math.floor(rem / size[ax]); }
        out.push(Object.assign({}, p, {
          page: i,
          channel: C > 1 ? (info.names && info.names[ix.C]) || 'ch' + (ix.C + 1) : p.channel,
          z: Z > 1 ? ix.Z + 1 : p.z,
          t: T > 1 ? ix.T + 1 : p.t
        }));
      }
    }
    return { planes: out, note: `${info.pages} pages mapped to ${C}C × ${Z}Z × ${T}T${guessed ? ' (inferred)' : ''}` };
  }

  class Orchestrator {
    constructor(opts = {}) {
      this.pool = opts.pool || { run: (j) => PP.measure.handle(j) };
      this.emit = opts.emit || (() => {});
      this.approve = opts.approve || null;
      this.model = opts.model || null;
      this.stopped = false;
    }

    stop() { this.stopped = true; }
    check() { if (this.stopped) throw Object.assign(new Error('Analysis stopped by user.'), { stopped: true }); }

    log(agent, text, evidence = null, tone = 'info') {
      const entry = { agent, text, evidence, tone, at: new Date().toISOString() };
      this.trace.push(entry);
      this.emit('log', entry);
    }

    async run(input) {
      this.trace = [];
      const S = PP.stats;
      const st = (this.state = {
        version: VERSION,
        input: { goal: input.goal || '', location: input.location || '' },
        plateMap: input.plateMap || {},
        concUnit: input.concUnit || 'µM',
        excluded: Object.assign({}, input.excluded || {}),
        started: new Date().toISOString(),
        trace: this.trace,
        planner: this.model ? this.model.name : 'Deterministic Rules + Tournament',
        tournament: [],
        rescues: [],
        qc: {},
        results: new Map()
      });

      // ===================== 1. SCOUT AGENT =====================
      this.emit('phase', 'scout');
      const L = PP.layout.parse(input.entries);
      if (!L.planes.length) throw new Error('No TIFF, PNG, or JPEG microscopy images were found.');
      const meta = input.xml ? PP.layout.parseHarmonyIndex(input.xml) : { names: {}, pixelSize: null };
      const info = await this.pool.run({ type: 'inspect', src: L.planes[0].src });
      this.check();
      const ex = expandStacks(L.planes, info);
      const planes = ex.planes;
      const omeNames = {};
      if (info.names) for (const [k, v] of Object.entries(info.names)) omeNames['ch' + (+k + 1)] = v;
      const names = Object.assign({}, omeNames, meta.names, input.channelNames || {});
      let fields = PP.layout.group(planes);
      const channels = [...new Set(planes.map((p) => p.channel))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      const full = fields.filter((f) => channels.every((c) => f.channels[c]));
      const partial = fields.length - full.length;
      if (!full.length) throw new Error('No field contains all detected channels (' + channels.join(', ') + ').');
      fields = full;
      const wells = [...new Set(fields.map((f) => f.well))];
      const plates = [...new Set(fields.map((f) => f.plate))];
      const times = [...new Set(fields.map((f) => f.t))].sort((a, b) => a - b);
      const zMax = Math.max(...fields.slice(0, 40).map((f) => f.channels[channels[0]].length));
      const label = (c) => names[c] || c;
      const format = PP.layout.plateFormat(wells);

      Object.assign(st, {
        instrument: L.instrument, rule: L.rule, channels, names, label,
        fields, wells, plates, times, format, info,
        pixelSize: meta.pixelSize || info.pixelSize || null
      });
      this.log(
        'Scout',
        `Discovered ${plural(planes.length, 'plane')} across ${plural(plates.length, 'plate')}, ${plural(wells.length, 'well')}, ${plural(fields.length, 'field')}, ${plural(channels.length, 'channel')}.`,
        `Format: ${L.instrument} (${format.name}). Resolution: ${info.width}×${info.height} px, ${info.bits}-bit${st.pixelSize ? `, ${st.pixelSize.toFixed(3)} µm/px` : ''}${info.isOME ? ', OME-XML detected' : ''}.${ex.note ? ' ' + ex.note + '.' : ''}`
      );
      if (partial) this.log('Scout', `Skipped ${plural(partial, 'incomplete field')} missing ≥1 channel.`, null, 'warn');
      if (info.bits === 8) this.log('Scout', '8-bit dynamic range detected — cell counts & morphology are robust, but high-dynamic-range intensity comparisons may clip.', null, 'warn');
      if (zMax > 1) this.log('Scout', `Combining ${zMax} Z-planes via maximum intensity projection (MIP).`, null, 'info');

      // ===================== 2. OPTICS AGENT =====================
      this.emit('phase', 'optics');
      const sampleN = Math.min(fields.length, input.sampleSize || 6);
      const sample = pickSample(fields, sampleN, st.plateMap);
      st.sample = sample.map((f) => f.key);
      const seen = await Promise.all(sample.map((f) => this.pool.run({ type: 'describe', field: f, keepImages: true })));
      this.check();

      const chStats = {};
      const flatFields = {};
      let vignettingDetected = false;
      for (const c of channels) {
        const g = (k) => seen.map((r) => r.stats[c][k]);
        const cornerRatio = S.median(g('illum').map((x) => x.cornerToCenter));
        const hasVig = cornerRatio < 0.84 || cornerRatio > 1.20;
        if (hasVig) vignettingDetected = true;
        chStats[c] = {
          offset: Math.min(...g('offset')),
          noise: S.median(g('noise')),
          snr: S.median(g('snr')),
          saturated: Math.max(...g('saturated')),
          nucLike: S.mean(g('nucLike')),
          bright: g('bright').filter(Boolean).length > seen.length / 2,
          diam: S.median(g('diam')),
          spotNoise: S.median(g('spotNoise')),
          focus: S.median(g('focus')),
          cornerToCenter: +cornerRatio.toFixed(3),
          vignetting: hasVig
        };
        if (hasVig && seen.length >= 3) {
          flatFields[c] = PP.vision.estimateFlatField(seen.map((r) => r.images[c]), seen[0].width, seen[0].height);
        }
      }
      st.channelStats = chStats;
      st.flatFields = flatFields;
      st.vignettingDetected = vignettingDetected;

      this.log(
        'Optics',
        `Inspected ${plural(sample.length, 'representative field')} for SNR, saturation, focus & illumination flatness.`,
        channels.map((c) => `${label(c)}: SNR ${chStats[c].snr.toFixed(0)}, focus ${chStats[c].focus.toFixed(2)}, corner/center ${chStats[c].cornerToCenter.toFixed(2)}${chStats[c].vignetting ? ' (vignetting)' : ''}`).join('\n'),
        vignettingDetected ? 'warn' : 'info'
      );
      for (const c of channels) {
        if (chStats[c].saturated > 0.002) {
          this.log('Optics', `${label(c)} shows ${(chStats[c].saturated * 100).toFixed(2)}% saturated pixels.`, 'Peak fluorescence intensities may be underestimated.', 'warn');
        }
      }
      if (vignettingDetected) {
        this.log('Optics', `Detected illumination vignetting across sample fields. ${input.useFlatField ? 'Applying retrospective flat-field correction.' : 'Preserving raw pixel intensities (flat-field toggle available in Settings).'}`, null, 'warn');
      }

      // ===================== 3. PLANNER AGENT =====================
      this.emit('phase', 'plan');
      let goals = parseGoal(st.input.goal);
      let recipe;
      if (input.recipe) {
        recipe = JSON.parse(JSON.stringify(input.recipe));
        recipe.locked = true;
        this.log('Planner', 'Loaded locked assay recipe for exact cross-plate reproducibility.', `Nuclei: ${label(recipe.segChannel)} (${recipe.seg.method}, ${recipe.seg.diam} px)`);
      } else {
        recipe = await this.planRecipe(goals, chStats, seen, input, label, channels);
      }
      this.check();
      st.recipe = recipe;
      st.goals = goals;

      if (this.approve) {
        const ok = await this.approve(recipe, st);
        if (ok === false) { this.stop(); this.check(); }
      }

      // ===================== 4. VISION AGENT (Full Plate + Adaptive Rescue) =====================
      this.emit('phase', 'measure');
      const total = fields.length;
      const doneArr = [];
      let completed = 0;
      const concurrency = Math.max(1, Math.min(4, this.pool.size || 2));
      const queue = fields.slice();
      const baseline = recipe.tournamentWinner ? recipe.tournamentWinner.score.total : 0.55;

      const workerLoop = async () => {
        while (queue.length) {
          this.check();
          const f = queue.shift();
          const r = await this.pool.run({
            type: 'measure',
            field: f,
            recipe,
            flatFields: recipe.useFlatField ? flatFields : null,
            baselineScore: baseline
          });
          st.results.set(f.key, r);
          if (r.rescued) st.rescues.push({ key: f.key, well: f.well, field: f.field, note: r.rescueNote });
          doneArr.push(r);
          completed++;
          this.emit('progress', { done: completed, total, well: f.well, rescued: st.rescues.length });
        }
      };
      await Promise.all(Array.from({ length: concurrency }, workerLoop));
      this.check();

      this.log(
        'Vision',
        `Segmented & measured ${plural(total, 'field')} (${doneArr.reduce((s, r) => s + r.n, 0).toLocaleString('en-US')} total cells).`,
        st.rescues.length ? `${plural(st.rescues.length, 'field')} triggered adaptive self-healing rescue segmentation.` : 'All fields maintained calibration quality within tolerance.',
        st.rescues.length ? 'warn' : 'info'
      );

      // ===================== 5. CRITIC & ANALYST AGENTS =====================
      this.conclude(st);
      st.finished = new Date().toISOString();
      this.emit('phase', 'done');
      return st;
    }

    async planRecipe(goals, chStats, seen, input, label, channels) {
      // Optional LLM guidance (never sends images or file paths)
      let llmPlan = null;
      if (this.model && this.model.plan) {
        try {
          llmPlan = await this.model.plan(this.state, goals);
          this.log('Planner', `${this.model.name} refined the assay blueprint.`, llmPlan.rationale || '');
        } catch (e) {
          this.log('Planner', `LLM planner unavailable (${e.message}); falling back to deterministic rules.`, null, 'warn');
        }
      }

      const nucRe = /hoechst|dapi|draq|nuc|blue|syto/i;
      const bodyRe = /tubulin|actin|phalloidin|cellmask|membrane|cyto|wga|cellbrite|far.?red|fitc.*mem/i;
      const spotRe = /h2ax|53bp1|rad51|foci|spot|lc3|puncta|lamp1|eea1|adc|cargo|green|fitc|gfp/i;
      const transRe = /nf.?k?b|p65|foxo|yap|taz|stat|transloc/i;

      let segChannel = llmPlan && channels.includes(llmPlan.segChannel) ? llmPlan.segChannel :
        channels.find((c) => nucRe.test(label(c))) ||
        channels.slice().sort((a, b) => chStats[b].nucLike - chStats[a].nucLike)[0];
      const other = channels.filter((c) => c !== segChannel);
      const bodyChannel = other.find((c) => bodyRe.test(label(c))) || null;

      let targetChannel = llmPlan && other.includes(llmPlan.targetChannel) ? llmPlan.targetChannel :
        other.find((c) => (goals[0].id === 'translocation' ? transRe : spotRe).test(label(c))) ||
        other.find((c) => c !== bodyChannel) ||
        other[0] || null;

      const spots = [];
      if (targetChannel && (goals.some((g) => g.id === 'spots' || g.id === 'coloc' || g.id === 'phenotype'))) {
        // Compute a single plate-wide DoG threshold from sample statistics at diffraction-limited spot scale
        const sn = chStats[targetChannel].spotNoise || 80;
        spots.push({ channel: targetChannel, thresh: +(sn * 0.85).toFixed(1), s1: 0.65, s2: 1.65 });
      }
      const colocPairs = [];
      if (other.length >= 2 && goals.some((g) => g.id === 'coloc' || g.id === 'phenotype')) {
        colocPairs.push([other[0], other[1]]);
      } else if (targetChannel && bodyChannel && goals.some((g) => g.id === 'coloc')) {
        colocPairs.push([targetChannel, bodyChannel]);
      }

      // Run 12-candidate Self-Tuning Segmentation Tournament on up to 3 sample fields
      const baseDiam = Number(input.diameter) || Math.round(Math.max(10, Math.min(48, chStats[segChannel].diam || 18)));
      const candidates = [
        { method: 'otsu', scale: 0.9, split: 0.9, diam: baseDiam },
        { method: 'otsu', scale: 1.0, split: 1.0, diam: baseDiam },
        { method: 'otsu', scale: 1.15, split: 1.0, diam: baseDiam },
        { method: 'li', scale: 0.85, split: 0.95, diam: baseDiam },
        { method: 'li', scale: 1.0, split: 1.0, diam: baseDiam },
        { method: 'li', scale: 1.15, split: 1.1, diam: baseDiam },
        { method: 'triangle', scale: 1.0, split: 1.0, diam: baseDiam },
        { method: 'triangle', scale: 1.25, split: 1.0, diam: baseDiam },
        { method: 'local', scale: 0.85, split: 0.95, diam: baseDiam },
        { method: 'local', scale: 1.05, split: 1.0, diam: baseDiam },
        { method: 'otsu', scale: 1.0, split: 1.0, diam: Math.max(8, Math.round(baseDiam * 0.78)) },
        { method: 'otsu', scale: 1.0, split: 1.0, diam: Math.min(60, Math.round(baseDiam * 1.25)) }
      ];

      const tourFields = seen.slice(0, Math.min(3, seen.length));
      const results = [];
      for (const cfg of candidates) {
        let sum = 0, sols = 0, cons = 0, edge = 0, cont = 0, plaus = 0, cov = 0, cnt = 0;
        for (const sf of tourFields) {
          const im = sf.images[segChannel];
          const seg = PP.vision.segmentNuclei(im, sf.width, sf.height, cfg);
          const sc = PP.vision.scoreMask(seg.labels, seg.count, im, sf.width, sf.height, cfg.diam);
          sum += sc.total; sols += sc.solidity; cons += sc.consistency; edge += sc.edgeAlign; cont += sc.contrast; plaus += sc.plausibility; cov += sc.coverage; cnt += sc.count;
        }
        const k = tourFields.length || 1;
        results.push({
          cfg,
          score: {
            total: +(sum / k).toFixed(4),
            solidity: +(sols / k).toFixed(3),
            consistency: +(cons / k).toFixed(3),
            edgeAlign: +(edge / k).toFixed(3),
            contrast: +(cont / k).toFixed(3),
            plausibility: +(plaus / k).toFixed(3),
            coverage: +(cov / k).toFixed(3),
            avgCount: Math.round(cnt / k)
          }
        });
      }
      results.sort((a, b) => b.score.total - a.score.total);
      this.state.tournament = results;
      const win = results[0];

      const offsets = {};
      for (const c of channels) offsets[c] = chStats[c].offset;

      this.log(
        'Planner',
        `Blueprint: ${goals.map((g) => g.label).join(' + ')}. Nuclei=${label(segChannel)}${targetChannel ? `, Target=${label(targetChannel)}` : ''}${bodyChannel ? `, Body=${label(bodyChannel)}` : ''}.`,
        `Tournament winner across ${results.length} configs: ${win.cfg.method} (scale ${win.cfg.scale}, diam ${win.cfg.diam} px) — self-score ${win.score.total.toFixed(3)} vs runner-up ${results[1].score.total.toFixed(3)}.`
      );

      return {
        segChannel,
        bodyChannel,
        targetChannel,
        seg: Object.assign({}, win.cfg),
        offsets,
        spots,
        colocPairs,
        useFlatField: !!input.useFlatField,
        primaryGoal: goals[0].id,
        tournamentWinner: win,
        locked: false
      };
    }

    /** Recompute QC, well aggregation, Z', SSMD, FDR hits, confounders, 4PL, PCA & executive narrative. */
    conclude(st) {
      const S = PP.stats;
      this.emit('phase', 'critic');

      // 1. Field-level QC (Focus + Low Cell Count + Extreme Outliers)
      const focuses = st.fields.map((f) => st.results.get(f.key).focus).filter(Number.isFinite);
      const medFocus = S.median(focuses) || 0.01;
      const madFocus = 1.4826 * S.mad(focuses) || medFocus * 0.2;
      const counts = st.fields.map((f) => st.results.get(f.key).n);
      const medCount = S.median(counts) || 1;
      const qc = {};
      let blurredN = 0, lowN = 0, crowdN = 0;

      for (const f of st.fields) {
        const r = st.results.get(f.key);
        const flags = [];
        let fail = false;
        const focusFloor = Math.min(medFocus * 0.72, Math.max(medFocus * 0.42, medFocus - 4.5 * madFocus));
        if (r.focus < focusFloor) {
          flags.push('out-of-focus'); fail = true; blurredN++;
        }
        if (r.n === 0) { flags.push('empty'); fail = true; lowN++; }
        else if (r.n < Math.max(4, medCount * 0.22)) { flags.push('low-count'); lowN++; }
        else if (r.n > medCount * 2.4 && r.n > 80) { flags.push('crowded'); crowdN++; }
        if (r.rescued) flags.push('rescued');
        qc[f.key] = { fail, flags, focus: +r.focus.toFixed(4), count: r.n, score: r.score.total };
      }
      st.qc = qc;
      st.qcStats = { medFocus: +medFocus.toFixed(4), blurredN, lowN, crowdN, rescuedN: st.rescues.length, passedN: st.fields.length - blurredN };

      // 2. Define available readouts
      const L = st.label, R = st.recipe;
      const readouts = [{ id: 'count', label: 'Cell Count', unit: 'cells/field', desc: 'Segmented nuclei per field' }];
      if (R.targetChannel) {
        if ((R.spots || []).some((s) => s.channel === R.targetChannel)) {
          readouts.push({ id: `${R.targetChannel}|spots`, label: `${L(R.targetChannel)} Foci / Cell`, unit: 'spots', desc: 'Mean nuclear DoG spots per cell' });
          readouts.push({ id: `${R.targetChannel}|spotInt`, label: `${L(R.targetChannel)} Spot Intensity`, unit: 'AU', desc: 'Integrated DoG intensity per cell' });
        }
        readouts.push({ id: `${R.targetChannel}|ncRatio`, label: `${L(R.targetChannel)} Nuc:Cyto Ratio`, unit: 'ratio', desc: 'Nuclear to cytoplasmic mean intensity ratio' });
        readouts.push({ id: `${R.targetChannel}|nucMean`, label: `${L(R.targetChannel)} Nuclear Intensity`, unit: 'AU', desc: 'Mean nuclear intensity (bg-subtracted)' });
      }
      for (const pair of (R.colocPairs || [])) {
        const key = `${pair[0]}~${pair[1]}`;
        readouts.push({ id: `coloc|${key}|pearson`, label: `${L(pair[0])}~${L(pair[1])} Pearson r`, unit: 'r', desc: 'Cross-channel correlation coefficient' });
        readouts.push({ id: `coloc|${key}|m1`, label: `${L(pair[0])}~${L(pair[1])} Manders M1`, unit: 'M1', desc: 'Fraction of ChA overlapping ChB' });
      }
      readouts.push({ id: `${R.segChannel}|nucInt`, label: `${L(R.segChannel)} DNA Content`, unit: 'AU', desc: 'Integrated nuclear stain intensity' });
      readouts.push({ id: 'area', label: 'Nuclear Area', unit: 'px²', desc: 'Median nuclear cross-sectional area' });
      readouts.push({ id: 'solidity', label: 'Nuclear Solidity', unit: '0–1', desc: 'Shape compactness & integrity' });
      readouts.push({ id: 'focus', label: 'Focus Score', unit: 'idx', desc: 'Normalized Tenengrad + Laplacian sharpness' });

      let primary = 'count';
      if (R.primaryGoal === 'spots' && readouts.some((d) => d.id.endsWith('|spots'))) primary = readouts.find((d) => d.id.endsWith('|spots')).id;
      else if (R.primaryGoal === 'translocation' && readouts.some((d) => d.id.endsWith('|ncRatio'))) primary = readouts.find((d) => d.id.endsWith('|ncRatio')).id;
      else if (R.primaryGoal === 'coloc' && readouts.some((d) => d.id.startsWith('coloc|'))) primary = readouts.find((d) => d.id.startsWith('coloc|')).id;
      else if (R.primaryGoal === 'cellcycle') primary = `${R.segChannel}|nucInt`;
      else if (R.primaryGoal === 'intensity' && R.targetChannel) primary = `${R.targetChannel}|nucMean`;
      else if (R.targetChannel && readouts.some((d) => d.id.endsWith('|spots'))) primary = readouts.find((d) => d.id.endsWith('|spots')).id;

      // 3. Aggregate fields -> wells (well is the true biological replicate)
      const groups = new Map();
      for (const f of st.fields) {
        const gk = `${f.plate}::${f.well}::t${f.t}`;
        if (!groups.has(gk)) groups.set(gk, { key: gk, plate: f.plate, well: f.well, t: f.t, fields: [], used: [], info: st.plateMap[f.well] || { role: 'sample', compound: '', conc: null } });
        const g = groups.get(gk);
        g.fields.push(f);
        if (!st.excluded[f.key] && !st.excluded[f.well] && !qc[f.key].fail) g.used.push(f);
      }

      const rows = [...groups.values()].sort((a, b) => a.plate.localeCompare(b.plate) || a.t - b.t || a.well.localeCompare(b.well));
      for (const g of rows) {
        g.v = {}; g.z = {}; g.p = {}; g.q = {}; g.cells = 0; g.isEdge = PP.layout.isEdgeWell(g.well, st.format);
        if (!g.used.length) continue;
        g.cells = g.used.reduce((s, f) => s + st.results.get(f.key).n, 0);
        g.v.count = S.mean(g.used.map((f) => st.results.get(f.key).n));
        g.v.focus = S.mean(g.used.map((f) => st.results.get(f.key).focus));
        const colAvg = (colName) => {
          const vals = [];
          for (const f of g.used) {
            const r = st.results.get(f.key);
            const idx = r.cols.indexOf(colName);
            if (idx >= 0) for (let i = 0; i < r.n; i++) vals.push(r.data[idx][i]);
          }
          return colName === 'area' || colName === 'solidity' ? S.median(vals) : S.mean(vals);
        };
        for (const d of readouts) {
          if (d.id === 'count' || d.id === 'focus') continue;
          if (d.id.startsWith('coloc|')) {
            const [, key, metric] = d.id.split('|');
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).coloc[key] || {})[metric]));
          } else {
            g.v[d.id] = colAvg(d.id);
          }
        }
        // Cell cycle sub-populations proxy from DNA content
        const dnaIdx = st.results.get(g.used[0].key).cols.indexOf(`${R.segChannel}|nucInt`);
        if (dnaIdx >= 0) g.dnaCol = `${R.segChannel}|nucInt`;
      }

      // 4. Normalization, Z', SSMD, BH-FDR per readout
      this.emit('phase', 'analyst');
      const negRows = rows.filter((g) => g.info.role === 'neg' && g.used.length);
      const posRows = rows.filter((g) => g.info.role === 'pos' && g.used.length);
      const exploratory = negRows.length < 3;
      const zMetrics = {};

      for (const d of readouts) {
        const ref = exploratory ? rows.filter((g) => g.used.length).map((g) => g.v[d.id]) : negRows.map((g) => g.v[d.id]);
        const rz = S.robustZ(rows.map((g) => g.v[d.id]), ref);
        const ps = rz.z.map((zv) => S.zToP(zv));
        const qs = S.bhFDR(ps);
        rows.forEach((g, i) => { g.z[d.id] = +rz.z[i].toFixed(3); g.p[d.id] = ps[i]; g.q[d.id] = qs[i]; });
        zMetrics[d.id] = {
          zPrime: S.zPrime(posRows.map((g) => g.v[d.id]), negRows.map((g) => g.v[d.id])),
          ssmd: S.ssmd(posRows.map((g) => g.v[d.id]), negRows.map((g) => g.v[d.id])),
          sb: S.signalToBg(posRows.map((g) => g.v[d.id]), negRows.map((g) => g.v[d.id])),
          negMed: rz.med
        };
      }

      // 5. Confounder-Aware Hit Triage (Selective Active vs Cytotoxic Confounded)
      const hits = [], hitClasses = {};
      const negCountMed = Math.max(1, zMetrics.count ? zMetrics.count.negMed : medCount);
      for (const g of rows) {
        if (!g.used.length) { hitClasses[g.key] = 'excluded'; continue; }
        const zp = g.z[primary];
        const viaRatio = (g.v.count || 0) / negCountMed;
        const isActive = Number.isFinite(zp) && Math.abs(zp) >= 3.0;
        const isToxic = viaRatio < 0.62;
        if (isActive && !isToxic) { hitClasses[g.key] = 'selective'; if (g.info.role === 'sample') hits.push(g.key); }
        else if (isActive && isToxic) { hitClasses[g.key] = 'cytotoxic-hit'; }
        else if (!isActive && isToxic) { hitClasses[g.key] = 'toxic-only'; }
        else { hitClasses[g.key] = 'inactive'; }
      }
      const confoundedHits = rows.filter((g) => hitClasses[g.key] === 'cytotoxic-hit' && g.info.role === 'sample');

      // 6. Edge-effect positional audit
      const edgeTest = S.edgeEffectTest(
        rows.filter((g) => g.used.length && g.isEdge).map((g) => g.v[primary]),
        rows.filter((g) => g.used.length && !g.isEdge).map((g) => g.v[primary])
      );

      // 7. Dose-Response 4PL Curve Fitting per compound
      const compounds = [...new Set(rows.filter((g) => g.info.compound && g.info.conc !== null && g.used.length).map((g) => g.info.compound))];
      const fits = compounds.map((compound) => {
        const sub = rows.filter((g) => g.info.compound === compound && g.info.conc !== null && g.used.length);
        const f = S.fit4PL(sub.map((g) => g.info.conc), sub.map((g) => g.v[primary]), 45);
        return Object.assign({ compound, n: sub.length, concUnit: st.concUnit }, f);
      });

      // 8. PCA + K-Means MoA Phenotypic Clustering
      const featIds = readouts.map((d) => d.id).filter((id) => id !== 'focus');
      const validRows = rows.filter((g) => g.used.length && featIds.every((id) => Number.isFinite(g.v[id])));
      const pcaRes = validRows.length >= 4 ? S.pca(validRows.map((g) => featIds.map((id) => g.v[id])), readouts.filter((d) => d.id !== 'focus').map((d) => d.label)) : null;
      let clusters = [];
      if (pcaRes) {
        const k = Math.min(4, Math.max(2, Math.round(Math.sqrt(validRows.length / 4))));
        clusters = S.kmeans(pcaRes.coords, k);
        validRows.forEach((g, i) => { g.pc = pcaRes.coords[i]; g.cluster = clusters[i]; });
      }

      // 9. Critic Audit & Executive Findings
      const primObj = readouts.find((d) => d.id === primary);
      const pm = zMetrics[primary];
      const findings = [];
      const activeFit = fits.filter((f) => f.ok).sort((a, b) => a.ec50 - b.ec50)[0];
      const zpStr = Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A';

      findings.push({
        tone: hits.length ? 'ok' : 'info',
        text: hits.length
          ? `Identified ${plural(hits.length, 'selective active hit')} on ${primObj.label} (|z| ≥ 3, viability ≥ 62%)${activeFit ? `; top potency ${activeFit.compound} EC50 = ${fmt(activeFit.ec50, 2)} ${st.concUnit}` : ''}.`
          : `No selective active hits crossed |z| ≥ 3 on ${primObj.label} with preserved viability.`,
        evidence: `${exploratory ? 'Exploratory (plate median baseline — add ≥3 neg controls for formal Z′).' : `Assay Z′ = ${zpStr}, SSMD = ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(2) : '—'}, S/B = ${Number.isFinite(pm.sb) ? pm.sb.toFixed(2) : '—'}.`}`
      });

      if (confoundedHits.length) {
        findings.push({
          tone: 'warn',
          text: `Confounder Alert: ${plural(confoundedHits.length, 'apparent hit')} coincided with ≥38% cell loss.`,
          evidence: `Wells ${confoundedHits.slice(0, 6).map((g) => g.well + (g.info.compound ? ` (${g.info.compound})` : '')).join(', ')} may reflect acute cytotoxicity/nuclear condensation rather than specific target activity.`
        });
      }
      if (blurredN) {
        const bw = [...new Set(st.fields.filter((f) => qc[f.key].flags.includes('out-of-focus')).map((f) => f.well))];
        findings.push({
          tone: 'warn',
          text: `Auto-excluded ${plural(blurredN, 'out-of-focus field')} (${bw.slice(0, 6).join(', ')}).`,
          evidence: `Focus score dropped below 42% of plate median (${medFocus.toFixed(2)}).`
        });
      }
      if (edgeTest.flagged) {
        findings.push({
          tone: 'warn',
          text: `Positional Edge Effect Detected (p = ${edgeTest.pValue}).`,
          evidence: `Border well median ${fmt(edgeTest.borderMedian)} vs interior ${fmt(edgeTest.interiorMedian)} (shift ${edgeTest.shiftZ}σ). Inspect outer rows/columns before hit nomination.`
        });
      }
      if (Number.isFinite(pm.zPrime)) {
        const q = pm.zPrime >= 0.5 ? 'HTS-Ready (Excellent)' : pm.zPrime >= 0 ? 'Marginal (Usable with caution)' : 'Poor Separation (Do not rank hits alone)';
        findings.push({
          tone: pm.zPrime >= 0.5 ? 'ok' : 'warn',
          text: `Assay QC Verdict: ${q} (Z′ = ${zpStr}).`,
          evidence: `Based on ${negRows.length} negative and ${posRows.length} positive control wells.`
        });
      }
      if (st.rescues.length) {
        findings.push({
          tone: 'warn',
          text: `Adaptive rescue re-segmented ${plural(st.rescues.length, 'difficult field')}.`,
          evidence: st.rescues.slice(0, 4).map((r) => `${r.well} f${r.field}: ${r.note}`).join('; ')
        });
      }
      if (pcaRes) {
        const topLoad = pcaRes.loadings.slice().sort((a, b) => Math.abs(b.pc1) - Math.abs(a.pc1)).slice(0, 2);
        findings.push({
          tone: 'info',
          text: `Phenotypic PCA captures ${((pcaRes.varExp[0] + pcaRes.varExp[1]) * 100).toFixed(0)}% of variance across ${validRows.length} wells.`,
          evidence: `PC1 driven by ${topLoad.map((l) => `${l.name} (${l.pc1 > 0 ? '+' : ''}${l.pc1})`).join(', ')}.`
        });
      }

      st.summary = {
        readouts, primary, rows, exploratory, zMetrics,
        hits, hitClasses, confoundedHits: confoundedHits.map((g) => g.key),
        edgeTest, fits, pca: pcaRes, findings, negCountMed
      };
      this.log('Critic', `QC Audit: ${passedStr(st.qcStats)}, ${confoundedHits.length} cytotoxic confounder(s)${edgeTest.flagged ? ', edge drift flagged' : ''}.`, null, confoundedHits.length || edgeTest.flagged || blurredN ? 'warn' : 'info');
      this.log('Analyst', findings[0].text, findings[0].evidence);
    }

    /** Deterministic grounded natural-language Q&A referencing actual computed numbers. */
    answer(st, question) {
      const q = String(question || '').toLowerCase();
      const s = st.summary;
      const prim = s.readouts.find((d) => d.id === s.primary);
      const pm = s.zMetrics[s.primary];
      const topSelective = s.rows.filter((g) => s.hitClasses[g.key] === 'selective' && g.info.role === 'sample').sort((a, b) => Math.abs(b.z[s.primary]) - Math.abs(a.z[s.primary]));
      const toxicHits = s.rows.filter((g) => s.hitClasses[g.key] === 'cytotoxic-hit');

      if (/toxic|cytotox|viabil|kill|confound/.test(q)) {
        if (!toxicHits.length) return `No hits are currently flagged as cytotoxic confounders. All ${s.hits.length} selective active hit(s) maintain ≥62% viability relative to negative controls (median ${Math.round(s.negCountMed)} cells/field).`;
        return `Yes — ${plural(toxicHits.length, 'well')} show high ${prim.label} alongside ≥38% cell loss (potential nuclear condensation or debris artifact): ${toxicHits.slice(0, 6).map((g) => `${g.well} (${g.info.compound || 'sample'}, ${Math.round(g.v.count)} cells, z=${g.z[s.primary].toFixed(1)})`).join('; ')}. Prioritize selective hits such as ${topSelective.slice(0, 3).map((g) => g.well).join(', ') || 'none'} instead.`;
      }
      if (/ec50|ic50|dose|potenc|curve/.test(q)) {
        const ok = s.fits.filter((f) => f.ok);
        const no = s.fits.filter((f) => !f.ok);
        const lines = ok.map((f) => `${f.compound}: EC50 = ${fmt(f.ec50, 2)} ${f.concUnit} (95% CI ${fmt(f.ci[0], 2)}–${fmt(f.ci[1], 2)}, Hill ${f.hill.toFixed(2)}, R²=${f.r2.toFixed(2)})`);
        if (no.length) lines.push(`No valid curve fit for: ${no.map((f) => `${f.compound} (${f.reason})`).join('; ')}`);
        return lines.length ? lines.join('\n') : 'No dose-response compound series with ≥5 unique concentrations were found in the plate map.';
      }
      if (/qc|focus|blur|edge|qualit|z'|z-prime|zprime/.test(q)) {
        return `Assay Z′ = ${Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A'}, SSMD = ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(2) : 'N/A'}, S/B = ${Number.isFinite(pm.sb) ? pm.sb.toFixed(2) : 'N/A'}. ${st.qcStats.blurredN} field(s) failed focus QC; ${st.rescues.length} field(s) were adaptively rescued. Edge effect check: ${s.edgeTest.flagged ? `FLAGGED (p=${s.edgeTest.pValue}, shift ${s.edgeTest.shiftZ}σ)` : 'clean / not significant'}.`;
      }
      if (/pc1|pc2|pca|cluster|moa|drive/.test(q)) {
        if (!s.pca) return 'PCA requires at least 4 valid wells with complete multi-parametric profiles.';
        const top1 = s.pca.loadings.slice().sort((a, b) => Math.abs(b.pc1) - Math.abs(a.pc1)).slice(0, 3);
        const top2 = s.pca.loadings.slice().sort((a, b) => Math.abs(b.pc2) - Math.abs(a.pc2)).slice(0, 3);
        return `PC1 (${(s.pca.varExp[0] * 100).toFixed(0)}% var) is driven by: ${top1.map((l) => `${l.name} (${l.pc1})`).join(', ')}.\nPC2 (${(s.pca.varExp[1] * 100).toFixed(0)}% var) is driven by: ${top2.map((l) => `${l.name} (${l.pc2})`).join(', ')}.`;
      }
      if (/leader|summary|deck|exec|recommend|next/.test(q)) {
        const bestFit = s.fits.filter((f) => f.ok).sort((a, b) => a.ec50 - b.ec50)[0];
        return `Executive Brief: Across ${st.wells.length} wells (${st.fields.length} fields, ${st.qcStats.passedN} passing focus QC), Z′=${Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A'} on ${prim.label}. We identified ${s.hits.length} selective active hit(s)${bestFit ? ` led by ${bestFit.compound} (EC50 ${fmt(bestFit.ec50, 2)} ${bestFit.concUnit})` : ''}${toxicHits.length ? `, while flagging ${toxicHits.length} cytotoxic confounder(s) to prevent false positives` : ''}. Next step: confirm top selective hits on an independent biological replicate using the exported locked Recipe JSON.`;
      }
      if (topSelective.length) {
        return `Top selective hits on ${prim.label}: ${topSelective.slice(0, 5).map((g) => `${g.well}${g.info.compound ? ` (${g.info.compound}${g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : ''})` : ''}: ${fmt(g.v[s.primary])} (z=${g.z[s.primary].toFixed(1)}, q=${g.q[s.primary].toExponential(1)}, ${Math.round(g.v.count)} cells)`).join('; ')}.`;
      }
      return s.findings[0].text + ' ' + s.findings[0].evidence;
    }
  }

  function passedStr(qs) { return `${qs.passedN}/${qs.passedN + qs.blurredN} fields passed focus QC`; }

  PP.agents = { Orchestrator, parseGoal, pickSample, expandStacks, fmt, VERSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
