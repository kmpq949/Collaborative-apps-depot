/* PhenoPilot HCI v4.0 — 6-Agent Autonomous Closed-Loop Orchestrator
 *   - 15 biological & optical assay domains: Foci/Spots, Closed-Loop Membranes, True 3D Spheroids & Volumetric
 *     Morphometry, Brightfield Organoids, Mitochondrial Networks & Mitophagy, ADC Trafficking, 4D Lineage Tracking,
 *     Single-Cell Responders & 4-Phase Cell Cycle, Bliss/HSA Drug Synergy, Cell Painting MoA, Translocation & Coloc,
 *     Neurite Outgrowth & Sholl, Multiplexed Spatial Microenvironment, Super-Resolution FRC/DBSCAN, FRAP & Ca2+ Spikes
 *   - Closed-Loop Self-Critique A/B Experimentation, Sandboxed Custom Metrics, Autonomous Experimental Design Advisor
 *   - Cryptographic SHA-256 FAIR Provenance Audit, Doubtful Field Review Queue, Multi-Part Question Decomposition
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const VERSION = '5.0.0';

  const plural = (n, s, p) => `${n} ${n === 1 ? s : p || s + 's'}`;
  const fmt = (v, d = 2) => (!Number.isFinite(v) ? '—' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toPrecision(d + 1));

  const GOAL_RULES = [
    { id: 'spheroid', label: '3D Spheroid Penetration & Morphometry', re: /3d|spheroid|penetrat|depth|z.?stack|attenuat|core.*rim|sphericit|lumen/i },
    { id: 'wound', label: 'Brightfield Scratch / Wound-Healing', re: /wound|scratch|confluen|gap.?clos|incucyte/i },
    { id: 'organoid', label: 'Brightfield Organoid Growth', re: /organoid|brightfield|label.?free|phase.?contrast|transmitted/i },
    { id: 'fret', label: 'FRET & Ratiometric Biosensor', re: /\bfret\b|ratiometr|biosensor|\bflim\b|phasor|donor.*acceptor/i },
    { id: 'neurite', label: 'Neurite Outgrowth & Sholl', re: /neurit|axon|dendrit|sholl|synap|vascul|sprout/i },
    { id: 'spatial', label: 'Spatial Tissue Microenvironment', re: /spatial|microenv|infiltrat|ripley|neighbor|codex|cycif|tumor.*immune|stroma/i },
    { id: 'superres', label: 'Super-Resolution FRC & Clustering', re: /super.?res|frc|fourier.?ring|resolution.?qc|smlm|storm|dbscan|chromatic/i },
    { id: 'functional', label: 'Functional Kinetics (FRAP / Ca²⁺)', re: /frap|recover|bleach|calcium|ca2|spike|oscillat|voltage/i },
    { id: 'membrane', label: 'Closed-Loop Membrane Tracing', re: /membrane|cellbrite|cellmask|plasma.?mem|surface.?stain|cy7/i },
    { id: 'organelle', label: 'Organelle Network & Mitophagy', re: /mitochond|mitophag|network|filament|fragment|tmre|uncoupl|fusion|organelle/i },
    { id: 'adc', label: 'ADC Uptake & Trafficking', re: /\badc\b|internaliz|uptake|kinetics|half.?time|t1\/2|traffick|endosom|lysosom/i },
    { id: 'fate', label: '4D Live-Cell Lineage & Fate', re: /divis|live.?cell|time.?lapse|fate|track|lineage|migrat|died|death.?rate|apoptos.*time/i },
    { id: 'synergy', label: 'Drug Combination Synergy', re: /synerg|combinat|bliss|\bhsa\b|loewe|\bzip\b|drug.?grid|pair/i },
    { id: 'painting', label: 'Cell Painting Mechanism Matching', re: /cell.?paint|mechanism|\bmoa\b|reference.?match|blinded|grit/i },
    { id: 'spots', label: 'Puncta / Foci Induction', re: /foci|focus|spot|puncta|dot|γh2ax|yh2ax|gh2ax|53bp1|rad51|lc3|granule|vesicl/i },
    { id: 'translocation', label: 'Nuclear Translocation', re: /transloc|shuttl|nf-?κ?b|nfkb|p65|foxo|yap|taz|stat|nuclear.*cyto|cyto.*nuc/i },
    { id: 'coloc', label: 'Cross-Channel Colocalization', re: /coloc|co-?loc|overlap|lamp1|eea1|co-?stain|pearson|manders/i },
    { id: 'cellcycle', label: 'Cell Cycle & Responders', re: /cell.?cycle|dna.?content|g1|g2|s.?phase|edu|ph3|mitot|responder|resistant|subpop/i },
    { id: 'count', label: 'Cell Viability / Proliferation', re: /viabil|surviv|cytotox|toxic|kill|count|prolif|how many|cell number|nuclei/i },
    { id: 'intensity', label: 'Fluorescence Marker Intensity', re: /intensit|express|level|bright|signal|staining|ki67|cc3|caspase/i }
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
      this.askZStep = opts.askZStep || null;
      this.model = opts.model || null;
      this.stopped = false;
    }

    stop() {
      this.stopped = true;
      if (this.pool && this.pool.terminate) this.pool.terminate();
    }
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
        verdicts: Object.assign({}, input.verdicts || {}),
        started: new Date().toISOString(),
        trace: this.trace,
        planner: this.model ? this.model.name : 'Deterministic Rules + Tournament',
        tournament: [],
        rescues: [],
        damagedFiles: [],
        qc: {},
        results: new Map()
      });

      // ===================== 1. SCOUT AGENT =====================
      this.emit('phase', 'scout');
      const L = PP.layout.parse(input.entries);
      if (!L.planes.length) throw new Error('No TIFF, PNG, or JPEG microscopy images were found at this location.');
      const meta = input.xml ? PP.layout.parseHarmonyIndex(input.xml) : { names: {}, pixelSize: null, zStep: null, na: null, scope: null };

      // Find first readable plane (resilient to a damaged first file!)
      let info = null;
      for (const pl of L.planes.slice(0, 12)) {
        this.check();
        try { info = await this.pool.run({ type: 'inspect', src: pl.src }); break; }
        catch (e) { st.damagedFiles.push({ path: pl.path, error: e.message || String(e) }); }
      }
      if (!info) throw new Error('All inspected image files appear damaged or unreadable.');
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
      const zMax = Math.max(...fields.slice(0, 50).map((f) => f.channels[channels[0]].length));
      const label = (c) => names[c] || c;
      const format = PP.layout.plateFormat(wells);

      const pixelSize = input.pixelSize || meta.pixelSize || info.pixelSize || null;
      let zStep = input.zStep || meta.zStep || info.zStep || null;
      const na = input.na || meta.na || info.na || null;
      const scope = input.scope || meta.scope || info.scope || null;

      Object.assign(st, {
        instrument: L.instrument, rule: L.rule, channels, names, label,
        fields, wells, plates, times, zMax, format, info,
        pixelSize, zStep, na, scope
      });
      this.log(
        'Scout',
        `Discovered ${plural(planes.length, 'plane')} across ${plural(plates.length, 'plate')}, ${plural(wells.length, 'well')}, ${plural(fields.length, 'field')}, ${plural(channels.length, 'channel')}${zMax > 1 ? `, ${zMax} Z-planes` : ''}${times.length > 1 ? `, ${times.length} timepoints` : ''}.`,
        `Format: ${L.instrument} (${format.name}). ${info.width}×${info.height} px, ${info.bits}-bit${pixelSize ? `, ${pixelSize.toFixed(3)} µm/px` : ''}${zStep ? `, z-step ${zStep} µm` : ''}${info.isOME ? ', OME-XML' : ''}.${ex.note ? ' ' + ex.note + '.' : ''}`
      );
      if (partial) this.log('Scout', `Skipped ${plural(partial, 'incomplete field')} missing ≥1 channel.`, null, 'warn');
      if (st.damagedFiles.length) this.log('Scout', `Skipped ${plural(st.damagedFiles.length, 'damaged file')} during inspection.`, st.damagedFiles.map((d) => d.path).join(', '), 'warn');

      // ===================== 2. OPTICS AGENT =====================
      this.emit('phase', 'optics');
      const sampleN = Math.min(fields.length, input.sampleSize || 6);
      const sample = pickSample(fields, sampleN, st.plateMap);
      st.sample = sample.map((f) => f.key);
      const rawSeen = await Promise.all(sample.map((f) => this.pool.run({ type: 'describe', field: f, keepImages: true })));
      this.check();

      const seen = rawSeen.filter((r) => !r.damaged);
      rawSeen.filter((r) => r.damaged).forEach((r) => st.damagedFiles.push({ path: r.key, error: r.error }));
      if (!seen.length) throw new Error('All sampled fields failed to decode — check for corrupt files.');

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
          median: S.median(g('median')),
          p99: S.median(g('p99')),
          noise: S.median(g('noise')),
          snr: S.median(g('snr')),
          saturated: Math.max(...g('saturated')),
          nucLike: S.mean(g('nucLike')),
          bright: g('bright').filter(Boolean).length > seen.length / 2,
          diam: S.median(g('diam')),
          spotNoise: S.median(g('spotNoise')),
          sampleSpots: S.median(g('sampleSpots')),
          spotEnrich: S.median(g('spotEnrich')),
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

      // Blank plate guard: refuse cleanly when every channel has zero signal above camera noise
      if (channels.every((c) => PP.vision.isBlankChannel(chStats[c]))) {
        throw new Error('This plate appears completely blank (SNR < 2.2 across all channels and sample fields). Check camera exposure, bit-depth export, or folder path.');
      }

      this.log(
        'Optics',
        `Inspected ${plural(seen.length, 'representative field')} for SNR, saturation, focus & illumination flatness.`,
        channels.map((c) => `${label(c)}: SNR ${chStats[c].snr.toFixed(0)}, focus ${chStats[c].focus.toFixed(2)}, spots/fov ${chStats[c].sampleSpots.toFixed(0)}, corner/center ${chStats[c].cornerToCenter.toFixed(2)}${chStats[c].vignetting ? ' (vignetting)' : ''}`).join('\n'),
        vignettingDetected ? 'warn' : 'info'
      );

      // ===================== 3. PLANNER AGENT =====================
      this.emit('phase', 'plan');
      let goals = parseGoal(st.input.goal);
      // Also auto-detect combination synergy or Cell Painting MoA if plate map supplies those columns!
      const pmVals = Object.values(st.plateMap || {});
      if (pmVals.some((v) => v.compound2) && !goals.some((g) => g.id === 'synergy')) goals.push({ id: 'synergy', label: 'Drug Combination Synergy', at: 999 });
      if (pmVals.some((v) => v.moa) && !goals.some((g) => g.id === 'painting')) goals.push({ id: 'painting', label: 'Cell Painting Mechanism Matching', at: 999 });

      const want3D = (input.depth === '3d') || (input.depth !== '2d' && zMax >= 3 && goals.some((g) => g.id === 'spheroid'));
      if (want3D && !zStep) {
        if (this.askZStep) {
          const supplied = await this.askZStep(st);
          this.check();
          if (supplied && Number.isFinite(+supplied) && +supplied > 0) {
            zStep = +supplied; st.zStep = zStep;
            this.log('Planner', `Using user-provided 3D z-step: ${zStep} µm.`);
          }
        }
        if (!zStep) {
          zStep = 5.0; st.zStep = zStep;
          this.log('Planner', 'No z-step found in file metadata; defaulting to 5.0 µm for 3D calculations (override in Settings or --zstep).', null, 'warn');
        }
      }

      let recipe;
      if (input.recipe) {
        recipe = JSON.parse(JSON.stringify(input.recipe));
        recipe.locked = true;
        this.log('Planner', 'Loaded locked assay recipe unchanged for exact cross-plate reproducibility.', `Mode: ${recipe.mode}, Nuclei: ${label(recipe.segChannel)} (${recipe.seg.method}, ${recipe.seg.diam} px)`);
      } else {
        recipe = await this.planRecipe(goals, chStats, seen, input, label, channels, want3D, zStep, pixelSize, na, scope);
      }
      this.check();
      st.recipe = recipe;
      st.goals = goals;
      st.critiqueAB = [];

      // Closed-Loop Visual Self-Critique & A/B Hypothesis Testing
      if (!recipe.locked && PP.autonomy) {
        st.critiqueAB = PP.autonomy.runSelfCritiqueAB(st, seen);
        for (const cr of st.critiqueAB) {
          this.log(
            'Critic',
            `Self-Critique A/B: ${cr.diagnosis}`,
            `${cr.hypothesis} → ${cr.adopted ? 'ADOPTED' : 'Recorded (opt-in)'} (score ${cr.beforeScore} → ${cr.afterScore})`,
            cr.adopted ? 'info' : 'warn'
          );
        }
      }
      if (input.unmix && PP.optics && channels.length >= 2) {
        const M = st.spilloverMatrix || PP.optics.estimateBleedThrough(seen[0].images, channels);
        st.spilloverMatrix = M;
        recipe.unmixMatrix = M;
        this.log('Optics', 'Spectral unmixing enabled (NNLS inverse spillover matrix applied prior to quantification).');
      }

      if (this.approve) {
        const ok = await this.approve(recipe, st);
        if (ok === false) { this.stop(); this.check(); }
      }

      // ===================== 4. VISION AGENT =====================
      this.emit('phase', 'measure');
      const total = fields.length;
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
          this.check();
          st.results.set(f.key, r);
          if (r.damaged) st.damagedFiles.push({ path: `${f.well} f${f.field}`, error: r.error });
          if (r.rescued) st.rescues.push({ key: f.key, well: f.well, field: f.field, note: r.rescueNote });
          completed++;
          this.emit('progress', { done: completed, total, well: f.well, rescued: st.rescues.length });
        }
      };
      await Promise.all(Array.from({ length: concurrency }, workerLoop));
      this.check();

      const totalCells = [...st.results.values()].reduce((s, r) => s + (r.n || 0), 0);
      this.log(
        'Vision',
        `Measured ${plural(total, 'field')} in ${recipe.mode.toUpperCase()} mode (${totalCells.toLocaleString('en-US')} total objects).`,
        st.rescues.length ? `${plural(st.rescues.length, 'field')} triggered adaptive self-healing rescue.` : 'All fields maintained calibration quality within tolerance.',
        st.rescues.length || st.damagedFiles.length ? 'warn' : 'info'
      );

      // ===================== 5 & 6. CRITIC & ANALYST AGENTS =====================
      this.conclude(st);

      // Optional CLI / programmatic custom single-cell metrics
      if (Array.isArray(input.customMetrics) && PP.autonomy) {
        st.customMetrics = [];
        for (const cm of input.customMetrics) {
          if (!cm || !cm.name || !cm.expr) continue;
          const res = PP.autonomy.runCustomMetric(st, cm.name, cm.expr);
          st.customMetrics.push(res);
          this.log('Analyst', `Evaluated custom metric "${res.label}" (${res.expr}) across plate.`);
        }
      }

      if (PP.concordance) {
        st.audit = await PP.concordance.buildAuditManifest(st);
      }
      st.finished = new Date().toISOString();
      this.emit('phase', 'done');
      return st;
    }

    async planRecipe(goals, chStats, seen, input, label, channels, want3D, zStep, pixelSize, na, scope) {
      let llmPlan = null;
      if (this.model && this.model.plan) {
        try {
          llmPlan = await this.model.plan(this.state, goals);
          this.log('Planner', `${this.model.name} refined the assay blueprint.`, llmPlan.rationale || '');
        } catch (e) {
          this.log('Planner', `LLM planner unavailable (${e.message}); using deterministic rules.`, null, 'warn');
        }
      }

      const bfRe = /brightfield|phase|trans|bf\b/i;
      const nucRe = /hoechst|dapi|draq|nuc|blue|syto/i;
      const memRe = /cellbrite|cellmask|cy7|membrane|wga|plasma/i;
      const bodyRe = /tubulin|actin|phalloidin|cyto|far.?red/i;
      const mitoRe = /mito|tmre|tom20|atp5|cox/i;
      const lysoRe = /lamp1|lyso|eea1|endosom/i;
      const adcRe = /\badc\b|cargo|antibody|her2|trastuz/i;
      const transRe = /nf.?k?b|p65|foxo|yap|taz|stat|transloc/i;
      const spotRe = /h2ax|53bp1|rad51|foci|spot|lc3|puncta|smlm|storm/i;
      const filRe = /tuj1|map2|beta.?iii|tubulin|neurit|filament|cd31|vascul/i;
      const synRe = /synap|psd95|vglut|bassoon/i;
      const tumRe = /panck|epcam|tumor|her2|ck\b|ki67/i;
      const immRe = /cd3|cd8|cd45|cd68|immune|tcell|macroph/i;

      const isWound = goals.some((g) => g.id === 'wound');
      const isBrightfield = !isWound && (goals.some((g) => g.id === 'organoid') || (channels.length === 1 && (bfRe.test(label(channels[0])) || chStats[channels[0]].bright)));
      const mode = isWound ? 'wound' : isBrightfield ? 'brightfield' : want3D ? '3d' : '2d';

      const segChannel = (isWound || isBrightfield)
        ? (channels.find((c) => bfRe.test(label(c)) || chStats[c].bright) || channels[0])
        : (llmPlan && channels.includes(llmPlan.segChannel) ? llmPlan.segChannel :
            channels.find((c) => nucRe.test(label(c))) ||
            channels.slice().sort((a, b) => chStats[b].nucLike - chStats[a].nucLike)[0]);

      const other = channels.filter((c) => c !== segChannel);
      const membraneChannel = other.find((c) => memRe.test(label(c))) || (goals.some((g) => g.id === 'membrane') ? other[other.length - 1] : null);
      const bodyChannel = other.find((c) => bodyRe.test(label(c))) || null;
      const mitoChannel = other.find((c) => mitoRe.test(label(c))) || (goals.some((g) => g.id === 'organelle') ? other[0] : null);
      const lysoChannel = other.find((c) => lysoRe.test(label(c))) || null;
      const adcChannel = other.find((c) => adcRe.test(label(c))) || (goals.some((g) => g.id === 'adc') ? other[0] : null);
      const filChannel = other.find((c) => filRe.test(label(c))) || (goals.some((g) => g.id === 'neurite') ? other[0] : null);
      const synChannel = other.find((c) => synRe.test(label(c))) || (goals.some((g) => g.id === 'neurite') && other.length > 1 ? other[1] : null);
      const tumorChannel = other.find((c) => tumRe.test(label(c))) || (goals.some((g) => g.id === 'spatial') ? other[0] : null);
      const immuneChannel = other.find((c) => immRe.test(label(c))) || (goals.some((g) => g.id === 'spatial') && other.length > 1 ? other[1] : null);
      const donorChannel = channels.find((c) => /cfp|donor|440/i.test(label(c))) || (goals.some((g) => g.id === 'fret') ? other[0] || channels[0] : null);
      const acceptorChannel = channels.find((c) => /yfp|accept|514|535/i.test(label(c))) || (goals.some((g) => g.id === 'fret') ? (other[1] || other[0] || null) : null);
      const fretChannel = channels.find((c) => /fret|sensit/i.test(label(c))) || (goals.some((g) => g.id === 'fret') && other.length >= 2 ? other[other.length - 1] : null);

      // Smart target channel selection: when asking about foci/spots with no named channel, pick the channel with the most spots!
      let targetChannel = null;
      if (llmPlan && other.includes(llmPlan.targetChannel)) targetChannel = llmPlan.targetChannel;
      else if (goals.some((g) => g.id === 'neurite') && filChannel) targetChannel = filChannel;
      else if (goals.some((g) => g.id === 'spatial') && immuneChannel) targetChannel = immuneChannel;
      else if (goals.some((g) => g.id === 'adc') && adcChannel) targetChannel = adcChannel;
      else if (goals.some((g) => g.id === 'organelle') && mitoChannel) targetChannel = mitoChannel;
      else if (goals.some((g) => g.id === 'membrane') && membraneChannel) targetChannel = membraneChannel;
      else if (goals.some((g) => g.id === 'translocation')) targetChannel = other.find((c) => transRe.test(label(c))) || other[0] || null;
      else if (goals.some((g) => g.id === 'spots' || g.id === 'superres')) {
        const namedSpot = other.find((c) => spotRe.test(label(c)));
        targetChannel = namedSpot || other.slice().sort((a, b) => (chStats[b].spotEnrich || 0) - (chStats[a].spotEnrich || 0))[0] || null;
        if (!namedSpot && targetChannel) {
          this.log('Planner', `Question named no channel for puncta; auto-selected ${label(targetChannel)} (highest puncta enrichment: ${chStats[targetChannel].spotEnrich}).`);
        }
      } else {
        targetChannel = other.find((c) => spotRe.test(label(c))) || other.find((c) => c !== bodyChannel) || other[0] || null;
      }

      const baseDiam = Number(input.diameter) || Math.round(Math.max(10, Math.min(54, chStats[segChannel].diam || 18)));

      // Spot detection with auto spot-size calibration across 10x-63x objectives
      const spots = [];
      if (mode === '2d' && targetChannel && goals.some((g) => ['spots', 'coloc', 'adc', 'superres', 'phenotype'].includes(g.id))) {
        const spCal = PP.vision.calibrateSpotScale(seen.map((sf) => sf.images[targetChannel]), seen[0].width, seen[0].height, baseDiam, chStats[targetChannel].spotNoise || 80);
        spots.push({ channel: targetChannel, thresh: spCal.thresh, s1: spCal.s1, s2: spCal.s2, reason: spCal.reason });
      }

      const colocPairs = [];
      if (mode === '2d' && other.length >= 2 && goals.some((g) => ['coloc', 'adc', 'organelle', 'phenotype'].includes(g.id))) {
        colocPairs.push([adcChannel || mitoChannel || other[0], lysoChannel || other[1]]);
      }

      // Run 12-config Self-Tuning Segmentation Tournament for 2D fluorescence
      let win = { cfg: { method: 'otsu', scale: 1.0, split: 1.0, diam: baseDiam }, score: { total: 0.85 } };
      if (mode === '2d') {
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
              total: +(sum / k).toFixed(4), solidity: +(sols / k).toFixed(3), consistency: +(cons / k).toFixed(3),
              edgeAlign: +(edge / k).toFixed(3), contrast: +(cont / k).toFixed(3), plausibility: +(plaus / k).toFixed(3),
              coverage: +(cov / k).toFixed(3), avgCount: Math.round(cnt / k)
            }
          });
        }
        results.sort((a, b) => b.score.total - a.score.total);
        this.state.tournament = results;
        win = results[0];
      }

      const offsets = {};
      for (const c of channels) offsets[c] = chStats[c].offset;

      const useMembrane = mode === '2d' && !!membraneChannel && (goals.some((g) => g.id === 'membrane') || memRe.test(label(membraneChannel)));
      const organelle = mode === '2d' && mitoChannel && goals.some((g) => g.id === 'organelle')
        ? { mitoChannel, lysoChannel, potChannel: other.find((c) => /tmre|pot/i.test(label(c))) || mitoChannel }
        : null;
      const adc = mode === '2d' && adcChannel && goals.some((g) => g.id === 'adc')
        ? { adcChannel, lysoChannel }
        : null;
      const neurite = mode === '2d' && filChannel && goals.some((g) => g.id === 'neurite')
        ? { filChannel, synChannel }
        : null;
      const spatial = mode === '2d' && (tumorChannel || immuneChannel) && goals.some((g) => g.id === 'spatial')
        ? { tumorChannel, immuneChannel }
        : null;
      const fret = mode === '2d' && donorChannel && acceptorChannel && goals.some((g) => g.id === 'fret')
        ? { donorChannel, acceptorChannel, fretChannel: fretChannel && fretChannel !== donorChannel && fretChannel !== acceptorChannel ? fretChannel : null }
        : null;
      const superres = mode === '2d' && goals.some((g) => g.id === 'superres');

      let deconv = null;
      if (input.deconv && input.deconv.strength) {
        deconv = { strength: input.deconv.strength, spots: !!input.deconv.spots, pixelSize: pixelSize || 0.325, na: na || 0.75, scope: scope || 'widefield' };
        this.log('Planner', `Optional Richardson–Lucy deconvolution enabled (${deconv.strength}; ${mode === '3d' ? 'true 3D anisotropic PSF' : deconv.spots ? 'networks + spots' : 'organelle networks only'}).`);
      }

      this.log(
        'Planner',
        `Blueprint (${mode.toUpperCase()}): ${goals.map((g) => g.label).join(' + ')}. Seg=${label(segChannel)}${targetChannel ? `, Target=${label(targetChannel)}` : ''}${useMembrane ? `, Closed-Loop Membrane=${label(membraneChannel)}` : ''}${neurite ? `, Neurites=${label(filChannel)}` : ''}${spatial ? `, Spatial=${label(tumorChannel || '')}/${label(immuneChannel || '')}` : ''}${fret ? `, FRET=${label(donorChannel)}→${label(acceptorChannel)}` : ''}.`,
        mode === '2d' && this.state.tournament.length >= 2
          ? `Tournament winner: ${win.cfg.method} (scale ${win.cfg.scale}, diam ${win.cfg.diam} px) — score ${win.score.total.toFixed(3)} vs runner-up ${this.state.tournament[1].score.total.toFixed(3)}.`
          : `Specialized ${mode} pipeline configured${zStep ? ` (z-step ${zStep} µm)` : ''}.`
      );

      return {
        mode, segChannel, bodyChannel, membraneChannel, targetChannel,
        useMembrane, organelle, adc, neurite, spatial, fret, superres, deconv,
        denoise: !!input.denoise,
        rfModel: input.rfModel || null,
        channelShifts: input.channelShifts || null,
        unmixMatrix: input.unmixMatrix || null,
        pixelSize: pixelSize || 1.0, zStep: zStep || 5.0,
        seg: Object.assign({}, win.cfg),
        offsets, spots, colocPairs,
        useFlatField: !!input.useFlatField,
        primaryGoal: goals[0].id,
        allGoals: goals.map((g) => g.id),
        tournamentWinner: win,
        locked: false
      };
    }

    conclude(st) {
      const S = PP.stats;
      this.emit('phase', 'critic');

      // 1. Field-level QC & Doubtful Field Review Queue
      const validFields = st.fields.filter((f) => !st.results.get(f.key).damaged);
      const focuses = validFields.map((f) => st.results.get(f.key).focus).filter(Number.isFinite);
      const medFocus = S.median(focuses) || 0.01;
      const madFocus = 1.4826 * S.mad(focuses) || medFocus * 0.2;
      const counts = validFields.map((f) => st.results.get(f.key).n);
      const medCount = S.median(counts) || 1;
      const scores = validFields.map((f) => st.results.get(f.key).score.total).filter(Number.isFinite);
      const medScore = S.median(scores) || 0.7;

      const qc = {};
      const reviewQueue = [];
      let blurredN = 0, lowN = 0, damagedN = 0;

      for (const f of st.fields) {
        const r = st.results.get(f.key);
        const flags = [];
        let fail = false, uncertainty = 0;
        if (r.damaged) {
          flags.push('damaged'); fail = true; damagedN++; uncertainty += 1.0;
        } else {
          const focusFloor = Math.min(medFocus * 0.72, Math.max(medFocus * 0.42, medFocus - 4.5 * madFocus));
          if (st.recipe.mode === '2d' && focuses.length >= 6 && r.focus < focusFloor) {
            flags.push('out-of-focus'); fail = true; blurredN++; uncertainty += 0.9;
          } else if (st.recipe.mode === '2d' && r.focus < medFocus * 0.84) {
            flags.push('soft-focus'); uncertainty += 0.35;
          }
          if (r.n === 0 && st.recipe.mode === '2d') { flags.push('empty'); fail = true; lowN++; uncertainty += 0.6; }
          else if (st.recipe.mode === '2d' && r.n < Math.max(4, medCount * 0.22)) { flags.push('low-count'); lowN++; uncertainty += 0.45; }
          if (r.rescued) { flags.push('rescued'); uncertainty += 0.55; }
          if (r.score.total < medScore - 0.08) { flags.push('low-seg-score'); uncertainty += 0.5; }
          if (r.membraneCompleteness !== null && r.membraneCompleteness < 0.5) { flags.push('dim-membrane'); uncertainty += 0.45; }
        }
        qc[f.key] = { fail, flags, focus: +r.focus.toFixed(4), count: r.n, score: r.score.total, uncertainty: +uncertainty.toFixed(2) };
        if (uncertainty >= 0.35) {
          reviewQueue.push({
            key: f.key, well: f.well, field: f.field, t: f.t,
            uncertainty: +uncertainty.toFixed(2),
            reasons: flags,
            verdict: st.verdicts[f.key] || 'pending'
          });
        }
      }
      reviewQueue.sort((a, b) => b.uncertainty - a.uncertainty);
      st.qc = qc;
      st.reviewQueue = reviewQueue.slice(0, 20);
      st.qcStats = { medFocus: +medFocus.toFixed(4), blurredN, lowN, damagedN, rescuedN: st.rescues.length, passedN: st.fields.length - blurredN - damagedN };

      // 2. Define available readouts dynamically based on recipe & active modes
      const L = st.label, R = st.recipe;
      const readouts = [];
      if (R.mode === 'wound') {
        readouts.push(
          { id: 'wnd|confluencyPct', label: 'Cell Confluency', unit: '%' },
          { id: 'wnd|woundAreaUm2', label: 'Open Wound Area', unit: R.pixelSize !== 1 ? 'µm²' : 'px²' },
          { id: 'wnd|gapWidthUm', label: 'Mean Gap Width', unit: R.pixelSize !== 1 ? 'µm' : 'px' }
        );
      } else if (R.mode === 'brightfield') {
        readouts.push(
          { id: 'org|meanArea', label: 'Organoid Area', unit: R.pixelSize !== 1 ? 'µm²' : 'px²' },
          { id: 'org|totalArea', label: 'Total Organoid Area', unit: R.pixelSize !== 1 ? 'µm²' : 'px²' },
          { id: 'count', label: 'Organoid Count', unit: 'org/field' },
          { id: 'org|meanCirc', label: 'Organoid Circularity', unit: '0–1' }
        );
      } else if (R.mode === '3d') {
        readouts.push(
          { id: 'sph|halfPenDepthUm', label: 'Drug Half-Penetration Depth (z½)', unit: 'µm' },
          { id: 'sph|coreToRimRatio', label: 'Core : Rim Drug Ratio', unit: 'ratio' },
          { id: 'sph|volumeUm3', label: '3D Spheroid Volume', unit: 'µm³' },
          { id: 'sph|sphericity3D', label: '3D Sphericity (Ψ)', unit: '0–1' },
          { id: 'sph|lumenFrac', label: 'Equatorial Lumen Fraction', unit: 'frac' },
          { id: 'sph|nuc3DWatershed', label: '3D Split Nuclei (EDT WS)', unit: 'nuclei' },
          { id: 'sph|attenLengthUm', label: 'Optical Attenuation Length', unit: 'µm' },
          { id: 'count', label: '3D Nuclei Count (est.)', unit: 'cells' }
        );
      } else {
        readouts.push({ id: 'count', label: 'Cell Count', unit: 'cells/field' });
        if (R.useMembrane) {
          readouts.push(
            { id: 'mem|ratio', label: 'Membrane : Cytoplasm Ratio', unit: 'ratio' },
            { id: 'mem|completeness', label: 'Membrane Completeness QC', unit: '0–1' },
            { id: 'mem|mean', label: 'Plasma Membrane Intensity', unit: 'AU' }
          );
        }
        if (R.organelle) {
          readouts.push(
            { id: 'orgNet|meanLength', label: 'Mitochondrial Piece Length', unit: 'px' },
            { id: 'orgNet|potInNetwork', label: 'Network Membrane Potential', unit: 'AU' },
            { id: 'orgNet|fragmentation', label: 'Network Fragmentation', unit: 'idx' }
          );
          if (R.organelle.lysoChannel) {
            readouts.push({ id: 'orgNet|mitophagyEnrichment', label: 'Mitophagy Enrichment (vs chance)', unit: '×' });
          }
        }
        if (R.adc) {
          readouts.push(
            { id: 'adc|internalShare', label: 'ADC Internalized Share', unit: 'frac' },
            { id: 'adc|lysoDelivery', label: 'ADC in Lysosomes', unit: 'frac' }
          );
        }
        if (R.neurite) {
          readouts.push(
            { id: 'neur|lengthPerNeuronUm', label: 'Neurite Length / Neuron', unit: 'µm' },
            { id: 'neur|shollMax', label: 'Sholl Peak Intersections', unit: 'crossings' }
          );
          if (R.neurite.synChannel) {
            readouts.push({ id: 'neur|synPer100Um', label: 'Synaptic Puncta / 100 µm', unit: 'puncta' });
          }
        }
        if (R.spatial) {
          readouts.push(
            { id: 'spat|ripleyLMinusR', label: 'Ripley L(r)−r Clustering', unit: 'px' },
            { id: 'spat|immuneToTumorDistPx', label: 'Immune→Tumor Distance', unit: 'px' }
          );
        }
        if (R.fret) {
          readouts.push(
            { id: 'fret|meanFRET', label: 'Sensitized FRET Efficiency', unit: 'E_app' },
            { id: 'fret|meanRatio', label: 'Acceptor / Donor Ratio', unit: 'A/D' }
          );
        }
        if (R.superres) {
          readouts.push(
            { id: 'sr|resolutionNm', label: 'FRC Effective Resolution', unit: 'nm' },
            { id: 'sr|clusterCount', label: 'DBSCAN Nanoclusters', unit: 'clusters' }
          );
        }
        if (R.allGoals.includes('functional')) {
          readouts.push({ id: 'fieldMean', label: 'Functional Channel Signal', unit: 'AU' });
        }
        if (R.targetChannel) {
          if ((R.spots || []).some((s) => s.channel === R.targetChannel)) {
            readouts.push({ id: `${R.targetChannel}|spots`, label: `${L(R.targetChannel)} Foci / Cell`, unit: 'spots' });
            readouts.push({ id: `${R.targetChannel}|spotInt`, label: `${L(R.targetChannel)} Spot Intensity`, unit: 'AU' });
          }
          readouts.push({ id: `${R.targetChannel}|ncRatio`, label: `${L(R.targetChannel)} Nuc:Cyto Ratio`, unit: 'ratio' });
          readouts.push({ id: `${R.targetChannel}|nucMean`, label: `${L(R.targetChannel)} Nuclear Intensity`, unit: 'AU' });
        }
        for (const pair of (R.colocPairs || [])) {
          const key = `${pair[0]}~${pair[1]}`;
          readouts.push({ id: `coloc|${key}|pearson`, label: `${L(pair[0])}~${L(pair[1])} Pearson r`, unit: 'r' });
          readouts.push({ id: `coloc|${key}|m1`, label: `${L(pair[0])}~${L(pair[1])} Manders M1`, unit: 'M1' });
        }
        readouts.push(
          { id: `${R.segChannel}|nucInt`, label: `${L(R.segChannel)} DNA Content`, unit: 'AU' },
          { id: 'area', label: 'Nuclear Area', unit: 'px²' },
          { id: 'solidity', label: 'Nuclear Solidity', unit: '0–1' },
          { id: 'focus', label: 'Focus Score', unit: 'idx' }
        );
      }

      const pickReadoutForGoal = (gid) => {
        if (gid === 'wound' && readouts.some((d) => d.id === 'wnd|confluencyPct')) return 'wnd|confluencyPct';
        if (gid === 'fret' && readouts.some((d) => d.id === 'fret|meanFRET')) return R.fret && R.fret.fretChannel ? 'fret|meanFRET' : 'fret|meanRatio';
        if (gid === 'spheroid' && readouts.some((d) => d.id === 'sph|halfPenDepthUm')) return 'sph|halfPenDepthUm';
        if (gid === 'organoid' && readouts.some((d) => d.id === 'org|meanArea')) return 'org|meanArea';
        if (gid === 'neurite' && readouts.some((d) => d.id === 'neur|lengthPerNeuronUm')) return 'neur|lengthPerNeuronUm';
        if (gid === 'spatial' && readouts.some((d) => d.id === 'spat|immuneToTumorDistPx')) return 'spat|immuneToTumorDistPx';
        if (gid === 'superres' && readouts.some((d) => d.id === 'sr|resolutionNm')) return 'sr|resolutionNm';
        if (gid === 'functional' && readouts.some((d) => d.id === 'fieldMean')) return 'fieldMean';
        if (gid === 'membrane' && readouts.some((d) => d.id === 'mem|ratio')) return 'mem|ratio';
        if (gid === 'organelle' && readouts.some((d) => d.id === 'orgNet|meanLength')) return 'orgNet|meanLength';
        if (gid === 'adc' && readouts.some((d) => d.id === 'adc|internalShare')) return 'adc|internalShare';
        if (gid === 'spots' && readouts.some((d) => d.id.endsWith('|spots'))) return readouts.find((d) => d.id.endsWith('|spots')).id;
        if (gid === 'translocation' && readouts.some((d) => d.id.endsWith('|ncRatio'))) return readouts.find((d) => d.id.endsWith('|ncRatio')).id;
        if (gid === 'coloc' && readouts.some((d) => d.id.startsWith('coloc|'))) return readouts.find((d) => d.id.startsWith('coloc|')).id;
        if (gid === 'cellcycle') return `${R.segChannel}|nucInt`;
        if (gid === 'intensity' && R.targetChannel) return `${R.targetChannel}|nucMean`;
        if (gid === 'count' || gid === 'fate') return 'count';
        return readouts[0].id;
      };

      const primary = pickReadoutForGoal(R.primaryGoal);

      // 3. Aggregate fields -> wells (per plate & time point)
      const groups = new Map();
      for (const f of st.fields) {
        const gk = `${f.plate}::${f.well}::t${f.t}`;
        if (!groups.has(gk)) groups.set(gk, { key: gk, plate: f.plate, well: f.well, t: f.t, fields: [], used: [], info: st.plateMap[f.well] || { role: 'sample', compound: '', conc: null } });
        const g = groups.get(gk);
        g.fields.push(f);
        const userRejected = st.excluded[f.key] || st.excluded[f.well] || st.verdicts[f.key] === 'excluded';
        const userApproved = st.verdicts[f.key] === 'approved';
        if (!userRejected && (userApproved || !qc[f.key].fail)) g.used.push(f);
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
          if (d.id === 'fieldMean') {
            g.v[d.id] = S.mean(g.used.map((f) => st.results.get(f.key).fieldMean));
          } else if (d.id.startsWith('wnd|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).wound || {})[k]));
          } else if (d.id.startsWith('fret|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).fret || {})[k]));
          } else if (d.id.startsWith('coloc|')) {
            const [, key, metric] = d.id.split('|');
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).coloc[key] || {})[metric]));
          } else if (d.id.startsWith('sph|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).spheroid || {})[k]));
          } else if (d.id.startsWith('org|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).organoid || {})[k]));
          } else if (d.id.startsWith('orgNet|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).organelle || {})[k]));
          } else if (d.id.startsWith('adc|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).adc || {})[k]));
          } else if (d.id.startsWith('neur|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).neurite || {})[k]));
          } else if (d.id.startsWith('spat|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).spatial || {})[k]));
          } else if (d.id.startsWith('sr|')) {
            const k = d.id.split('|')[1];
            g.v[d.id] = S.mean(g.used.map((f) => (st.results.get(f.key).superres || {})[k]));
          } else {
            g.v[d.id] = colAvg(d.id);
          }
        }
      }

      // 4. Normalization, Z', SSMD, BH-FDR (on latest time point for longitudinal assays, or all rows)
      this.emit('phase', 'analyst');
      const latestT = st.times[st.times.length - 1];
      const evalRows = st.times.length > 1 ? rows.filter((g) => g.t === latestT) : rows;
      const negRows = evalRows.filter((g) => g.info.role === 'neg' && g.used.length);
      const posRows = evalRows.filter((g) => g.info.role === 'pos' && g.used.length);
      const exploratory = negRows.length < 3;
      const zMetrics = {};

      for (const d of readouts) {
        const ref = exploratory ? evalRows.filter((g) => g.used.length).map((g) => g.v[d.id]) : negRows.map((g) => g.v[d.id]);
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

      // 5. Confounder-Aware Hit Triage
      const hits = [], hitClasses = {};
      const negCountMed = Math.max(1, zMetrics.count ? zMetrics.count.negMed : medCount);
      for (const g of rows) {
        if (!g.used.length) { hitClasses[g.key] = 'excluded'; continue; }
        const zp = g.z[primary];
        const viaRatio = (g.v.count || 0) / negCountMed;
        const isActive = Number.isFinite(zp) && Math.abs(zp) >= 3.0;
        const isToxic = R.mode === '2d' && primary !== 'count' && viaRatio < 0.62;
        if (isActive && !isToxic) { hitClasses[g.key] = 'selective'; if (g.info.role === 'sample' && g.t === latestT) hits.push(g.key); }
        else if (isActive && isToxic) hitClasses[g.key] = 'cytotoxic-hit';
        else if (!isActive && isToxic) hitClasses[g.key] = 'toxic-only';
        else hitClasses[g.key] = 'inactive';
      }
      const confoundedHits = evalRows.filter((g) => hitClasses[g.key] === 'cytotoxic-hit' && g.info.role === 'sample');

      // 6. Edge-effect test
      const edgeTest = S.edgeEffectTest(
        evalRows.filter((g) => g.used.length && g.isEdge).map((g) => g.v[primary]),
        evalRows.filter((g) => g.used.length && !g.isEdge).map((g) => g.v[primary])
      );

      // 7. 4PL Dose-Response Fitting (with unusable CI width refusal!)
      const compounds = [...new Set(evalRows.filter((g) => g.info.compound && !g.info.compound2 && g.info.conc !== null && g.used.length).map((g) => g.info.compound))];
      const fits = compounds.map((compound) => {
        const sub = evalRows.filter((g) => g.info.compound === compound && g.info.conc !== null && g.used.length);
        const f = S.fit4PL(sub.map((g) => g.info.conc), sub.map((g) => g.v[primary]), 45);
        if (f.ok && f.ci && f.ci[0] > 0 && f.ci[1] / f.ci[0] > 20) {
          f.ok = false;
          f.reason = `95% CI spans ${(f.ci[1] / f.ci[0]).toFixed(0)}× (too uncertain to report EC50).`;
        }
        return Object.assign({ compound, n: sub.length, concUnit: st.concUnit }, f);
      });

      // 8. Specialized Post-Plate Modules (Responders, 4-Phase Cell Cycle, Synergy, Cell Painting MoA, Kinetics, 4D Lineage, Functional)
      st.summary = { readouts, primary, rows, evalRows, exploratory, zMetrics, hits, hitClasses, confoundedHits: confoundedHits.map((g) => g.key), edgeTest, fits, negCountMed };

      let responders = null, cellCycle = null, synergy = null, loeweZip = null, cellPainting = null, gritScores = null, uptakeKinetics = [], fate = [], organoidGrowth = [], woundSummary = [], functional = [];
      if (R.mode === '2d' && PP.single) {
        if (R.targetChannel && (R.allGoals.includes('cellcycle') || R.allGoals.includes('spots') || R.allGoals.includes('translocation') || R.allGoals.includes('intensity'))) {
          responders = PP.single.gateResponders(st, primary);
        }
        if (R.allGoals.includes('cellcycle') || st.channels.some((c) => /edu|ph3/i.test(L(c)))) {
          cellCycle = PP.single.classifyCellCycle(st);
        }
        if (R.allGoals.includes('synergy')) {
          synergy = PP.single.analyzeSynergy(st, primary);
          if (PP.campaign) loeweZip = PP.campaign.computeLoeweZIP(st, primary);
        }
        if (R.allGoals.includes('painting')) {
          cellPainting = PP.single.matchCellPaintingMoA(st);
        }
      }
      if (PP.campaign && (R.allGoals.includes('painting') || readouts.length >= 4)) {
        gritScores = PP.campaign.computeGritAndMahalanobis(st);
      }

      // Brightfield Scratch / Wound-Healing closure & velocity across timepoints per well
      if (R.mode === 'wound' && st.times.length >= 2 && PP.microscopy5) {
        for (const w of st.wells) {
          const sub = rows.filter((g) => g.well === w && g.used.length).sort((a, b) => a.t - b.t);
          if (sub.length < 2) continue;
          const fm = sub.map((g) => ({ confluencyPct: g.v['wnd|confluencyPct'], woundAreaUm2: g.v['wnd|woundAreaUm2'], gapWidthUm: g.v['wnd|gapWidthUm'] }));
          const sum = PP.microscopy5.summarizeWoundTimeSeries(fm, sub.map((g) => g.t));
          if (sum) woundSummary.push(Object.assign({ well: w, compound: sub[0].info.compound, conc: sub[0].info.conc }, sum));
        }
      }

      // ADC exponential uptake kinetics across timepoints per arm
      if (R.adc && st.times.length >= 3 && PP.advanced) {
        const arms = [...new Set(rows.filter((g) => g.info.compound).map((g) => `${g.info.compound}${g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : ''}`))];
        for (const arm of arms) {
          const sub = rows.filter((g) => `${g.info.compound}${g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : ''}` === arm && g.used.length);
          const byT = st.times.map((t) => ({ t, y: S.mean(sub.filter((g) => g.t === t).map((g) => g.v['adc|internalShare'])) })).filter((p) => Number.isFinite(p.y));
          const kin = PP.advanced.fitUptakeKinetics(byT.map((p) => p.t), byT.map((p) => p.y));
          uptakeKinetics.push(Object.assign({ arm }, kin));
        }
      }

      // Brightfield organoid growth rate across timepoints per well
      if (R.mode === 'brightfield' && st.times.length >= 2) {
        for (const w of st.wells) {
          const sub = rows.filter((g) => g.well === w && g.used.length).sort((a, b) => a.t - b.t);
          if (sub.length < 2) continue;
          const a0 = sub[0].v['org|meanArea'] || 1, a1 = sub[sub.length - 1].v['org|meanArea'] || 1;
          const fold = +(a1 / a0).toFixed(2);
          const pctPerFrame = +((100 * (Math.pow(fold, 1 / (sub.length - 1)) - 1))).toFixed(1);
          organoidGrowth.push({ well: w, compound: sub[0].info.compound, conc: sub[0].info.conc, startArea: +a0.toFixed(0), endArea: +a1.toFixed(0), fold, pctPerFrame });
        }
      }

      // 4D Live-cell lineage & fate tracking (divisions, deaths, migration speed & persistence)
      if (R.mode === '2d' && st.times.length >= 3 && (PP.spatial3d || PP.advanced) && (R.allGoals.includes('fate') || st.times.length >= 4)) {
        for (const w of st.wells) {
          const frames = st.times.map((t) => {
            const f = st.fields.find((ff) => ff.well === w && ff.t === t);
            return f ? st.results.get(f.key) : null;
          }).filter((r) => r && !r.damaged);
          const tr = PP.spatial3d
            ? PP.spatial3d.trackLineages4D(frames, { pixelSize: R.pixelSize || 1.0 })
            : PP.advanced.trackCellFate(frames);
          if (tr) fate.push(Object.assign({ well: w, info: st.plateMap[w] || {} }, tr));
        }
      }

      // Functional FRAP recovery & Ca2+ spike oscillation kinetics across timepoints per well
      if (R.allGoals.includes('functional') && st.times.length >= 4 && PP.spatial3d) {
        for (const w of st.wells) {
          const sub = rows.filter((g) => g.well === w && g.used.length).sort((a, b) => a.t - b.t);
          if (sub.length < 4) continue;
          const ts = sub.map((g) => g.t), ys = sub.map((g) => g.v.fieldMean);
          const preVal = ys[0] > ys[1] * 1.25 ? ys[0] : Math.max(...ys);
          const frapTs = ys[0] > ys[1] * 1.25 ? ts.slice(1) : ts;
          const frapYs = ys[0] > ys[1] * 1.25 ? ys.slice(1) : ys;
          const frap = PP.spatial3d.fitFRAP(frapTs, frapYs, preVal);
          const spikes = PP.spatial3d.detectSpikes(ts, ys);
          functional.push({ well: w, info: st.plateMap[w] || {}, frap, spikes, trace: ys });
        }
      }

      // 9. PCA + K-Means MoA clustering
      const featIds = readouts.map((d) => d.id).filter((id) => id !== 'focus');
      const validRows = evalRows.filter((g) => g.used.length && featIds.every((id) => Number.isFinite(g.v[id])));
      const pcaRes = validRows.length >= 4 && featIds.length >= 2
        ? S.pca(validRows.map((g) => featIds.map((id) => g.v[id])), readouts.filter((d) => d.id !== 'focus').map((d) => d.label))
        : null;
      if (pcaRes) {
        const k = Math.min(4, Math.max(2, Math.round(Math.sqrt(validRows.length / 4))));
        const clusters = S.kmeans(pcaRes.coords, k);
        validRows.forEach((g, i) => { g.pc = pcaRes.coords[i]; g.cluster = clusters[i]; });
      }

      // 10. Multi-Part Executive Headline & Clause-by-Clause Sub-Answers
      const primObj = readouts.find((d) => d.id === primary);
      const pm = zMetrics[primary];
      const activeFit = fits.filter((f) => f.ok).sort((a, b) => a.ec50 - b.ec50)[0];
      const subAnswers = [];

      const clauseFor = (gid) => {
        if (gid === 'synergy' && synergy) {
          const zipStr = loeweZip ? `, ZIP ${loeweZip.meanZIP > 0 ? '+' : ''}${loeweZip.meanZIP}, Loewe CI ${loeweZip.meanLoeweCI}` : '';
          return { topic: 'Drug Synergy', text: `${synergy.drugA} + ${synergy.drugB} is ${synergy.verdict} (Bliss ${synergy.meanBliss > 0 ? '+' : ''}${synergy.meanBliss}, HSA ${synergy.meanHSA > 0 ? '+' : ''}${synergy.meanHSA}${zipStr}; peak ${synergy.maxPair.well})` };
        }
        if (gid === 'wound' && woundSummary.length) {
          const fast = woundSummary.slice().sort((a, b) => b.closurePct - a.closurePct)[0];
          const slow = woundSummary.slice().sort((a, b) => a.closurePct - b.closurePct)[0];
          return { topic: 'Wound-Healing Migration', text: `Closure ranges ${slow.closurePct}% (${slow.compound || slow.well}) to ${fast.closurePct}% (${fast.compound || fast.well}; ${fast.velocityUmPerFrame} µm/fr)` };
        }
        if (gid === 'fret') {
          const fk = R.fret && R.fret.fretChannel ? 'fret|meanFRET' : 'fret|meanRatio';
          const vals = evalRows.filter((g) => g.used.length).map((g) => g.v[fk]).filter(Number.isFinite);
          return { topic: 'FRET / Biosensor', text: `${fk === 'fret|meanFRET' ? 'Sensitized FRET E_app' : 'Acceptor/Donor ratio'} spans ${vals.length ? `${fmt(Math.min(...vals), 3)}–${fmt(Math.max(...vals), 3)}` : 'N/A'} across ${evalRows.length} wells` };
        }
        if (gid === 'painting' && cellPainting) {
          const matched = cellPainting.matches.filter((m) => m.matchedMoa !== 'Unmatched / Novel');
          const topGrit = gritScores && gritScores.perturbations[0] ? `; top Grit ${gritScores.perturbations[0].grit} (${gritScores.perturbations[0].compound})` : '';
          return { topic: 'Cell Painting MoA', text: `Matched ${matched.length}/${cellPainting.matches.length} blinded wells to reference mechanisms (${[...new Set(matched.map((m) => m.matchedMoa))].slice(0, 3).join(', ')})${topGrit}` };
        }
        if (gid === 'spheroid') {
          const vals = evalRows.filter((g) => g.used.length).map((g) => g.v['sph|halfPenDepthUm']).filter(Number.isFinite);
          const sphs = evalRows.filter((g) => g.used.length).map((g) => g.v['sph|sphericity3D']).filter(Number.isFinite);
          return { topic: '3D Spheroid Depth & Morphometry', text: `Half-penetration depth ranges ${fmt(Math.min(...vals), 1)}–${fmt(Math.max(...vals), 1)} µm (z-step ${R.zStep} µm${sphs.length ? `, mean 3D sphericity Ψ=${S.mean(sphs).toFixed(2)}` : ''})` };
        }
        if (gid === 'organoid' && organoidGrowth.length) {
          const fastest = organoidGrowth.slice().sort((a, b) => b.fold - a.fold)[0];
          const slowest = organoidGrowth.slice().sort((a, b) => a.fold - b.fold)[0];
          return { topic: 'Organoid Growth', text: `Growth ranges from ${slowest.fold}× (${slowest.compound || slowest.well}) to ${fastest.fold}× (${fastest.compound || fastest.well}) over ${st.times.length} frames` };
        }
        if (gid === 'neurite') {
          const lens = evalRows.filter((g) => g.used.length).map((g) => g.v['neur|lengthPerNeuronUm']).filter(Number.isFinite);
          const shs = evalRows.filter((g) => g.used.length).map((g) => g.v['neur|shollMax']).filter(Number.isFinite);
          return { topic: 'Neurite Outgrowth & Sholl', text: `Neurite length/neuron spans ${fmt(Math.min(...lens), 1)}–${fmt(Math.max(...lens), 1)} µm (Sholl peak up to ${Math.max(0, ...shs).toFixed(0)} crossings)` };
        }
        if (gid === 'spatial') {
          const dists = evalRows.filter((g) => g.used.length).map((g) => g.v['spat|immuneToTumorDistPx']).filter(Number.isFinite);
          const rips = evalRows.filter((g) => g.used.length).map((g) => g.v['spat|ripleyLMinusR']).filter(Number.isFinite);
          return { topic: 'Spatial Microenvironment', text: `Immune→Tumor distance spans ${dists.length ? `${fmt(Math.min(...dists), 1)}–${fmt(Math.max(...dists), 1)} px` : 'N/A'}; Ripley L(r)−r ranges ${rips.length ? `${fmt(Math.min(...rips), 1)} to ${fmt(Math.max(...rips), 1)} px` : 'N/A'}` };
        }
        if (gid === 'superres') {
          const ress = evalRows.filter((g) => g.used.length).map((g) => g.v['sr|resolutionNm']).filter(Number.isFinite);
          const cls = evalRows.filter((g) => g.used.length).map((g) => g.v['sr|clusterCount']).filter(Number.isFinite);
          return { topic: 'Super-Resolution QC & Clustering', text: `FRC effective resolution ${ress.length ? `${fmt(Math.min(...ress), 0)}–${fmt(Math.max(...ress), 0)} nm` : 'N/A'}; up to ${Math.max(0, ...cls).toFixed(0)} DBSCAN nanoclusters/field` };
        }
        if (gid === 'functional' && functional.length) {
          const frapOk = functional.filter((x) => x.frap && x.frap.ok && x.frap.mobileFraction > 0.05);
          const topSpk = functional.slice().sort((a, b) => (b.spikes.spikeCount || 0) - (a.spikes.spikeCount || 0))[0];
          const parts = [];
          if (frapOk.length) parts.push(`FRAP mobile fraction ${Math.round(Math.min(...frapOk.map((x) => x.frap.mobileFraction)) * 100)}–${Math.round(Math.max(...frapOk.map((x) => x.frap.mobileFraction)) * 100)}% (t½ ${fmt(frapOk[0].frap.tHalf, 1)} frames)`);
          if (topSpk && topSpk.spikes.spikeCount > 0) parts.push(`Ca²⁺ oscillations up to ${topSpk.spikes.spikeCount} spikes (${topSpk.info.compound || topSpk.well})`);
          return { topic: 'Functional Kinetics', text: parts.join('; ') || `Evaluated ${functional.length} longitudinal wells across ${st.times.length} frames` };
        }
        if (gid === 'membrane') {
          const comps = validFields.map((f) => st.results.get(f.key).membraneCompleteness).filter(Number.isFinite);
          return { topic: 'Membrane Tracing', text: `Closed-loop tracing achieved ${(S.mean(comps) * 100).toFixed(0)}% mean ridge completeness across ${evalRows.length} wells` };
        }
        if (gid === 'organelle') {
          const lens = evalRows.filter((g) => g.used.length).map((g) => ({ w: g.well, c: g.info.compound, l: g.v['orgNet|meanLength'], m: g.v['orgNet|mitophagyEnrichment'] }));
          const topM = lens.slice().sort((a, b) => (b.m || 0) - (a.m || 0))[0];
          return { topic: 'Organelle Network', text: `Mitochondrial length spans ${fmt(Math.min(...lens.map((x) => x.l)), 1)}–${fmt(Math.max(...lens.map((x) => x.l)), 1)} px${topM && topM.m > 2.5 ? `; mitophagy enriched ${topM.m.toFixed(1)}× in ${topM.c || topM.w}` : ''}` };
        }
        if (gid === 'adc') {
          const kinOk = uptakeKinetics.filter((k) => k.ok);
          const lysoMax = Math.max(0, ...evalRows.filter((g) => g.used.length).map((g) => g.v['adc|lysoDelivery'] || 0));
          return { topic: 'ADC Trafficking', text: `${kinOk.length ? `Uptake t½ = ${kinOk.map((k) => `${k.arm}: ${k.tHalf} frames`).slice(0, 2).join(', ')}` : `Peak internalized share ${(Math.max(0, ...evalRows.map((g) => g.v['adc|internalShare'] || 0)) * 100).toFixed(0)}%`}; up to ${(lysoMax * 100).toFixed(0)}% reaches lysosomes` };
        }
        if (gid === 'fate' && fate.length) {
          const maxDiv = fate.slice().sort((a, b) => b.divisionPct - a.divisionPct)[0];
          const maxDeath = fate.slice().sort((a, b) => b.deathPct - a.deathPct)[0];
          const spd = Number.isFinite(maxDiv.meanSpeedUmPerFrame) ? `; speed ${maxDiv.meanSpeedUmPerFrame} µm/fr` : '';
          return { topic: '4D Live-Cell Lineage', text: `Divisions up to ${maxDiv.divisionPct}% (${maxDiv.info.compound || maxDiv.well}); deaths up to ${maxDeath.deathPct}% (${maxDeath.info.compound || maxDeath.well})${spd}` };
        }
        if (gid === 'cellcycle' && cellCycle) {
          const topS = Object.entries(cellCycle.byWell).sort((a, b) => b[1].s - a[1].s)[0];
          const topResp = responders ? Object.entries(responders.byWell).sort((a, b) => b[1].pct - a[1].pct)[0] : null;
          return { topic: 'Cell Cycle & Responders', text: `S-phase up to ${topS ? topS[1].s : 0}%${topResp ? `; responder subpopulation reaches ${topResp[1].pct}%` : ''}` };
        }
        if (gid === 'count') {
          const toxCount = evalRows.filter((g) => g.used.length && (g.v.count || 0) / negCountMed < 0.62).length;
          return { topic: 'Viability', text: toxCount ? `${plural(toxCount, 'well')} show ≥38% viability loss vs controls` : `Viability preserved across all ${evalRows.length} wells (≥62% of controls)` };
        }
        if (gid === 'coloc') {
          const colD = readouts.find((d) => d.id.startsWith('coloc|'));
          if (colD) {
            const bestC = evalRows.filter((g) => g.used.length).sort((a, b) => (b.v[colD.id] || 0) - (a.v[colD.id] || 0))[0];
            return { topic: 'Colocalization', text: `Peak ${colD.label} = ${fmt(bestC.v[colD.id])} in ${bestC.well}${bestC.info.compound ? ` (${bestC.info.compound})` : ''}` };
          }
        }
        return {
          topic: primObj.label,
          text: hits.length
            ? `${plural(hits.length, 'selective hit')} on ${primObj.label}${activeFit ? ` (${activeFit.compound} EC50 = ${fmt(activeFit.ec50, 2)} ${st.concUnit})` : ''}`
            : `No selective hits crossed |z| ≥ 3 on ${primObj.label}`
        };
      };

      const seenTopics = new Set();
      for (const g of (st.goals || [{ id: R.primaryGoal }])) {
        const cl = clauseFor(g.id);
        if (cl && !seenTopics.has(cl.topic)) {
          seenTopics.add(cl.topic);
          subAnswers.push(cl);
        }
      }
      const headline = subAnswers.slice(0, 3).map((a) => a.text).join(' — ') + '.';

      // 11. Critic & Analyst Findings + Experimental Design Advisor
      const zpStr = Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A';
      const findings = [{
        tone: hits.length || activeFit || (synergy && synergy.verdict === 'Synergistic') ? 'ok' : 'info',
        text: headline,
        evidence: exploratory
          ? `Exploratory baseline (plate median — add ≥3 neg controls for formal Z′). ${subAnswers.length > 1 ? `Answered all ${subAnswers.length} parts of your question.` : ''}`
          : `Assay Z′ = ${zpStr}, SSMD = ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(2) : '—'}, S/B = ${Number.isFinite(pm.sb) ? pm.sb.toFixed(2) : '—'}.`
      }];
      if (confoundedHits.length) {
        findings.push({
          tone: 'warn',
          text: `Confounder Alert: ${plural(confoundedHits.length, 'apparent hit')} coincided with ≥38% cell loss.`,
          evidence: `Wells ${confoundedHits.slice(0, 6).map((g) => g.well + (g.info.compound ? ` (${g.info.compound})` : '')).join(', ')} may reflect cytotoxicity rather than target-specific activity.`
        });
      }
      if (blurredN || damagedN) {
        findings.push({
          tone: 'warn',
          text: `QC auto-excluded ${blurredN} out-of-focus and ${damagedN} damaged field(s).`,
          evidence: `${st.reviewQueue.length} doubtful field(s) queued in the Review List for optional scientist verification.`
        });
      }
      if (edgeTest.flagged) {
        findings.push({
          tone: 'warn',
          text: `Positional Edge Effect Flagged (p = ${edgeTest.pValue}).`,
          evidence: `Border median ${fmt(edgeTest.borderMedian)} vs interior ${fmt(edgeTest.interiorMedian)} (shift ${edgeTest.shiftZ}σ).`
        });
      }
      if (Number.isFinite(pm.zPrime)) {
        findings.push({
          tone: pm.zPrime >= 0.5 ? 'ok' : 'warn',
          text: `Assay QC Verdict: ${pm.zPrime >= 0.5 ? 'HTS-Ready (Excellent)' : pm.zPrime >= 0 ? 'Marginal Separation' : 'Poor Separation'} (Z′ = ${zpStr}).`,
          evidence: `${negRows.length} negative and ${posRows.length} positive control wells evaluated.`
        });
      }

      Object.assign(st.summary, {
        headline, subAnswers, responders, cellCycle, synergy, loeweZip, cellPainting, gritScores,
        uptakeKinetics, fate, organoidGrowth, woundSummary, functional, pca: pcaRes, findings
      });

      const recommendations = PP.autonomy ? PP.autonomy.recommendNextExperiment(st) : [];
      st.summary.recommendations = recommendations;

      this.log('Critic', `QC Audit: ${st.qcStats.passedN}/${st.fields.length} passed, ${st.reviewQueue.length} queued for human review, ${confoundedHits.length} cytotoxic confounder(s).`, null, st.reviewQueue.length || confoundedHits.length ? 'warn' : 'info');
      this.log('Analyst', headline, findings[0].evidence);
    }

    answer(st, question) {
      // First check v5.0 Natural-Language Hypothesis Query Engine (AST comparison / well filter)
      if (PP.campaign) {
        try {
          const hyp = PP.campaign.runHypothesisQuery(st, question);
          if (hyp && hyp.matched) return hyp.text;
        } catch (_) {}
      }
      const q = String(question || '').toLowerCase();
      const s = st.summary;
      const prim = s.readouts.find((d) => d.id === s.primary);
      const pm = s.zMetrics[s.primary];
      const topSelective = s.evalRows.filter((g) => s.hitClasses[g.key] === 'selective' && g.info.role === 'sample').sort((a, b) => Math.abs(b.z[s.primary]) - Math.abs(a.z[s.primary]));
      const toxicHits = s.evalRows.filter((g) => s.hitClasses[g.key] === 'cytotoxic-hit');

      if (/toxic|cytotox|viabil|confound/.test(q)) {
        if (!toxicHits.length) return `No hits are flagged as cytotoxic confounders. All ${s.hits.length} selective hit(s) maintain ≥62% viability.`;
        return `${plural(toxicHits.length, 'well')} show high ${prim.label} alongside ≥38% cell loss: ${toxicHits.slice(0, 6).map((g) => `${g.well} (${g.info.compound || 'sample'}, ${Math.round(g.v.count)} cells, z=${g.z[s.primary].toFixed(1)})`).join('; ')}.`;
      }
      if (/ec50|ic50|dose|potenc/.test(q)) {
        const ok = s.fits.filter((f) => f.ok), no = s.fits.filter((f) => !f.ok);
        const lines = ok.map((f) => `${f.compound}: EC50 = ${fmt(f.ec50, 2)} ${f.concUnit} (95% CI ${fmt(f.ci[0], 2)}–${fmt(f.ci[1], 2)}, R²=${f.r2.toFixed(2)})`);
        if (no.length) lines.push(`Refused: ${no.map((f) => `${f.compound} (${f.reason})`).join('; ')}`);
        return lines.length ? lines.join('\n') : 'No dose-response compound series with ≥5 doses in plate map.';
      }
      if (/synerg|bliss|hsa|loewe|zip|combo/.test(q) && s.synergy) {
        const lz = s.loeweZip ? ` ZIP = ${s.loeweZip.meanZIP} (95% CI [${s.loeweZip.zipCI95.join(', ')}]), Loewe CI = ${s.loeweZip.meanLoeweCI}.` : '';
        return `${s.synergy.drugA} + ${s.synergy.drugB}: ${s.synergy.verdict}. Mean Bliss = ${s.synergy.meanBliss}, HSA = ${s.synergy.meanHSA}.${lz} Strongest well: ${s.synergy.maxPair.well}.`;
      }
      if (/grit|mahalanobis/.test(q) && s.gritScores) {
        return s.gritScores.perturbations.slice(0, 6).map((p) => `${p.compound}: Grit=${p.grit}, Mahalanobis=${p.mahalanobis} (n=${p.nWells})`).join('\n');
      }
      if (/moa|paint|mechan/.test(q) && s.cellPainting) {
        return s.cellPainting.matches.map((m) => `${m.well} (${m.compound}) → ${m.matchedMoa} (r=${m.similarity}, margin ${m.margin})`).join('\n');
      }
      if (/audit|sha|hash|provenance/.test(q) && st.audit) {
        return `FAIR Audit Manifest (${st.audit.schema}): Dataset SHA-256 = ${st.audit.datasetSha256.slice(0, 16)}…, Recipe SHA-256 = ${st.audit.recipeSha256.slice(0, 16)}…, ${st.audit.wellsCount} wells / ${st.audit.fieldsCount} fields.`;
      }
      if (/recommend|next|power|design/.test(q) && s.recommendations && s.recommendations.length) {
        return s.recommendations.map((r) => `• [${r.category}] ${r.action} (${r.rationale})`).join('\n');
      }
      if (/review|doubt|qc|focus|blur|edge|z'/.test(q)) {
        return `Assay Z′ = ${Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A'}, SSMD = ${Number.isFinite(pm.ssmd) ? pm.ssmd.toFixed(2) : 'N/A'}. ${st.qcStats.blurredN} blurred, ${st.qcStats.damagedN} damaged, ${st.reviewQueue.length} fields in review queue. Edge effect: ${s.edgeTest.flagged ? `FLAGGED (p=${s.edgeTest.pValue})` : 'clean'}.`;
      }
      if (/leader|summary|exec/.test(q)) {
        const rec = s.recommendations && s.recommendations[0] ? s.recommendations[0].action : 'Confirm top hits on a biological replicate plate.';
        return `Executive Brief: ${s.headline}\n${s.findings[0].evidence}\nTop Next Experiment: ${rec}`;
      }
      if (topSelective.length) {
        return `${s.headline}\nTop selective hits: ${topSelective.slice(0, 5).map((g) => `${g.well} (${g.info.compound || 'sample'}${g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : ''}): ${fmt(g.v[s.primary])} (z=${g.z[s.primary].toFixed(1)})`).join('; ')}.`;
      }
      return `${s.headline} ${s.findings[0].evidence}`;
    }
  }

  PP.agents = { Orchestrator, parseGoal, pickSample, expandStacks, fmt, VERSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
