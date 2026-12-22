/* The agent: observe -> plan -> act -> check -> repair -> conclude. Every decision is logged with its evidence. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const VERSION = '1.0.0';
  const NUC = /hoechst|dapi|draq|nuc|h2b|syto|dna\b|to-?pro|\bpi\b/i;
  const BODY = /cell\s?mask|tubulin|actin|phalloidin|wga|membrane|cytoplasm|cytosol|tracker|concanavalin|cona|\ber\b|calnexin|vimentin|keratin|ck\d|gapdh|celltrace|cfse/i;
  const MEMB = /cell\s?brite|\bwga\b|membrane|mem\s?(glow|brite)|cadherin|atp1a1|na.?k.?atpase/i;
  const GRAY = /bright\s?field|^bf$|phase|dpc|\bdic\b|transmitted/i;
  const GOALS = [
    ['membrane', /membran|cell ?brite|\bwga\b|cell (outline|border|boundar)|contour|closed.?loop|internali[sz]|surface/i, 'Membrane signal'],
    ['spots', /foci|focus\b|punct|spots?\b|granul|h2ax|53bp1|rad51|lc3|vesic|speckle|droplet|\bpla\b|lysosom|endosom/i, 'Spots per cell'],
    ['translocation', /transloc|nuclear (import|entry|local|accum)|nf-?.?b|foxo|n\/?c ratio|nuc\w* ?(to|\/) ?cyto/i, 'Nuclear to cytoplasmic ratio'],
    ['cellcycle', /cell.?cycle|\bg1\b|\bg2|s.phase|dna content|\bedu\b|mitotic/i, 'DNA-content cell cycle'],
    ['coloc', /co-?.?locali|overlap|correlat/i, 'Channel colocalization'],
    ['count', /count|how many|cell (number|loss)|(fewer|lose|losing|more) cells|viab|prolif|cytotox|surviv|death|kill|growth|number of/i, 'Cell number'],
    ['intensity', /intens|express|level|marker|bright|positiv|induc|knock|degrad/i, 'Marker intensity'],
    ['size', /\bsize|diameter|how (large|big)|\barea\b|\bvolume\b|swell|shrink/i, 'Object size'],
    ['phenotype', /pheno|paint|morpho|profil|differ|unusual|outlier|hit|explor|screen|shape/i, 'Overall phenotype']
  ];
  const f1 = (x, d) => (Number.isFinite(x) ? x.toFixed(d === undefined ? 1 : d) : 'n/a');
  const plural = (n, s) => n.toLocaleString('en-US') + ' ' + s + (n === 1 ? '' : 's');

  function parseGoal(goal) {
    const hits = GOALS.map(([id, re, label]) => { const m = re.exec(goal || ''); return m ? { id, label, at: m.index } : null; }).filter(Boolean).sort((a, b) => a.at - b.at);
    // "How many foci" is a question about foci, not about cells
    const at = hits.findIndex((h) => h.id === 'membrane');
    if (at > 0 && /internali[sz]|surface|membran/i.test(goal)) hits.unshift(...hits.splice(at, 1));
    const sp = hits.find((h) => h.id === 'spots');
    if (sp && hits[0].id === 'count') hits.unshift(...hits.splice(hits.indexOf(sp), 1));
    return hits.length ? hits : [{ id: 'phenotype', label: 'Overall phenotype', at: 0 }];
  }
  function pickSample(fields, n, map) {
    // Spread across the plate, and include controls when they are known: they span the assay range.
    const pick = [], add = (f) => { if (f && !pick.includes(f)) pick.push(f); };
    if (map) for (const role of ['neg', 'pos']) add(fields.find((f) => map[f.well] && map[f.well].role === role));
    for (let i = 0; pick.length < Math.min(n, fields.length) && i < fields.length * 2; i++) add(fields[Math.floor(((i + 0.5) * fields.length) / n) % fields.length] || fields[i % fields.length]);
    for (const f of fields) if (pick.length < Math.min(n, fields.length)) add(f);
    return pick;
  }

  /** Multi-page or multi-band files: decide whether pages are channels, z or time. */
  function expandStacks(planes, info) {
    const total = info.pages * info.bands;
    if (total <= 1) return { planes, note: null };
    if (info.bands > 1) {
      const nm = info.bands === 3 ? ['Red', 'Green', 'Blue'] : null;
      return { planes: planes.flatMap((p) => Array.from({ length: Math.min(info.bands, 5) }, (_, i) => Object.assign({}, p, { band: i, channel: nm ? nm[i] : p.channel + '.' + (i + 1) }))), note: info.bands + ' colour bands per file, treated as channels' };
    }
    let C = info.sizeC, Z = info.sizeZ, T = info.sizeT, guess = false;
    if ((C || 1) * (Z || 1) * (T || 1) !== info.pages) { guess = true; if (info.pages <= 5) { C = info.pages; Z = T = 1; } else { Z = info.pages; C = T = 1; } }
    C = C || 1; Z = Z || 1; T = T || 1;
    const size = { C, Z, T }, out = [];
    for (const p of planes) for (let i = 0; i < info.pages; i++) {
      let r = i; const ix = {};
      for (const a of info.order) { ix[a] = r % size[a]; r = Math.floor(r / size[a]); }
      out.push(Object.assign({}, p, { page: i, channel: C > 1 ? (info.names && info.names[ix.C]) || 'ch' + (ix.C + 1) : p.channel, z: Z > 1 ? ix.Z + 1 : p.z, t: T > 1 ? ix.T + 1 : p.t }));
    }
    return { planes: out, note: info.pages + ' pages per file, read as ' + C + ' channel(s) x ' + Z + ' z x ' + T + ' time' + (guess ? ' (guessed: the file does not say)' : '') };
  }

  class Agent {
    constructor(o) { this.pool = o.pool; this.emit = o.emit || (() => {}); this.approve = o.approve; this.model = o.model || null; this.stopped = false; }
    stop() { this.stopped = true; }
    check() { if (this.stopped) throw Object.assign(new Error('Stopped'), { stopped: true }); }
    log(phase, text, evidence, tone) { const e = { phase, text, evidence: evidence || null, tone: tone || 'info', at: new Date().toISOString() }; this.trace.push(e); this.emit('log', e); }

    /** input: {entries, goal, plateMap, channelNames, recipe, diameter, xml, sampleSize} */
    async run(input) {
      this.trace = [];
      const st = (this.state = { version: VERSION, input: { goal: input.goal || '', location: input.location || '' }, plateMap: input.plateMap || {}, concUnit: input.concUnit || '', excluded: Object.assign({}, input.excluded), started: new Date().toISOString(), trace: this.trace, planner: this.model ? this.model.name : 'built-in rules' });
      // ---------- OBSERVE
      this.emit('phase', 'survey');
      const L = HCI.layout.parse(input.entries);
      if (!L.planes.length) throw new Error('No TIFF, PNG or JPEG images were found at this location.');
      const meta = input.xml ? HCI.layout.parseHarmonyIndex(input.xml) : { names: {}, pixelSize: null };
      const info = await this.pool.run({ type: 'inspect', src: L.planes[0].src });
      this.check();
      const ex = expandStacks(L.planes, info);
      let planes = ex.planes;
      const names = Object.assign({}, meta.names, input.channelNames || {});
      let fields = HCI.layout.group(planes);
      const channels = [...new Set(planes.map((p) => p.channel))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      const full = fields.filter((f) => channels.every((c) => f.channels[c]));
      const partial = fields.length - full.length;
      if (!full.length) throw new Error('No field has all channels (' + channels.join(', ') + '). The file names may mix several datasets.');
      fields = full;
      const wells = [...new Set(fields.map((f) => f.well))], plates = [...new Set(fields.map((f) => f.plate))], times = [...new Set(fields.map((f) => f.t))].sort((a, b) => a - b);
      const zN = Math.max(...fields.slice(0, 50).map((f) => f.channels[channels[0]].length));
      const label = (c) => names[c] || c;
      Object.assign(st, { instrument: L.instrument, rule: L.rule, channels, names, label, fields, wells, plates, times, pixelSize: meta.pixelSize || info.pixelSize || null, format: HCI.layout.plateFormat(wells), info });
      this.log('survey', `Found ${plural(planes.length, 'image plane')}: ${plural(plates.length, 'plate')}, ${plural(wells.length, 'well')}, ${plural(fields.length, 'field')}, ${plural(channels.length, 'channel')}${zN > 1 ? ', ' + zN + ' z planes' : ''}${times.length > 1 ? ', ' + times.length + ' time points' : ''}.`,
        `Naming: ${L.instrument}. Images are ${info.width} x ${info.height}, ${info.bits}-bit.${ex.note ? ' ' + ex.note + '.' : ''}`);
      if (L.unmatched.length) this.log('survey', `${plural(L.unmatched.length, 'image')} did not match the naming pattern and will be left out.`, L.unmatched.slice(0, 3).join(', '), 'warn');
      if (partial) this.log('survey', `${plural(partial, 'field')} missing at least one channel; left out.`, null, 'warn');
      if (info.bits === 8) this.log('survey', 'These are 8-bit images. Counts and shapes are fine; intensity comparisons have limited range.', null, 'warn');
      if (zN > 1) this.log('survey', `Z planes are combined by maximum projection.`, 'Objects stacked above one another cannot be told apart in a projection.', 'warn');

      const sampleN = Math.min(fields.length, input.sampleSize || 6), sample = pickSample(fields, sampleN, st.plateMap);
      st.sample = sample.map((f) => f.key);
      this.emit('phase', 'look');
      const seen = await Promise.all(sample.map((f) => this.pool.run({ type: 'describe', field: f })));
      this.check();
      const S = HCI.stats, ch = {};
      for (const c of channels) {
        const g = (k) => seen.map((r) => r.stats[c][k]);
        ch[c] = { offset: Math.min(...g('offset')), noise: S.median(g('noise')), snr: S.median(g('snr')), saturated: Math.max(...g('saturated')), nucLike: S.mean(g('nucLike')), gray: GRAY.test(label(c)) || g('bright').filter(Boolean).length > seen.length / 2, diams: seen.map((r) => r.stats[c].diams) };
      }
      st.channelStats = ch;
      this.log('look', `Looked closely at ${plural(sample.length, 'sample field')} spread across the plate.`, channels.map((c) => `${label(c)}: signal/noise ${f1(ch[c].snr, 0)}, nucleus-like ${f1(100 * ch[c].nucLike, 0)}%${ch[c].gray ? ', looks like transmitted light' : ''}`).join('\n'));
      for (const c of channels) if (ch[c].saturated > 0.001) this.log('look', `${label(c)} is saturated in up to ${f1(100 * ch[c].saturated, 1)}% of pixels.`, 'Intensities of the brightest cells are underestimated.', 'warn');

      // ---------- PLAN
      this.emit('phase', 'plan');
      let goals = parseGoal(st.input.goal), R;
      if (input.recipe) {
        R = JSON.parse(JSON.stringify(input.recipe));
        const missing = [R.segChannel, R.body.channel, R.membrane && R.membrane.channel, ...R.spots.map((s) => s.channel)].filter((c) => c && !channels.includes(c));
        if (missing.length) throw new Error('The recipe expects channel ' + missing.join(', ') + ', which this dataset does not have.');
        R.locked = true;
        this.log('plan', 'Using the saved recipe unchanged, so results are comparable with the earlier run.', `Nuclei from ${label(R.segChannel)}, ${f1(R.diam, 0)} px, ${R.seg.method}.`);
      } else R = await this.plan(goals, sample, input);
      this.check();
      st.recipe = R;
      if (this.approve) { const ok = await this.approve(R); if (ok === false) this.stop(); this.check(); }

      // ---------- ACT
      this.emit('phase', 'measure');
      this.emit('plan', R);
      let done = 0;
      st.results = new Map();
      const fails = [], t0 = Date.now();
      await Promise.all(fields.map(async (f) => {
        if (this.stopped) return;
        try {
          const r = await this.pool.run({ type: 'field', field: f, recipe: R }, () => this.stopped);
          if (r) st.results.set(f.key, r);
        } catch (e) { fails.push([f.key, e.message]); }
        this.emit('progress', { done: ++done, total: fields.length, field: f, ms: Date.now() - t0 });
      }));
      this.check();
      if (!st.results.size) throw new Error('Every field failed. First error: ' + (fails[0] || ['', 'unknown'])[1]);
      const nCells = [...st.results.values()].reduce((s, r) => s + r.n, 0);
      this.log('measure', `Measured ${plural(nCells, R.object === 'spheroid' ? 'object' : 'cell')} in ${plural(st.results.size, 'field')}.`, `${[...st.results.values()][0].cols.length} features each, ${f1((Date.now() - t0) / 1000)} s.`);
      if (fails.length) this.log('measure', `${plural(fails.length, 'field')} could not be read.`, fails.slice(0, 3).map((f) => f.join(': ')).join('\n'), 'warn');
      st.failed = fails;

      // ---------- CHECK
      this.emit('phase', 'check');
      this.qc();
      // ---------- CONCLUDE
      this.emit('phase', 'conclude');
      st.finished = new Date().toISOString();
      summarise(st);
      for (const f of st.summary.findings) this.log('conclude', f.text, f.evidence, f.tone);
      if (this.model) {
        try { st.narrative = await this.model.interpret(st); } catch (e) { this.log('conclude', 'The language model could not write its interpretation: ' + e.message, 'The measurements and findings above do not depend on it.', 'warn'); }
      }
      this.emit('phase', 'done');
      return st;
    }

    async plan(goals, sample, input) {
      const st = this.state, ch = st.channelStats, label = st.label, S = HCI.stats, C = st.channels;
      const usable = C.filter((c) => !ch[c].gray);
      if (!usable.length) throw new Error('Only transmitted-light images were found. This agent needs at least one fluorescence channel to find nuclei.');
      const rank = usable.map((c) => ({ c, s: ch[c].nucLike + (NUC.test(label(c)) ? 1 : 0) + (c === usable[0] ? 0.05 : 0) })).sort((a, b) => b.s - a.s);
      let seg = rank[0].c, why = NUC.test(label(seg)) ? 'its name is a nuclear stain' : 'its objects look most like nuclei', extra = null;
      if (this.model) {
        try {
          extra = await this.model.plan(st, goals);
          if (extra.segChannel && usable.includes(extra.segChannel) && extra.segChannel !== seg) { seg = extra.segChannel; why = 'chosen by the language model'; }
          const g = (extra.analyses || []).map((id) => GOALS.find((x) => x[0] === id)).filter(Boolean).map(([id, , lab]) => ({ id, label: lab }));
          if (g.length) goals = g;
          this.log('plan', 'Language model read the question as: ' + goals.map((x) => x.label.toLowerCase()).join(', ') + '.', String(extra.rationale || '').slice(0, 500));
        } catch (e) { extra = null; this.log('plan', 'Language model planning failed, so built-in rules made the plan: ' + e.message, null, 'warn'); }
      }
      const object = /spheroid|organoid|coloni|tumou?roid/i.test(st.input.goal) ? 'spheroid' : 'nucleus';
      this.log('plan', `Using ${label(seg)} to find ${object === 'spheroid' ? 'spheroids' : 'nuclei'}: ${why}.`, rank.map((r) => `${label(r.c)}: ${f1(100 * ch[r.c].nucLike, 0)}% nucleus-like`).join('\n'));

      let diams;
      if (input.diameter) diams = [input.diameter];
      else {
        const lo = S.median(ch[seg].diams.map((d) => d[0])), hi = S.median(ch[seg].diams.map((d) => d[d.length - 1]));
        diams = [lo, hi].filter(Number.isFinite);
        if (diams.length > 1 && Math.abs(Math.log(diams[0] / diams[1])) < 0.12) diams.pop();
        if (!diams.length) diams = [st.info.width / 40];
      }
      const V = HCI.vision, jobs = (cands, ds) => Promise.all(sample.map((f) => this.pool.run({ type: 'tune', field: f, only: [seg], channel: seg, diams: ds, candidates: cands })));
      const pool = (res) => { const m = new Map(); res.forEach((rows) => rows.forEach((r) => { const k = [r.diam, r.method, r.smooth, r.split, r.sens].join('|'); if (!m.has(k)) m.set(k, Object.assign({}, r, { all: [] })); m.get(k).all.push(r); })); return [...m.values()].map((r) => Object.assign(r, { score: S.mean(r.all.map((x) => x.total)) })).sort((a, b) => b.score - a.score); };
      const base = V.candidates(0);
      let table = pool(await jobs(base, diams));
      this.check();
      const first = table[0].score, more = V.candidates(1).slice(base.length);
      table = table.concat(pool(await jobs(more, [table[0].diam]))).sort((a, b) => b.score - a.score);
      this.check();
      const best = table[0], parts = ['solidity', 'sizes', 'edges', 'contrast', 'coverage'].map((k) => [k, S.mean(best.all.map((x) => x[k]))]);
      this.log('plan', `Tried ${table.length} ways to segment and kept the best: ${best.method} threshold, ${f1(best.diam, 0)} px objects.`,
        `Self-score ${f1(100 * best.score, 0)} of 100 (first pass ${f1(100 * first, 0)}, worst ${f1(100 * table[table.length - 1].score, 0)}). ` + parts.map(([k, v]) => `${k} ${f1(100 * v, 0)}`).join(', ') + '.');
      if (best.score < 0.55) this.log('plan', 'I am not confident in this segmentation. Check the outlines before using the numbers.', 'Self-score is below 55. Setting the object diameter by hand often fixes this.', 'warn');

      const R = { version: VERSION, object, segChannel: seg, diam: best.diam, seg: { method: best.method, smooth: best.smooth, split: best.split, sens: best.sens }, score: best.score, repairBelow: Math.max(0.3, best.score - 0.2),
        offsets: Object.fromEntries(C.map((c) => [c, ch[c].offset])), noise: Object.fromEntries(C.map((c) => [c, ch[c].noise])), body: { channel: null, threshold: 0, reach: object === 'spheroid' ? 0.15 : 0.6 }, spots: [], coloc: false, analyses: goals.map((g) => g.id), names: st.names, tried: table.map((r) => ({ diam: r.diam, method: r.method, smooth: r.smooth, split: r.split, sens: r.sens, score: r.score })) };

      let others = usable.filter((c) => c !== seg); const goalText = st.input.goal.toLowerCase();
      R.membrane = null;
      const wantMem = R.analyses.includes('membrane'), byDye = others.find((c) => MEMB.test(label(c)));
      if (object !== 'spheroid' && others.length && (wantMem || byDye)) {
        const cand = byDye ? [byDye] : others, pr = await Promise.all(sample.map((f) => this.pool.run({ type: 'membrane', field: f, recipe: R, channels: cand })));
        this.check();
        const rk = cand.map((c) => ({ c, t: S.median(pr.map((p) => p[c].traced)), q: S.median(pr.map((p) => p[c].snr)) })).sort((a, b) => b.t - a.t || b.q - a.q), top = rk[0];
        R.membrane = { channel: top.c, reach: 3 };
        this.log('plan', `Cell outlines are traced as closed loops along ${label(top.c)}, one per nucleus.`, `${byDye ? 'Its name is a membrane stain.' : 'No channel is named as a membrane stain, so I took the one with the clearest outlines. Name it in settings to change this.'} ${f1(100 * top.t, 0)}% of sample cells have real membrane signal under most of their loop, measured against what the tracer finds in pure noise.`);
        if (top.t < 0.5) this.log('plan', `${label(top.c)} is too dim here to trust most outlines.`, 'Loops without enough signal are drawn but left out of membrane and cell-area results. Longer exposure, 2x2 binning or frame averaging would help most.', 'warn');
      } else if (wantMem) { this.log('plan', 'A membrane question needs a membrane channel besides the nuclear one.', null, 'warn'); R.analyses = R.analyses.filter((g) => g !== 'membrane'); }
      if (R.membrane) others = others.filter((c) => c !== R.membrane.channel);
      const norm = (s) => s.toLowerCase().replace(/γ/g, 'g').replace(/[^a-z0-9]/g, '');
      const named = others.filter((c) => { const n = norm(label(c)); return n.length > 2 && norm(goalText).includes(n); });
      if (extra && extra.targetChannel && others.includes(extra.targetChannel)) named.unshift(extra.targetChannel);
      if (others.length) {
        const bs = await Promise.all(sample.map((f) => this.pool.run({ type: 'body', field: f, recipe: R })));
        this.check();
        const con = others.map((c) => ({ c, v: S.median(bs.map((b) => b[c].contrast)), t: S.median(bs.map((b) => b[c].threshold)) })).sort((a, b) => b.v - a.v);
        const byName = con.find((x) => BODY.test(label(x.c)) && x.v > 1), pick = byName || (con[0].v > 3 ? con[0] : null);
        if (pick && !R.membrane && object !== 'spheroid') { R.body.channel = pick.c; R.body.threshold = pick.t; R.body.reach = 1.2; }
        if (!R.membrane) this.log('plan', R.body.channel ? `Cell outlines come from ${label(R.body.channel)}, spreading out from each nucleus.` : 'No clear cell-body stain, so cytoplasm is a ring around each nucleus.', con.map((x) => `${label(x.c)}: signal around nuclei ${f1(x.v)}`).join('\n') + (R.body.channel ? '' : '\nCell area is not meaningful with a ring.'));
        const free = others.filter((c) => c !== R.body.channel), target = named[0] || (free.length ? free.sort((a, b) => ch[b].snr - ch[a].snr)[0] : others[0]);
        R.target = target;
        if (R.analyses.includes('spots')) {
          const sigma = Math.max(0.8, Math.min(2.2, R.diam / 28)), nz = (await Promise.all(sample.map((f) => this.pool.run({ type: 'spotNoise', field: f, recipe: R, channel: target, sigma })))).filter(Number.isFinite);
          if (nz.length) {
            const s = S.quantile(nz, 0.25), thr = Math.max(5 * s, 3 * ch[target].noise * 0.35), where = /cytoplas|lc3|vesic|granul|lysos|endos|droplet|cell/i.test(st.input.goal) && !/h2ax|53bp1|rad51|nuclear/i.test(st.input.goal) ? 'cell' : 'nucleus';
            R.spots.push({ channel: target, sigma, threshold: thr, where });
            this.log('plan', `Counting spots in ${label(target)} inside each ${where}, with one threshold for the whole plate.`, `Threshold ${f1(thr)} grey levels = 5x the quietest sample fields' background variation. A fixed threshold keeps wells comparable.` + (named.length ? '' : ' Channel chosen by me because your question did not name one.'));
          }
        } else if (['intensity', 'translocation'].some((g) => R.analyses.includes(g))) this.log('plan', `The marker of interest is taken to be ${label(target)}.`, named.length ? 'Named in your question.' : 'Your question did not name a channel, so I chose the strongest free one. Name it to change this.', named.length ? 'info' : 'warn');
        R.coloc = R.analyses.includes('coloc') || (R.analyses.includes('phenotype') && others.length > 1 && others.length <= 3);
        if (R.analyses.includes('coloc') && others.length < 2) { this.log('plan', 'Colocalization needs two non-nuclear channels; only one is present.', null, 'warn'); R.analyses = R.analyses.filter((g) => g !== 'coloc'); }
      } else {
        if (R.membrane) R.target = null;
        const drop = R.analyses.filter((g) => ['spots', 'intensity', 'translocation', 'coloc'].includes(g));
        if (drop.length) this.log('plan', R.membrane ? 'Only nuclear and membrane channels are present, so there is no further marker to measure.' : 'Only a nuclear channel is present, so I can report number, shape and DNA content, not a second marker.', null, 'warn');
        R.analyses = R.analyses.filter((g) => !drop.includes(g));
      }
      if (!R.analyses.length) R.analyses = ['count', 'phenotype'];
      return R;
    }

    qc() {
      const st = this.state, S = HCI.stats, res = [...st.results.entries()], sharp = res.map(([, r]) => r.sharp).filter((x) => x !== null), m = S.median(sharp), s = S.mad(sharp) || 0;
      st.qc = {};
      const blur = [], empty = [], weak = [], fixed = [];
      for (const [k, r] of res) {
        const q = { flags: [], fail: false };
        if (!r.n) { q.flags.push('no cells'); empty.push(k); }
        else if (r.sharp !== null && sharp.length >= 8 && r.sharp < 0.72 * m && r.sharp < m - 4 * s) { q.flags.push('out of focus'); q.fail = true; blur.push(k); }
        if (r.repaired) { q.flags.push('re-segmented'); fixed.push(k); }
        if (r.n && r.q.total < st.recipe.repairBelow) { q.flags.push('low segmentation score'); weak.push(k); }
        st.qc[k] = q;
      }
      const nm = (k) => { const p = k.split('|'); return p[1] + ' field ' + p[2]; }, list = (a) => a.slice(0, 6).map(nm).join(', ') + (a.length > 6 ? ' and ' + (a.length - 6) + ' more' : '');
      if (blur.length) this.log('check', `${plural(blur.length, 'field')} out of focus; excluded from all results.`, list(blur) + '. Nuclear edges are under 72% as steep as the plate typical.', 'warn');
      if (empty.length) this.log('check', `${plural(empty.length, 'field')} with no cells. Kept, because that can be a real effect.`, list(empty), 'warn');
      if (fixed.length) this.log('check', `Re-segmented ${plural(fixed.length, 'field')} that scored badly on the first pass.`, list(fixed));
      if (weak.length) this.log('check', `${plural(weak.length, 'field')} still scored low after a second attempt. Worth a look.`, list(weak), 'warn');
      if (!blur.length && !empty.length && !weak.length) this.log('check', 'All fields passed focus and segmentation checks.', null, 'good');
    }
  }

  // ------------------------------------------------------------------ statistics (re-runs instantly after edits)
  function summarise(st) {
    const S = HCI.stats, R = st.recipe, label = st.label, seg = R.segChannel, groups = new Map();
    for (const f of st.fields) {
      const r = st.results.get(f.key); if (!r) continue;
      const k = [f.plate, f.well, f.t].join('|');
      if (!groups.has(k)) groups.set(k, { key: k, plate: f.plate, well: f.well, t: f.t, fields: [], used: [], info: st.plateMap[f.well] || { role: 'sample', compound: '', conc: null } });
      const g = groups.get(k); g.fields.push(f.key);
      if (!st.excluded[f.key] && !st.excluded[f.well] && !(st.qc[f.key] || {}).fail) g.used.push(r);
    }
    const rows = [...groups.values()], cols = (rows.find((r) => r.used.length) || { used: [{ cols: [] }] }).used[0].cols, ix = (n) => cols.indexOf(n), iEdge = ix('edge');
    const iOk = ix('mem_ok'), needsLoop = (n) => iOk >= 0 && /cell_area|cell_mean|cyto_mean|nc_ratio|mem_mean|mem_excess|mem_ratio|texture|pearson/.test(n); // unsupported outlines never reach the averages
    const pull = (g, name) => { const j = ix(name), out = []; if (j < 0) return out; const lp = needsLoop(name); for (const r of g.used) for (let i = 0; i < r.n; i++) if (!r.data[iEdge][i] && (!lp || r.data[iOk][i])) out.push(r.data[j][i]); return out; };
    const neg = rows.filter((r) => r.info.role === 'neg' && r.used.length), pos = rows.filter((r) => r.info.role === 'pos' && r.used.length);
    const D = [];
    const def = (id, lab, unit, fn, big) => D.push({ id, label: lab, unit, fn, higher: big });
    const obj = R.object === 'spheroid' ? 'Spheroids' : 'Cells';
    def('count', obj + ' per field', '', (g) => (g.used.length ? S.mean(g.used.map((r) => r.n)) : NaN));
    const px = st.pixelSize, area = px ? px * px : 1, au = px ? 'µm²' : 'px';
    def('nuc_area', (R.object === 'spheroid' ? 'Spheroid' : 'Nuclear') + ' area', au, (g) => S.median(pull(g, 'nuc_area')) * area);
    def('nuc_form', 'Roundness', '', (g) => S.median(pull(g, 'nuc_form')));
    if (R.body.channel || R.membrane) def('cell_area', 'Cell area', au, (g) => S.median(pull(g, 'cell_area')) * area);
    if (R.membrane) { const m = R.membrane.channel; def('mem_traced', 'Cells with a supported membrane outline', '%', (g) => { const v = pull(g, 'mem_ok'); return v.length ? 100 * S.mean(v) : NaN; }); def(m + '|mem_mean', label(m) + ' at membrane', '', (g) => S.median(pull(g, m + '|mem_mean'))); def(m + '|mem_excess', label(m) + ' membrane minus cytoplasm', '', (g) => S.median(pull(g, m + '|mem_excess'))); }
    def(seg + '|nuc_total', label(seg) + ' total per nucleus', '', (g) => S.median(pull(g, seg + '|nuc_total')));
    def(seg + '|nuc_cv', label(seg) + ' unevenness', '', (g) => S.median(pull(g, seg + '|nuc_cv')));
    for (const c of st.channels) {
      if (c === seg || st.channelStats[c].gray || (R.membrane && c === R.membrane.channel)) continue;
      if (R.membrane) { def(c + '|mem_mean', label(c) + ' at membrane', '', (g) => S.median(pull(g, c + '|mem_mean'))); def(c + '|mem_excess', label(c) + ' membrane minus cytoplasm', '', (g) => S.median(pull(g, c + '|mem_excess'))); def(c + '|mem_ratio', label(c) + ' membrane/cytoplasm', '', (g) => S.median(pull(g, c + '|mem_ratio'))); }
      def(c + '|nuc_mean', label(c) + ' in nucleus', '', (g) => S.median(pull(g, c + '|nuc_mean')));
      def(c + '|cell_mean', label(c) + ' in cell', '', (g) => S.median(pull(g, c + '|cell_mean')));
      def(c + '|nc_ratio', label(c) + ' nucleus/cytoplasm', '', (g) => S.median(pull(g, c + '|nc_ratio')));
      def(c + '|texture', label(c) + ' texture', '', (g) => S.median(pull(g, c + '|texture')));
      if (neg.length >= 3) { const t = S.quantile(neg.flatMap((g) => pull(g, c + '|cell_mean')), 0.95); def(c + '|positive', label(c) + ' positive cells', '%', (g) => { const v = pull(g, c + '|cell_mean').filter(Number.isFinite); return v.length ? (100 * v.filter((x) => x > t).length) / v.length : NaN; }); }
      if (ix(c + '|spots') >= 0) {
        def(c + '|spots', label(c) + ' spots per cell', '', (g) => S.mean(pull(g, c + '|spots')));
        const t = Math.max(1, neg.length >= 3 ? S.quantile(neg.flatMap((g) => pull(g, c + '|spots')), 0.95) : 3);
        def(c + '|spotpos', `Cells with more than ${f1(t, 0)} ${label(c)} spots`, '%', (g) => { const v = pull(g, c + '|spots'); return v.length ? (100 * v.filter((x) => x > t).length) / v.length : NaN; });
      }
    }
    for (const c of cols) if (/~.*\|pearson$/.test(c)) { const [a, b] = c.split('|')[0].split('~'); def(c, `${label(a)} / ${label(b)} correlation`, 'r', (g) => S.median(pull(g, c))); }
    let cyc = null;
    if (R.analyses.includes('cellcycle')) {
      const ref = (neg.length >= 3 ? neg : rows).flatMap((g) => pull(g, seg + '|nuc_total'));
      cyc = S.cellCycle(null, ref);
      if (cyc) for (const [p, l] of [['subG1', 'Sub-G1'], ['G1', 'G1'], ['S', 'S phase'], ['G2M', 'G2/M'], ['over4N', 'Over 4N']])
        def('cc_' + p, l + ' (DNA content)', '%', (g) => { const v = pull(g, seg + '|nuc_total').map(cyc.phase).filter(Boolean); return v.length ? (100 * v.filter((x) => x === p).length) / v.length : NaN; });
    }
    for (const g of rows) { g.v = {}; g.z = {}; g.cells = g.used.reduce((s, r) => s + r.n, 0); for (const d of D) g.v[d.id] = d.fn(g); }

    // Normalise within plate and time point
    const strata = new Map();
    for (const g of rows) { const k = g.plate + '|' + g.t; if (!strata.has(k)) strata.set(k, []); strata.get(k).push(g); }
    let refKind = 'neg';
    for (const gs of strata.values()) {
      const n = gs.filter((g) => g.info.role === 'neg' && g.used.length), ref = n.length >= 3 ? n : gs.filter((g) => g.used.length);
      if (n.length < 3) refKind = 'plate';
      for (const d of D) { const { z } = S.robustZ(gs.map((g) => g.v[d.id]), ref.map((g) => g.v[d.id])); gs.forEach((g, i) => (g.z[d.id] = ref.length >= 3 ? z[i] : NaN)); }
    }
    for (const d of D) d.zprime = S.zPrime(pos.map((g) => g.v[d.id]), neg.map((g) => g.v[d.id]));

    const T = R.target, byGoal = { membrane: R.membrane && (T || R.membrane.channel) + '|mem_excess', spots: T && T + '|spots', translocation: T && T + '|nc_ratio', cellcycle: 'cc_G2M', coloc: (D.find((d) => /pearson$/.test(d.id)) || {}).id, count: 'count', size: R.membrane && /cell (size|area)/i.test(st.input.goal) ? 'cell_area' : 'nuc_area', intensity: T && T + '|cell_mean', phenotype: '_distance' };

    // Phenotypic distance over non-redundant readouts
    const live = rows.filter((g) => g.used.length && g.cells > 0), feats = [];
    for (const d of D) { if (/positive$|spotpos$|^mem_traced$/.test(d.id)) continue; const v = live.map((g) => g.z[d.id]); if (v.filter(Number.isFinite).length < 0.7 * v.length || S.sd(v) < 1e-6) continue; if (!feats.some((k) => Math.abs(S.corr(live.map((g) => g.z[k]), v)) > 0.95)) feats.push(d.id); }
    for (const g of rows) { const v = feats.map((k) => g.z[k]).filter(Number.isFinite).map((z) => Math.max(-20, Math.min(20, z))); g.v._distance = v.length && g.cells ? Math.sqrt(v.reduce((s, z) => s + z * z, 0) / v.length) : NaN; }
    for (const gs of strata.values()) { const ng = gs.filter((g) => g.info.role === 'neg' && g.used.length), ref = (ng.length >= 3 ? ng : gs).map((g) => g.v._distance), m = S.median(ref), n = ref.length, s = Math.max(S.mad(ref) || 0, n < 20 ? (S.sd(ref) || 0) * (1 + 1.6 / Math.max(1, n - 1)) : 0, 0.15); gs.forEach((g) => (g.z._distance = gs.length >= 3 ? (g.v._distance - m) / s : NaN)); }
    D.unshift({ id: '_distance', label: 'Overall phenotype shift', unit: '', zprime: S.zPrime(pos.map((g) => g.v._distance), neg.map((g) => g.v._distance)) });
    const P = live.length >= 6 ? S.pca(live.map((g) => feats.map((k) => Math.max(-20, Math.min(20, Number.isFinite(g.z[k]) ? g.z[k] : 0)))), 2) : null;
    const pcaOut = P && { ev: P.ev, pts: live.map((g, i) => ({ key: g.key, x: P.scores[i][0], y: P.scores[i][1] || 0 })), top: P.loads.map((v) => v.map((x, i) => [feats[i], x]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3)) };

    let primary = st.primaryOverride && D.some((d) => d.id === st.primaryOverride) ? st.primaryOverride : R.analyses.map((g) => byGoal[g]).find((id) => id && D.some((d) => d.id === id)) || 'count';
    const pd = D.find((d) => d.id === primary);

    // Dose response
    const fits = [], tLast = st.times[st.times.length - 1], cps = [...new Set(rows.filter((g) => g.info.role === 'sample' && g.info.compound && g.info.conc > 0).map((g) => g.info.compound))];
    for (const c of cps) { const gs = rows.filter((g) => g.info.compound === c && g.info.conc > 0 && g.t === tLast && g.used.length && Number.isFinite(g.v[primary])); fits.push(Object.assign({ compound: c }, S.fit4PL(gs.map((g) => g.info.conc), gs.map((g) => g.v[primary])))); }

    const hits = rows.filter((g) => g.info.role === 'sample' && g.used.length && Math.abs(g.z[primary]) >= 3).sort((a, b) => Math.abs(b.z[primary]) - Math.abs(a.z[primary]));
    const findings = [], F = (text, evidence, tone) => findings.push({ text, evidence, tone: tone || 'info' });
    const nm = (g) => g.well + (st.plates.length > 1 ? ' (' + g.plate.split('/').pop() + ')' : '') + (st.times.length > 1 ? ' t' + g.t : '');
    const samples = rows.filter((g) => g.info.role === 'sample' && g.used.length);
    if (rows.length < 3) F(`${pd.label}: ` + rows.map((g) => `${nm(g)} ${sig(g.v[primary])}`).join(', ') + '.', 'With fewer than three wells there is no basis for comparison.');
    else if (refKind === 'neg') F(hits.length ? `${hits.length} of ${plural(samples.length, 'test well')} differ from controls in ${lower(pd.label)}.` : `No test well differs clearly from controls in ${lower(pd.label)}.`, (hits.length ? 'Strongest: ' + hits.slice(0, 5).map((g) => `${nm(g)} (${sig(g.v[primary])}, z ${f1(g.z[primary])})`).join(', ') + '. ' : '') + `Controls: ${sig(S.median(neg.map((g) => g.v[primary])))}${pd.unit ? ' ' + pd.unit : ''}; test wells: ${sig(Math.min(...S.fin(samples.map((g) => g.v[primary]))))} to ${sig(Math.max(...S.fin(samples.map((g) => g.v[primary]))))}. Cut-off: 3 robust standard deviations from ${neg.length} control wells.`, hits.length && !(pd.zprime < 0) ? 'good' : 'info');
    else F(hits.length ? `${plural(hits.length, 'well')} stand out from the plate in ${lower(pd.label)}. Exploratory only.` : `No well stands out from the plate in ${lower(pd.label)}.`, (hits.length ? hits.slice(0, 5).map((g) => `${nm(g)} (${sig(g.v[primary])}, z ${f1(g.z[primary])})`).join(', ') + '. ' : '') + 'Fewer than 3 negative control wells were given, so wells are compared with the plate median. If most wells are active this will miss them.', 'warn');
    if (Number.isFinite(pd.zprime)) F(`Assay window for ${lower(pd.label)}: Z' = ${f1(pd.zprime, 2)}.`, pd.zprime >= 0.5 ? `Above 0.5, the usual bar for a screen-ready assay (${pos.length} positive, ${neg.length} negative wells).` : `Below the usual 0.5 bar for a screen-ready assay (${pos.length} positive, ${neg.length} negative wells).`, pd.zprime >= 0.5 ? 'good' : 'warn');
    const bestZ = D.filter((d) => Number.isFinite(d.zprime) && d.id !== primary).sort((a, b) => b.zprime - a.zprime)[0];
    if (bestZ && Number.isFinite(pd.zprime) && bestZ.zprime > pd.zprime + 0.15) F(`${bestZ.label} separates your controls better (Z' = ${f1(bestZ.zprime, 2)}).`, `Best of ${D.length} readouts on this plate. Confirm on another plate before switching.`);
    for (const f of fits) F(f.ok ? `${f.compound}: EC50 ${sig(f.ec50)}${st.concUnit ? ' ' + st.concUnit : ''} for ${lower(pd.label)}.` : `${f.compound}: no EC50 reported, ${f.reason}.`, f.ok ? `95% interval ${sig(f.ci[0])} to ${sig(f.ci[1])}, R² ${f1(f.r2, 2)}, ${f.n} wells from one experiment.` : null, f.ok ? 'good' : 'info');
    if (primary !== 'count' && refKind === 'neg') {
      const c0 = S.median(neg.map((g) => g.v.count)), low = hits.filter((g) => g.v.count < 0.5 * c0);
      if (low.length) F(`${low.length} of those ${hits.length} wells also lost more than half their cells.`, low.slice(0, 6).map((g) => `${nm(g)} (${sig(g.v.count)} vs ${sig(c0)})`).join(', ') + '. The effect there may be secondary to toxicity.', 'warn');
    }
    for (const sp of R.spots) {
      const id = sp.channel + '|spots', room = (S.median(rows.map((g) => S.median(pull(g, sp.where === 'cell' ? 'cell_area' : 'nuc_area')))) || 0) / (Math.PI * (2.5 * sp.sigma) ** 2), full = rows.filter((g) => g.v[id] > 0.35 * room);
      if (full.length) F(`Spots are crowded in ${plural(full.length, 'well')}, so counts there are probably too low.`, `More than ${f1(0.35 * room, 0)} spots per ${sp.where} starts to merge at this resolution. That can also pull an EC50 to a lower dose. A higher-magnification image would resolve them.`, 'warn');
    }
    if (R.membrane) {
      const v = rows.filter((g) => g.used.length && g.cells), all = S.median(v.map((g) => g.v.mem_traced)), poor = v.filter((g) => g.v.mem_traced < 50);
      F(`${f1(all, 0)}% of cells in a typical well have a supported ${label(R.membrane.channel)} outline.`, 'Only these cells count toward membrane, cytoplasm and cell-area results. Support is judged against loops traced in pure noise.', all < 50 ? 'warn' : 'info');
      if (poor.length) F(`Membrane signal is too weak in ${plural(poor.length, 'well')}: fewer than half the cells could be outlined.`, poor.slice(0, 8).map((g) => `${nm(g)} (${f1(g.v.mem_traced, 0)}%)`).join(', ') + '. Treat their membrane values with caution.', 'warn');
    }
    const few = rows.filter((g) => g.used.length && g.cells < 30 && R.object !== 'spheroid');
    if (few.length) F(`${plural(few.length, 'well')} with fewer than 30 cells; averages there are noisy.`, few.slice(0, 8).map((g) => `${nm(g)} (${g.cells})`).join(', '), 'warn');
    const gone = rows.filter((g) => !g.used.length);
    if (gone.length) F(`${plural(gone.length, 'well')} with no usable field; no value reported.`, gone.slice(0, 8).map(nm).join(', '), 'warn');
    if (st.format && live.length >= 60) {
      const { rows: a, cols: b } = st.format, isEdge = (g) => { const p = HCI.layout.wellRC(g.well); return p && (!p[0] || !p[1] || p[0] === a - 1 || p[1] === b - 1); }, e = live.filter(isEdge), i = live.filter((g) => !isEdge(g));
      if (e.length >= 12 && i.length >= 12) { const d = S.median(e.map((g) => g.v.count)) / S.median(i.map((g) => g.v.count)) - 1; if (Math.abs(d) > 0.2) F(`Outer wells have ${f1(100 * Math.abs(d), 0)}% ${d < 0 ? 'fewer' : 'more'} cells than inner wells.`, 'This can be an edge effect, or simply where treatments were placed.', 'warn'); }
    }
    if (primary.startsWith('cc_')) F('Cell-cycle phases are estimated from DNA content alone.', 'S phase overlaps G1 and G2/M without EdU or a similar marker, and G2 cannot be told from mitosis.', 'warn');
    st.summary = { rows, readouts: D, primary, refKind, neg: neg.length, pos: pos.length, hits: hits.map((g) => g.key), fits, pca: pcaOut, findings, feats, cellCycle: cyc && { g1: cyc.g1 }, cols };
    return st.summary;
  }
  const lower = (s) => (/^[A-Z][a-z]/.test(s) && !/^(Hoechst|Draq|Alexa)/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
  const sig = (x) => (!Number.isFinite(x) ? 'n/a' : x === 0 ? '0' : Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : String(+x.toPrecision(3)));

  HCI.agent = { Agent, summarise, parseGoal, pickSample, expandStacks, sig, VERSION, GOALS };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
