/* The agent: observe -> plan -> act -> check -> repair -> conclude. Every decision is logged with its evidence. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const VERSION = '1.0.0';
  const NUC = /hoechst|dapi|draq|nuc|h2b|syto|dna\b|to-?pro|\bpi\b/i;
  const BODY = /cell\s?mask|tubulin|actin|phalloidin|wga|membrane|cytoplasm|cytosol|tracker|concanavalin|cona|\ber\b|calnexin|vimentin|keratin|ck\d|gapdh|celltrace|cfse/i;
  const MITO = /mito|tmrm|tmre|tom(m)?20|hsp60|mitotracker|cox4|atp5|pmpi|dsred2.?mito/i, LYSO = /lyso|lamp[12]|cathepsin|acidic|dq.?red/i;
  const MEMB = /cell\s?brite|\bwga\b|membrane|mem\s?(glow|brite)|cadherin|atp1a1|na.?k.?atpase/i;
  const GRAY = /bright\s?field|^bf$|phase|dpc|\bdic\b|transmitted/i;
  const GOALS = [
    ['traffic', /\badc\b|antibody.?drug|traffick|internali[sz]|endocyto|uptake|recycl|payload|conjugate|t-?dxd|trastuzumab|deruxtecan|surface to|cargo/i, 'Surface to internal trafficking'],
    ['tracking', /\btrack|divid|division|mitos[ei]s|cell fate|live.?cell|\bmovie\b|time.?to.?death|when do they/i, 'Single-cell fate'],
    ['membrane', /membran|cell ?brite|\bwga\b|cell (outline|border|boundar)|contour|closed.?loop|surface/i, 'Membrane signal'],
    ['spots', /foci|focus\b|punct|spots?\b|granul|h2ax|53bp1|rad51|lc3|vesic|speckle|droplet|\bpla\b|lysosom|endosom/i, 'Spots per cell'],
    ['translocation', /transloc|nuclear (import|entry|local|accum)|nf-?.?b|foxo|n\/?c ratio|nuc\w* ?(to|\/) ?cyto/i, 'Nuclear to cytoplasmic ratio'],
    ['cellcycle', /cell.?cycle|\bg1\b|\bg2|s.phase|dna content|\bedu\b|mitotic/i, 'DNA-content cell cycle'],
    ['coloc', /co-?.?locali|overlap|correlat/i, 'Channel colocalization'],
    ['count', /count|how many|cell (number|loss)|(fewer|lose|losing|more) cells|viab|prolif|cytotox|surviv|death|kill|number of/i, 'Cell number'],
    ['intensity', /intens|express|level|marker|bright|positiv|induc|knock|degrad/i, 'Marker intensity'],
    ['organelle', /mitochond|mitophag|fission|fusion|fragment|network|autophag|lysosom|organelle/i, 'Organelle network'],
    ['combination', /synerg|combinat|\bcombo\b|additiv|work(s)? better together|together than/i, 'Drug combination'],
    ['growth', /grow|over time|time.?(course|lapse)|kinetic|doubling/i, 'Growth over time'],
    ['penetration', /penetrat|how deep|depth|core|hypoxi|distance from (the )?surface|gradient|diffus/i, 'Signal by depth'],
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
      const st = (this.state = { version: VERSION, input: { goal: input.goal || '', location: input.location || '' }, plateMap: input.plateMap || {}, concUnit: input.concUnit || '', excluded: Object.assign({}, input.excluded), reviewed: Object.assign({}, input.reviewed), started: new Date().toISOString(), trace: this.trace, planner: this.model ? this.model.name : 'built-in rules' });
      // ---------- OBSERVE
      this.emit('phase', 'survey');
      const L = HCI.layout.parse(input.entries);
      if (!L.planes.length) throw new Error('No TIFF, PNG or JPEG images were found at this location.');
      const meta = input.xml ? HCI.layout.parseHarmonyIndex(input.xml) : { names: {}, pixelSize: null };
      let info = null, first = null; // the first file may be the damaged one
      for (const p of L.planes.slice(0, 40)) { try { info = await this.pool.run({ type: 'inspect', src: p.src }); break; } catch (e) { first = first || `${p.src.path}: ${e.message}`; this.check(); } }
      if (!info) throw new Error(`None of the first ${Math.min(40, L.planes.length)} images could be read. ${first}`);
      this.check();
      const ex = expandStacks(L.planes, info);
      let planes = ex.planes;
      if (!input.zStep && !meta.zStep && !info.zStep && info.zPos !== null && info.zPos !== undefined) { // MetaXpress stores the stage height in each file
        const f0 = L.planes[0], nx = L.planes.find((p) => p.well === f0.well && p.field === f0.field && p.t === f0.t && p.channel === f0.channel && p.plate === f0.plate && p.z === f0.z + 1); if (nx) { const i2 = await this.pool.run({ type: 'inspect', src: nx.src }).catch(() => ({})); if (i2.zPos !== null) info.zStep = Math.abs(i2.zPos - info.zPos) || null; }
      }
      const names = Object.assign({}, meta.names, input.channelNames || {});
      let fields = HCI.layout.group(planes);
      const channels = [...new Set(planes.map((p) => p.channel))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      const full = fields.filter((f) => channels.every((c) => f.channels[c]));
      const partial = fields.length - full.length;
      if (!full.length) throw new Error('No field has all channels (' + channels.join(', ') + '). The file names may mix several datasets.');
      fields = full;
      // Browsers list files in no particular order. Every field must hold its channels in the same order, or columns would be mixed up between wells.
      for (const f of fields) f.channels = Object.fromEntries(channels.map((c) => [c, f.channels[c]]));
      const wells = [...new Set(fields.map((f) => f.well))], plates = [...new Set(fields.map((f) => f.plate))], times = [...new Set(fields.map((f) => f.t))].sort((a, b) => a - b);
      const zN = Math.max(...fields.slice(0, 50).map((f) => f.channels[channels[0]].length));
      const label = (c) => names[c] || c;
      st.optics = meta.optics || { waves: {} };
      Object.assign(st, { instrument: L.instrument, rule: L.rule, channels, names, label, fields, wells, plates, times, pixelSize: input.pixelSize || meta.pixelSize || info.pixelSize || null, zStep: input.zStep || meta.zStep || info.zStep || null, zN, timeUnit: L.timeUnit || '', format: HCI.layout.plateFormat(wells), info });
      this.log('survey', `Found ${plural(planes.length, 'image plane')}: ${plural(plates.length, 'plate')}, ${plural(wells.length, 'well')}, ${plural(fields.length, 'field')}, ${plural(channels.length, 'channel')}${zN > 1 ? ', ' + zN + ' z planes' : ''}${times.length > 1 ? ', ' + times.length + ' time points' : ''}.`,
        `Naming: ${L.instrument}. Images are ${info.width} x ${info.height}, ${info.bits}-bit.${ex.note ? ' ' + ex.note + '.' : ''}`);
      if (L.unmatched.length) this.log('survey', `${plural(L.unmatched.length, 'image')} did not match the naming pattern and will be left out.`, L.unmatched.slice(0, 3).join(', '), 'warn');
      if (partial) this.log('survey', `${plural(partial, 'field')} missing at least one channel; left out.`, null, 'warn');
      if (info.bits === 8) this.log('survey', 'These are 8-bit images. Counts and shapes are fine; intensity comparisons have limited range.', null, 'warn');
      const deep = /spheroid|organoid|\b3d\b|tumou?roid/i.test(st.input.goal) || parseGoal(st.input.goal).some((g) => g.id === 'penetration'), force = input.depth || 'auto';
      const use3d = input.recipe ? input.recipe.mode === '3d' : zN >= 5 && force !== '2d' && (force === '3d' || deep);
      if (force === '3d' && zN < 5) this.log('survey', `3D analysis needs at least 5 z planes; this dataset has ${zN}. Analysing in 2D.`, null, 'warn');
      if (zN > 1 && use3d) this.log('survey', `Analysing in true 3D: ${zN} planes${st.zStep ? ', ' + sig(st.zStep) + ' µm apart' : ''}.`, st.zStep ? `z step ${input.zStep ? 'as you entered' : 'read from the files'}; pixel size ${st.pixelSize ? sig(st.pixelSize) + ' µm' : 'not found'}.` : null);
      else if (zN > 1) this.log('survey', `Z planes are combined by maximum projection.`, 'Objects stacked above one another cannot be told apart in a projection.' + (zN >= 5 ? ' For true 3D, mention spheroids, organoids or depth in your question, or choose 3D in settings.' : ''), 'warn');

      const sampleN = Math.min(fields.length, input.sampleSize || 6);
      this.emit('phase', 'look');
      // A damaged file must not stop the plate: note the field and look at another instead.
      const spare = pickSample(fields, Math.min(fields.length, sampleN * 4), st.plateMap), order = pickSample(fields, sampleN, st.plateMap), sample = [], seen = []; st.unreadable = {};
      for (const f of spare) if (!order.includes(f)) order.push(f);
      while (seen.length < sampleN && order.length) {
        const batch = order.splice(0, sampleN - seen.length), got = await Promise.all(batch.map((f) => this.pool.run({ type: 'describe', field: f }).catch((e) => ({ failed: e.message })))); this.check();
        got.forEach((r, i) => { if (r.failed) st.unreadable[batch[i].key] = r.failed; else { seen.push(r); sample.push(batch[i]); } });
      }
      if (!seen.length) throw new Error(`None of the ${Object.keys(st.unreadable).length} fields tried could be read. First problem: ${Object.values(st.unreadable)[0]}`);
      st.sample = sample.map((f) => f.key);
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
      } else if (use3d) R = await this.plan3d(goals, sample, input);
      else if (this.isBrightfield(goals)) R = this.planBF(goals, input);
      else R = await this.plan(goals, sample, input);
      this.pool.limit = R.deconv ? 2 : R.mode === '3d' ? 3 : 0; // deconvolution holds whole stacks in memory
      this.check();
      st.recipe = R;
      if (R.deconv && !HCI.deconv.uses(R).length) this.log('plan', 'Deconvolution changes the picture here, not the numbers.', 'Only organelle networks are measured on the sharpened image by default. You can also turn it on for spots and vesicles, though tests found no gain there.', 'warn');
      this.emit('plan', R); // show a sample field first, so there is something to approve
      if (this.approve) { const ok = await this.approve(R); if (ok === false) this.stop(); this.check(); }

      // ---------- ACT
      this.emit('phase', 'measure');
      let done = 0;
      st.results = new Map();
      const fails = [], t0 = Date.now();
      await Promise.all(fields.map(async (f) => {
        if (this.stopped) return;
        if (st.unreadable[f.key]) { fails.push([f.key, st.unreadable[f.key]]); this.emit('progress', { done: ++done, total: fields.length, field: f, ms: Date.now() - t0 }); return; }
        try {
          const r = await this.pool.run({ type: 'field', field: f, recipe: R }, () => this.stopped);
          if (r) st.results.set(f.key, r);
        } catch (e) { fails.push([f.key, e.message]); }
        this.emit('progress', { done: ++done, total: fields.length, field: f, ms: Date.now() - t0 });
      }));
      this.check();
      if (!st.results.size) throw new Error('Every field failed. First error: ' + (fails[0] || ['', 'unknown'])[1]);
      const nCells = [...st.results.values()].reduce((s, r) => s + r.n, 0);
      this.log('measure', `Measured ${plural(nCells, R.mode === '3d' ? 'spheroid' : R.mode === 'bf' ? 'organoid outline' : R.object === 'spheroid' ? 'object' : 'cell')} in ${plural(st.results.size, 'field')}.`, `${[...st.results.values()][0].cols.length} features each, ${f1((Date.now() - t0) / 1000)} s.`);
      if (fails.length) { for (const [k, m] of fails) st.unreadable[k] = m; this.log('measure', `${plural(fails.length, 'field')} could not be read and ${fails.length > 1 ? 'are' : 'is'} left out of every result.`, fails.slice(0, 4).map(([k, m]) => `${k.split('|')[1]}, field ${k.split('|')[2]}: ${m}`).join('\n') + (fails.length > 4 ? `\n...and ${fails.length - 4} more` : ''), 'warn'); }
      st.failed = fails;
      if (R.mode === 'bf' && times.length > 1) this.track();
      if (R.mode !== '3d' && R.mode !== 'bf' && times.length > 1 && R.analyses.includes('tracking')) this.followCells();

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

    isBrightfield(goals) {
      const st = this.state, g = st.channels.filter((c) => st.channelStats[c].gray), fl = st.channels.filter((c) => !st.channelStats[c].gray);
      return g.length > 0 && (!fl.length || /bright\s?field|label.?free|phase|organoid|transmitted|colon(y|ies)/i.test(st.input.goal));
    }
    /** Learn the lamp pattern from nuclei across many fields; use it only when two halves of the plate agree. */
    async evenLight(R, input) {
      const st = this.state, use = st.channels.filter((c) => !st.channelStats[c].gray), fields = st.fields;
      if (input.even === false || R.object === 'spheroid' || fields.length < 12) return;
      const pick = pickSample(fields.filter((f) => !st.unreadable[f.key]), Math.min(60, fields.length)), T = (await Promise.all(pick.map((f) => this.pool.run({ type: 'lamp', field: f, only: use, recipe: R }).catch((e) => { st.unreadable[f.key] = e.message; return null; })))).filter(Boolean); this.check();
      const flat = {}, say = []; let few = false;
      for (const c of use) { const r = HCI.illum.fit(T.map((t) => t[c])); if (/needs/.test(r.reason) && !r.coef) few = true; if (r.ok) flat[c] = { coef: r.coef, off: R.offsets[c], range: r.range }; say.push(`${st.label(c)}: ${r.ok ? `varies ${f1(100 * r.range, 0)}% across the image, corrected` : r.reason + ', left as is'}`); }
      if (Object.keys(flat).length) R.flat = flat;
      this.log('plan', R.flat ? 'Uneven illumination found and corrected.' : few ? 'Too few cells to check for uneven illumination.' : 'Illumination needs no correction.', `Judged from the brightness of nuclei against their position in ${pick.length} fields, and applied only where two halves of the plate agree.\n` + say.join('\n'));
    }
    async plan3d(goals, sample, input) {
      const st = this.state, ch = st.channelStats, label = st.label, S = HCI.stats, use = st.channels.filter((c) => !ch[c].gray);
      const miss = [!st.zStep && 'z step', !st.pixelSize && 'pixel size'].filter(Boolean);
      if (miss.length) throw new Error(`These files do not say the ${miss.join(' or the ')}. Enter ${miss.length > 1 ? 'them' : 'it'} in micrometres under settings, or choose "Flatten to 2D". Depth cannot be measured without it.`);
      if (!use.length) throw new Error('3D analysis needs a fluorescence channel, ideally a nuclear stain.');
      const seg = use.find((c) => NUC.test(label(c))) || use.slice().sort((a, b) => ch[b].nucLike - ch[a].nucLike)[0], rest = use.filter((c) => c !== seg);
      const d = input.diameter ? input.diameter * st.pixelSize : S.median((await Promise.all(sample.slice(0, 3).map((f) => this.pool.run({ type: 'planeDiam', field: f, channel: seg, px: st.pixelSize })))).filter(Number.isFinite)); this.check();
      const nuc = Math.max(6, Math.min(18, d || 10)), norm = (s) => s.toLowerCase().replace(/γ/g, 'g').replace(/[^a-z0-9]/g, ''), named = rest.find((c) => norm(label(c)).length > 1 && norm(st.input.goal).includes(norm(label(c)))), target = named || rest.slice().sort((a, b) => ch[b].snr - ch[a].snr)[0] || null;
      this.log('plan', `${label(seg)} gives the solid outline and the nuclei${NUC.test(label(seg)) ? '' : ' (chosen because it looks most like nuclei; name your channels to change this)'}.`, `Nuclei are about ${f1(nuc)} µm across. Outlines adapt plane by plane, because deep planes are dimmer.`);
      if (target) this.log('plan', `Depth profile: ${label(target)} by distance from the surface.`, `${named ? 'Named in your question.' : 'Your question named no channel, so I took the strongest.'} Light lost on the way through tissue is estimated from ${label(seg)} and corrected. This assumes ${label(seg)} itself stains evenly; if the stain does not reach the core, core signal will be overestimated.`, named ? 'info' : 'warn');
      if (st.zStep > 0.5 * nuc) this.log('plan', `The z step (${sig(st.zStep)} µm) is coarse for nuclei of ${f1(nuc)} µm, so nuclei will be undercounted.`, 'Volume and depth profiles are much less affected. A step of half a nucleus or less is better for counting.', 'warn');
      const an = goals.map((g) => g.id).filter((g) => ['penetration', 'size', 'count', 'intensity', 'phenotype'].includes(g));
      const R = { version: VERSION, mode: '3d', object: 'spheroid', segChannel: seg, channels: use, target, diam: nuc / st.pixelSize, seg: { method: 'otsu', smooth: 1, split: 1, sens: 1 }, score: 1, repairBelow: 0, body: { channel: null }, membrane: null, spots: [], offsets: {}, noise: {}, gray: {}, names: st.names, analyses: an.length ? an : ['size'], vol: { px: st.pixelSize, dz: st.zStep, nuc, minUm: Math.max(30, 3 * nuc) } };
      if (input.deconv) this.log('plan', 'Deconvolution is not used in true 3D.', 'In tests on simulated spheroids it found no more nuclei than the original stack, and sometimes fewer. Volume and depth profiles need original brightness.', 'warn');
      return R;
    }
    /**
     * Deconvolution, only when asked for. It needs the real optics, so it stops and asks rather than guess the ones that matter.
     * The sharpened image traces networks; brightness, nuclear outlines and membrane tracing stay on the original.
     */
    sharpen(R, input) {
      const o = input.deconv, st = this.state, X = HCI.deconv; if (!o) return;
      const label = st.label, na = o.na || st.optics.na, confocal = o.confocal !== undefined && o.confocal !== null ? o.confocal : st.optics.confocal, threeD = st.zN >= 3;
      const miss = [!st.pixelSize && 'pixel size', !na && 'objective NA', confocal === null || confocal === undefined ? 'microscope type (confocal or widefield)' : null, threeD && !st.zStep && 'z step'].filter(Boolean);
      if (miss.length) throw new Error(`Deconvolution needs the ${miss.join(', the ')}, and these files do not say. Enter ${miss.length > 1 ? 'them' : 'it'} in settings, or turn deconvolution off.`);
      const medium = o.medium && X.INDEX[o.medium] ? o.medium : na >= 1 ? 'water' : 'air', ni = X.INDEX[medium];
      if (na >= ni) throw new Error(`An NA of ${na} is not possible with ${medium} immersion. Check the objective in settings.`);
      const waves = {}, guess = []; for (const c of st.channels) { if (R.gray && R.gray[c]) continue; const w = st.optics.waves[c] || X.dye(label(c)); waves[c] = w || { ex: 500, em: 530 }; if (!st.optics.waves[c]) guess.push(`${label(c)} ${waves[c].em} nm${w ? '' : ' (unknown dye, middle of the range)'}`); }
      const strength = X.STRENGTH[o.strength] ? o.strength : confocal ? 'light' : 'standard', base = Object.fromEntries(st.channels.map((c) => [c, st.channelStats[c].offset]));
      const D = { na, ni, medium, confocal, strength, iters: X.STRENGTH[strength], px: st.pixelSize, dz: st.zStep || null, waves, base, spots: !!o.spots };
      const c0 = R.segChannel, px = st.pixelSize, b = X.blur({ na, ni, em: waves[c0].em / 1000, ex: waves[c0].ex / 1000, px, dz: D.dz, confocal, planes: threeD ? st.zN : 1 }), g = X.worth(b);
      const facts = `Blur from this objective: ${b.fwhm.toFixed(2)} µm across${threeD ? `, ${b.fwhmZ.toFixed(1)} µm in depth` : ''}. Pixels ${sig(px)} µm${threeD ? `, planes ${sig(D.dz)} µm apart` : ''}.`;
      if (!g.across && !g.depth) { this.log('plan', 'Deconvolution skipped: the pixels are too coarse for it to add anything.', `${facts} Detail finer than a pixel was never recorded, so there is nothing to put back. Acquire without binning, or with closer planes.`, 'warn'); return; }
      R.deconv = D; this.pool.limit = 2;
      this.log('plan', `Deconvolution on: ${confocal ? 'confocal' : 'widefield'}, NA ${na}, ${medium}, ${D.iters} rounds (${strength}).`, `${facts} ${o.spots ? 'Used to trace organelle networks and, because you asked, to find spots and vesicles.' : 'Used to trace organelle networks. Spots are still counted on the original, where tests found them at least as well.'} Brightness, outlines and membrane tracing stay on the original image, because deconvolution moves light around.${guess.length ? `\nWavelengths taken from channel names: ${guess.join(', ')}.` : ''}${o.medium ? '' : `\nImmersion assumed from the NA: ${medium}.`}`);
      const dim = st.channels.filter((c) => waves[c] && st.channelStats[c].snr < 5); if (confocal && dim.length) this.log('plan', `${dim.map(label).join(' and ')} may be too dim for deconvolution.`, 'In tests on very dim confocal images it made spot finding worse, because noise is sharpened too. Compare with it off before relying on it.', 'warn');
      if (!confocal && !threeD) this.log('plan', 'A single widefield plane can be sharpened a little, but its haze cannot be removed.', 'That needs a z stack: the information about which light came from other depths is not in one plane.', 'warn');
    }
    planBF(goals, input) {
      const st = this.state, ch = st.channelStats, label = st.label, seg = st.channels.find((c) => ch[c].gray), gray = Object.fromEntries(st.channels.map((c) => [c, ch[c].gray])), px = st.pixelSize, typ = input.diameter, minD = typ ? typ * 0.4 : px ? 30 / px : st.info.width / 48;
      const an = goals.map((g) => g.id).filter((g) => ['growth', 'count', 'size', 'intensity', 'phenotype'].includes(g)); if (!an.length || (an[0] === 'phenotype' && st.times.length > 1)) an.unshift(st.times.length > 1 ? 'growth' : 'size');
      this.log('plan', `Finding organoids or colonies in ${label(seg)} by their dark rim, without staining.`, `Each is traced as its own closed outline, so overlapping ones stay separate. Anything out of focus, or without a crisp rim for three quarters of the way round, is ignored. Smallest counted: ${f1(minD, 0)} px${px ? ` (${f1(minD * px, 0)} µm)` : ''}. Enter a typical diameter in settings to change this.`);
      const fl = st.channels.filter((c) => !gray[c]); if (fl.length) this.log('plan', `Fluorescence (${fl.map(label).join(', ')}) will be measured inside each outline.`);
      return { version: VERSION, mode: 'bf', object: 'organoid', segChannel: seg, target: fl[0] || null, diam: minD, bf: { minD, sens: 1 }, seg: { method: 'otsu', smooth: 1, split: 1, sens: 1 }, score: 1, repairBelow: 0, body: { channel: null }, membrane: null, spots: [], offsets: Object.fromEntries(st.channels.map((c) => [c, ch[c].offset])), noise: {}, gray, names: st.names, analyses: an };
    }
    /** Follow single cells from frame to frame, and note who divided and who died. */
    followCells() {
      const st = this.state, R = st.recipe, by = new Map(), byWell = new Map(); let start = 0, div = 0, dead = 0, lost = 0, kept = 0;
      const seg = R.segChannel + '|nuc_mean';
      for (const f of st.fields) { const k = [f.plate, f.well, f.field].join('|'); if (!by.has(k)) by.set(k, []); by.get(k).push(f); }
      for (const fs of by.values()) {
        const rs = fs.sort((a, b) => a.t - b.t).map((f) => st.results.get(f.key));
        if (!rs.every(Boolean) || rs.length < 2) continue;
        const has = rs[0].cols.includes(seg), at = (r, c) => { const j = r.cols.indexOf(c); return j < 0 ? null : r.data[j]; };
        const T = HCI.track.follow(rs, { reach: 1.6, segCol: has ? seg : '', edge: (r, i) => { const e = at(r, 'edge'); return e ? e[i] > 0.15 : false; } });
        rs.forEach((fr, i) => { const r = rs[i]; r.cols.push('track', 'lineage'); r.data.push(Float32Array.from(T.frames[i].id, (v) => v + 1), Float32Array.from(T.frames[i].root, (v) => v + 1)); });
        const w = fs[0].well, acc = byWell.get(w) || { start: 0, div: 0, dead: 0 };
        acc.start += T.start; acc.div += T.events.divisions.length; acc.dead += T.events.deaths.length; byWell.set(w, acc);
        start += T.start; div += T.events.divisions.length; dead += T.events.deaths.length; lost += T.events.lost.length; kept += T.kept;
      }
      const span = Math.max(...st.times) - Math.min(...st.times);
      st.fate = { start, div, dead, span, byWell };
      this.log('check', `Followed ${plural(start, 'cell')} through ${plural(st.times.length, 'frame')}: ${plural(div, 'division')} and ${plural(dead, 'likely death')}.`, `A division is one nucleus becoming two of about half the size beside it; a death is a track that ends after its nucleus has shrunk or condensed. ${plural(lost, 'track')} ended with neither sign, most often a cell that left the field${lost > div + dead ? ', so these rates are a floor rather than a count' : ''}. ${f1(100 * (start ? kept / start : 0), 0)}% of the starting cells, or their daughters, were still followed at the last frame. Frames are ${f1(span / Math.max(1, st.times.length - 1))} ${st.timeUnit || 'frame'} apart; closer frames track better.`, lost > div + dead ? 'warn' : 'info');
    }
    track() {
      const st = this.state, by = new Map(); let start = 0, kept = 0;
      for (const f of st.fields) { const k = [f.plate, f.well, f.field].join('|'); if (!by.has(k)) by.set(k, []); by.get(k).push(f); }
      for (const fs of by.values()) { const rs = fs.sort((a, b) => a.t - b.t).map((f) => st.results.get(f.key)), whole = rs.every(Boolean) && fs.length === st.times.length, T = whole ? HCI.brightfield.track(rs) : null; rs.forEach((r, i) => { if (r) { r.cols.push('growth', 'track'); r.data.push(T ? T[i].growth : new Float32Array(r.n).fill(NaN), T ? Float32Array.from(T[i].id, (v) => v + 1) : new Float32Array(r.n)); } }); if (T) { start += rs[0].n; kept += T[T.length - 1].id.filter((v) => v >= 0).length; } }
      st.trackRate = start ? kept / start : 0;
      this.log('check', `Followed ${f1(100 * st.trackRate, 0)}% of organoids from the first to the last time point.`, `${kept} of ${start}. Growth is measured only on these, each against its own starting size, so newly focused or merged organoids do not distort it.`, st.trackRate < 0.4 ? 'warn' : 'info');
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
      if (best.score < 0.35 && ch[seg].snr < 4) throw new Error(`No nuclei or cells found. ${label(seg)} looks like camera noise in all ${sample.length} fields I sampled. Check that these are the right images and the nuclear channel is included.`);
      if (best.score < 0.55) this.log('plan', 'I am not confident in this segmentation. Check the outlines before using the numbers.', 'Self-score is below 55. Setting the object diameter by hand often fixes this.', 'warn');

      const R = { version: VERSION, object, segChannel: seg, diam: best.diam, seg: { method: best.method, smooth: best.smooth, split: best.split, sens: best.sens }, score: best.score, repairBelow: Math.max(0.3, best.score - 0.2),
        offsets: Object.fromEntries(C.map((c) => [c, ch[c].offset])), noise: Object.fromEntries(C.map((c) => [c, ch[c].noise])), flat: null, body: { channel: null, threshold: 0, reach: object === 'spheroid' ? 0.15 : 0.6 }, spots: [], coloc: false, analyses: goals.map((g) => g.id), names: st.names, tried: table.map((r) => ({ diam: r.diam, method: r.method, smooth: r.smooth, split: r.split, sens: r.sens, score: r.score })) };

      await this.evenLight(R, input);
      this.sharpen(R, input);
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
        const byName = con.find((x) => BODY.test(label(x.c)) && x.v > 1), notNuc = con.filter((x) => ch[x.c].nucLike < 0.6), pick = byName || (notNuc.length && notNuc[0].v > 3 ? notNuc[0] : null);
        if (pick && !R.membrane && object !== 'spheroid') { R.body.channel = pick.c; R.body.threshold = pick.t; R.body.reach = 1.2; }
        if (!R.membrane) this.log('plan', R.body.channel ? `Cell outlines come from ${label(R.body.channel)}, spreading out from each nucleus.` : 'No clear cell-body stain, so cytoplasm is a ring around each nucleus.', con.map((x) => `${label(x.c)}: signal around nuclei ${f1(x.v)}`).join('\n') + (R.body.channel ? '' : '\nCell area is not meaningful with a ring.'));
        const free = others.filter((c) => c !== R.body.channel), best1 = named[0] || (free.length ? free.sort((a, b) => ch[b].snr - ch[a].snr)[0] : others[0]); let target = best1;
        if (R.analyses.includes('spots')) {
          const usual = Math.max(0.8, Math.min(2.2, R.diam / 28)), sizes = usual > 1.15 ? [0.8, 1.1, 1.5, 2.1].filter((x) => x < usual * 0.95).concat(usual) : [usual];
          const levels = (cal, c) => sizes.map((_, i) => Math.max(5 * S.quantile(cal.map((x) => x[i].mad), 0.25), 3 * ch[c].noise * 0.35)), counts = (cal, thrs) => sizes.map((_, i) => cal.reduce((n, x) => n + x[i].tops.filter((v) => v > thrs[i]).length, 0));
          const tryOn = async (c) => (await Promise.all(sample.map((f) => this.pool.run({ type: 'spotNoise', field: f, recipe: R, channel: c, sigmas: sizes })))).filter((x) => x.every(Boolean));
          let cal = await tryOn(target);
          if (!named.length && free.length > 1) { // no channel named: take the one that actually has spots, not the brightest
            let most = cal.length ? Math.max(...counts(cal, levels(cal, target))) : 0;
            for (const c of free.slice(0, 5)) { if (c === target) continue; const k = await tryOn(c), n = k.length ? Math.max(...counts(k, levels(k, c))) : 0; if (n > most) { most = n; target = c; cal = k; } }
          }
          if (cal.length) {
            // Large nuclei say nothing about spot size, so try several: each is held to 5x its own background, and the largest that still finds nearly all of them wins.
            const thrs = levels(cal, target), found = counts(cal, thrs), most = Math.max(...found);
            let pick = sizes.length - 1; while (pick > 0 && found[pick] < 0.95 * most) pick--;
            const sigma = sizes[pick], thr = thrs[pick], where = /cytoplas|lc3|vesic|granul|lysos|endos|droplet|cell/i.test(st.input.goal) && !/h2ax|53bp1|rad51|nuclear/i.test(st.input.goal) ? 'cell' : 'nucleus';
            R.spots.push({ channel: target, sigma, threshold: thr, where });
            this.log('plan', `Counting spots in ${label(target)} inside each ${where}, with one threshold for the whole plate.`, `Threshold ${f1(thr)} grey levels = 5x the quietest sample fields' background variation. A fixed threshold keeps wells comparable.${sizes.length > 1 ? ` Spot width ${f1(2.355 * sigma)} px, chosen from ${sizes.length} sizes tried on the sample fields.` : ''}` +(named.length ? '' : ' Your question did not name a channel, so I took the one with the most spots. Name it to change this.'), named.length || free.length < 2 ? 'info' : 'warn');
          }
        } else if (['intensity', 'translocation'].some((g) => R.analyses.includes(g))) this.log('plan', `The marker of interest is taken to be ${label(target)}.`, named.length ? 'Named in your question.' : 'Your question did not name a channel, so I chose the strongest free one. Name it to change this.', named.length ? 'info' : 'warn');
        R.target = target;
        R.organelle = null;
      const mitoC = others.find((c) => MITO.test(label(c))), lysoC = others.find((c) => LYSO.test(label(c)) && c !== mitoC);
      if (mitoC && (R.analyses.includes('organelle') || lysoC)) {
        R.organelle = { channel: mitoC, partner: lysoC || null, scale: st.pixelSize ? Math.max(0.9, 0.7 / st.pixelSize) : 1.2, k: 3 };
        if (R.organelle.partner) R.analyses = R.analyses.filter((g) => g !== 'spots');
        if (!R.membrane && !R.body.channel) { // the default thin ring would miss everything beyond the first few micrometres
          R.body.reach = 1.5;
          this.log('plan', 'Each cell is taken as the area nearest its nucleus, out to 1.5 nuclear diameters.', 'There is no cell-body or membrane stain, and organelles reach well beyond the usual thin ring. Where cells touch, some of a neighbour\'s organelles can be counted; a cell-body stain removes that doubt.', 'warn');
        }
        this.log('plan', `Tracing the ${label(mitoC)} network inside each cell: how much, how many pieces, and how branched.`, `Thin structures are found against their own surroundings and thinned to a skeleton, so branch points and branch length can be counted. ${lysoC ? `Overlap with ${label(lysoC)} is reported as well, which is the mitophagy readout.` : 'No lysosome channel, so engulfment is not measured.'} ${st.pixelSize ? `Structures about ${f1(0.8)} µm wide.` : 'Pixel size unknown, so the width is a guess; enter it in settings.'}`);
      }
      R.traffic = null;
      if (R.analyses.includes('traffic') && target) {
        const lyso2 = others.find((c) => LYSO.test(label(c)) && c !== target);
        R.traffic = { channel: target, partner: lyso2 || null, scale: st.pixelSize ? Math.max(0.9, 0.5 / st.pixelSize) : 1.1, k: 3 };
        R.analyses = R.analyses.filter((g) => g !== 'spots');
        this.log('plan', `Splitting ${label(target)} into signal at the cell surface and signal inside the cell, and counting the vesicles inside.`, `Surface is a band at the traced cell edge; internal is everything else outside the nucleus. ${lyso2 ? `Vesicles that sit on ${label(lyso2)} are counted separately, which is the delivery readout.` : 'No lysosome channel, so delivery to the lysosome is not measured.'}${R.membrane ? '' : ' No membrane stain, so the surface band is taken from the cell boundary itself and will be less exact.'}`, R.membrane ? 'info' : 'warn');
      }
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
      this.review();
      if (!blur.length && !empty.length && !weak.length) this.log('check', st.recipe.mode ? 'Every field contained at least one object.' : 'All fields passed focus and segmentation checks.', st.recipe.mode ? 'There is no automatic focus check in this mode, so look at the outlines.' : null, st.recipe.mode ? 'info' : 'good');
    }

    /**
     * Rank the fields worth a human eye, worst first. Nothing here is a verdict: it is where the
     * measurement is least certain, so a few minutes of looking buys the most.
     */
    review() {
      const st = this.state, S = HCI.stats, res = [...st.results.entries()];
      const num = (k) => { const v = res.map(([, r]) => r[k]).filter((x) => Number.isFinite(x)); return { m: S.median(v), s: S.mad(v) || 0 }; };
      const sc = num('n'), sh = res.map(([, r]) => r.sharp).filter(Number.isFinite), shM = S.median(sh), shS = S.mad(sh) || 0;
      const qs = res.map(([, r]) => r.q && r.q.total).filter(Number.isFinite), qM = S.median(qs), qS = S.mad(qs) || 0;
      const memShare = (r) => { const j = r.cols.indexOf('mem_ok'); if (j < 0) return null; let k = 0; for (let i = 0; i < r.n; i++) if (r.data[j][i]) k++; return r.n ? k / r.n : 0; };
      const out = [];
      for (const [key, r] of res) {
        const why = []; let doubt = 0;
        const q = (st.qc[key] || {}).flags || [];
        if (q.includes('out of focus')) { doubt += 3; why.push('out of focus, already excluded'); }
        else if (Number.isFinite(r.sharp) && shS > 0 && r.sharp < shM - 2.5 * shS) { doubt += 1.6; why.push('softer edges than the rest of the plate'); }
        if (r.q && Number.isFinite(r.q.total) && qS > 0 && r.q.total < qM - 3 * qS) { doubt += 2; why.push(`segmentation scored ${Math.round(100 * r.q.total)} against ${Math.round(100 * qM)} typical`); }
        if (r.repaired) { doubt += 1.2; why.push('needed a second segmentation pass'); }
        if (!r.n) { doubt += 2.5; why.push('no cells found'); }
        else if (sc.s > 0 && Math.abs(r.n - sc.m) > 3 * sc.s) { doubt += 1.2; why.push(`${r.n} cells against ${Math.round(sc.m)} typical`); }
        const sat = r.sat ? Math.max(...Object.values(r.sat)) : 0;
        if (sat > 0.01) { doubt += 1.4; why.push(`${f1(100 * sat)}% of pixels at the top of the camera range`); }
        const ms = memShare(r);
        if (ms !== null && ms < 0.6) { doubt += 1.5; why.push(`only ${Math.round(100 * ms)}% of cells have a supported membrane outline`); }
        if (why.length) out.push({ key, doubt, why, excluded: !!(st.excluded[key] || (st.qc[key] || {}).fail) });
      }
      out.sort((a, b) => b.doubt - a.doubt);
      // Always leave a few to look at, even on a plate where nothing tripped a threshold: the lowest-scoring
      // fields are the best spot-check there is.
      if (out.length < 5) {
        const have = new Set(out.map((x) => x.key));
        for (const [key, r] of res.filter(([k]) => !have.has(k)).sort((a, b) => (a[1].q ? a[1].q.total : 1) - (b[1].q ? b[1].q.total : 1)).slice(0, 5 - out.length))
          out.push({ key, doubt: 0, why: [`nothing wrong found; this is the weakest segmentation on the plate (${Math.round(100 * ((r.q || {}).total || 0))} of 100)`], excluded: false });
      }
      st.review = out.slice(0, 20);
      st.reviewed = st.reviewed || {};
      if (st.review.length) this.log('check', `${plural(st.review.length, 'field')} worth your eye before you trust this.`, 'Ranked by how uncertain the measurement is, worst first, in the review list under the image. Marking them keeps a record in the run file; it does not change any number unless you exclude one.', 'warn');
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
    const tot = (g, n) => { const j = ix(n); if (j < 0) return NaN; let q = 0; for (const r of g.used) for (let i = 0; i < r.n; i++) if (!r.data[iEdge][i]) q += r.data[j][i] || 0; return q; };
    const iOk = ix('mem_ok'), needsLoop = (n) => iOk >= 0 && /cell_area|cell_mean|cyto_mean|nc_ratio|mem_mean|mem_excess|mem_ratio|texture|pearson/.test(n); // unsupported outlines never reach the averages
    const pull = (g, name) => { const j = ix(name), out = []; if (j < 0) return out; const lp = needsLoop(name); for (const r of g.used) for (let i = 0; i < r.n; i++) if (!r.data[iEdge][i] && (!lp || r.data[iOk][i])) out.push(r.data[j][i]); return out; };
    const neg = rows.filter((r) => r.info.role === 'neg' && r.used.length && r.t === st.times[st.times.length - 1]), pos = rows.filter((r) => r.info.role === 'pos' && r.used.length && r.t === st.times[st.times.length - 1]);
    const tLast = st.times[st.times.length - 1], D = [];
    // ---- single cells: gate against the pooled control cells, then ask who moved
    const SG = HCI.single, pool = {}, gates = {}, gateFor = (id) => {
      if (id in gates) return gates[id];
      if (neg.length < 3 || !cols.includes(id)) return (gates[id] = null);
      pool[id] = neg.flatMap((g) => pull(g, id));
      return (gates[id] = SG.gate(pool[id], rows.filter((g) => g.info.role === 'sample' && g.t === tLast).flatMap((g) => pull(g, id))));
    };

    const def = (id, lab, unit, fn, big) => D.push({ id, label: lab, unit, fn, higher: big });
    const obj = R.object === 'spheroid' ? 'Spheroids' : 'Cells';
    const M3 = R.mode === '3d', BF = R.mode === 'bf';
    if (M3) {
      const p = (n) => (g) => S.median(pull(g, n)), whole = (n) => (g) => { const v = pull(g, n), c = pull(g, 'cut'); return S.median(v.filter((_, i) => !c[i])); };
      def('count', 'Spheroids per field', '', (g) => (g.used.length ? S.mean(g.used.map((r) => r.n)) : NaN)); def('volume', 'Volume', '1000 µm³', (g) => whole('volume')(g) / 1000); def('diam_um', 'Diameter', 'µm', whole('diam_um')); def('nuclei', 'Nuclei detected per spheroid', '', whole('nuclei')); def('density', 'Nuclei per million µm³', '', p('density'));
      for (const c of R.channels) { if (c !== seg) { def(c + '|core_rim', label(c) + ' core/rim', '', p(c + '|core_rim')); def(c + '|half_depth', label(c) + ' depth where signal halves', 'µm', p(c + '|half_depth')); } def(c + '|cell_mean', label(c) + ' mean', '', p(c + '|cell_mean')); }
    } else if (BF) {
      const k = st.pixelSize || 1, u = st.pixelSize ? 'µm' : 'px', p = (n) => (g) => S.median(pull(g, n)), all = (g, n) => g.used.flatMap((r) => Array.from(r.data[r.cols.indexOf(n)]));
      def('count', 'Organoids per field', '', (g) => (g.used.length ? S.mean(g.used.map((r) => r.n)) : NaN)); def('nuc_area', 'Organoid area', u + '²', (g) => S.median(pull(g, 'nuc_area')) * k * k); def('diam', 'Organoid diameter', u, (g) => 2 * Math.sqrt(S.median(pull(g, 'nuc_area')) / Math.PI) * k);
      if (st.times.length > 1) def('growth', 'Growth since start', 'fold', p('growth'));
      def('covered', 'Total organoid area per field', u + '²', (g) => (g.used.length ? (all(g, 'nuc_area').reduce((a, b) => a + b, 0) * k * k) / g.used.length : NaN)); def('nuc_form', 'Roundness', '', p('nuc_form')); def('dark', 'Darkness', '%', p('dark')); def('bf_texture', 'Texture', '', p('bf_texture'));
      for (const c of st.channels) if (!R.gray[c]) { def(c + '|cell_mean', label(c) + ' per organoid', '', p(c + '|cell_mean')); }
    } else {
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
      def(c + '|radial', label(c) + ' pushed to the cell edge', '', (g) => S.median(pull(g, c + '|radial')));
      def(c + '|granular_fine', label(c) + ' fine granularity', '', (g) => S.median(pull(g, c + '|granular_fine')));
      if (neg.length >= 3) { const t = S.quantile(neg.flatMap((g) => pull(g, c + '|cell_mean')), 0.95); def(c + '|positive', label(c) + ' positive cells', '%', (g) => { const v = pull(g, c + '|cell_mean').filter(Number.isFinite); return v.length ? (100 * v.filter((x) => x > t).length) / v.length : NaN; }); }
      if (ix(c + '|spots') >= 0) {
        def(c + '|spots', label(c) + ' spots per cell', '', (g) => S.mean(pull(g, c + '|spots')));
        const t = Math.max(1, neg.length >= 3 ? S.quantile(neg.flatMap((g) => pull(g, c + '|spots')), 0.95) : 3);
        def(c + '|spotpos', `Cells with more than ${f1(t, 0)} ${label(c)} spots`, '%', (g) => { const v = pull(g, c + '|spots'); return v.length ? (100 * v.filter((x) => x > t).length) / v.length : NaN; });
      }
    }
    if (R.organelle) {
      const o = label(R.organelle.channel), u = st.pixelSize ? 'µm' : 'px', k = st.pixelSize || 1, p = (n) => (g) => S.median(pull(g, n));
      def('net_share', o + ' share of the cell', '', p('net_share')); def('net_objects', o + ' separate pieces per cell', '', p('net_objects'));
      def('net_objlen', o + ' mean length of each piece', u, (g) => S.median(pull(g, 'net_objlen')) * k);
      def('net_branchlen', o + ' mean branch length', u, (g) => S.median(pull(g, 'net_branchlen')) * k);
      def('net_branches', o + ' branch points per cell', '', p('net_branches'));
      def('net_length', o + ' total network length', u, (g) => S.median(pull(g, 'net_length')) * k);
      for (const c of st.channels) if (!st.channelStats[c].gray && cols.includes(c + '|in_net')) def(c + '|in_net', label(c) + ' inside the ' + o, '', p(c + '|in_net'));
      if (R.organelle.partner) { const q = label(R.organelle.partner); // pooled over the well: a per-cell median would read zero wherever a cell has few lysosomes
        def('net_onpartner', q + ' sitting on the ' + o, '%', (g) => (100 * tot(g, 'net_ppx_in')) / (tot(g, 'net_ppx') || NaN));
        def('net_engulfed', o + ' inside ' + q, '%', (g) => (100 * tot(g, 'net_px_in')) / (tot(g, 'net_px') || NaN));
        // Above chance: a lysosome dropped at random would land on the network as often as the network covers the cell
        def('net_enrich', q + ' on the ' + o + ', above chance', 'x', (g) => (tot(g, 'net_ppx_in') / (tot(g, 'net_ppx') || NaN)) / (tot(g, 'net_px') / (tot(g, 'cell_px') || NaN))); }
    }
    if (R.traffic) {
      const c = R.traffic.channel, o = label(c), p = (n) => (g) => S.median(pull(g, n));
      def(c + '|taken_in', o + ' inside the cell, of all of it', '%', p(c + '|taken_in'));
      def(c + '|in_out', o + ' inside against at the surface', 'x', p(c + '|in_out'));
      def(c + '|at_surface', o + ' at the cell surface', '', p(c + '|at_surface'));
      def(c + '|internal', o + ' inside the cell', '', p(c + '|internal'));
      def(c + '|vesicles', o + ' vesicles per cell', '', p(c + '|vesicles'));
      if (R.traffic.partner) def(c + '|ves_delivered', o + ' vesicles reaching ' + label(R.traffic.partner), '%', (g) => (100 * tot(g, 'ves_in')) / (tot(g, 'ves_n') || NaN));
    }
    if (st.fate) {
      const span = Math.max(1e-6, Math.max(...st.times) - Math.min(...st.times)), u = st.timeUnit || 'frame';
      const fate = (k) => (g) => { const f = st.fate.byWell.get(g.well); return f && f.start ? (100 * f[k]) / f.start / span : NaN; };
      def('divrate', 'Divisions per 100 cells per ' + u, '', fate('div'));
      def('deathrate', 'Deaths per 100 cells per ' + u, '', fate('dead'));
      def('fate_divided', 'Cells that divided at least once', '%', (g) => { const f = st.fate.byWell.get(g.well); return f && f.start ? (100 * f.div) / f.start : NaN; });
      def('fate_died', 'Cells that died', '%', (g) => { const f = st.fate.byWell.get(g.well); return f && f.start ? (100 * f.dead) / f.start : NaN; });
    }
    for (const c of cols) if (/~.*\|pearson$/.test(c)) { const [a, b] = c.split('|')[0].split('~'); def(c, `${label(a)} / ${label(b)} correlation`, 'r', (g) => S.median(pull(g, c))); }
    }
    let cyc = null, cycMark = null;
    if (R.analyses.includes('cellcycle')) {
      const ref = (neg.length >= 3 ? neg : rows).flatMap((g) => pull(g, seg + '|nuc_total'));
      cyc = S.cellCycle(null, ref);
      const found = SG.cycleMarkers(st.channels.filter((c) => c !== seg && !st.channelStats[c].gray), label), use = {};
      for (const k of ['edu', 'ph3']) if (found[k]) { const col = found[k].channel + '|nuc_mean', G = SG.markerGate(rows.flatMap((g) => pull(g, col))); if (G) use[k] = { col, G, channel: found[k].channel }; }
      cycMark = Object.keys(use).length ? use : null;
      if (cyc && cycMark) {
        const iT = ix(seg + '|nuc_total'), iE = use.edu ? ix(use.edu.col) : -1, iP = use.ph3 ? ix(use.ph3.col) : -1;
        const tally = (g) => { const out = {}; let n = 0; for (const r of g.used) for (let i = 0; i < r.n; i++) { if (r.data[iEdge][i]) continue; const p = SG.phase(r.data[iT][i] / cyc.g1, { edu: iE >= 0 ? r.data[iE][i] > use.edu.G.level : undefined, ph3: iP >= 0 ? r.data[iP][i] > use.ph3.G.level : undefined }); if (p) { out[p] = (out[p] || 0) + 1; n++; } } return { out, n }; };
        for (const [p, l] of SG.PHASES) def('cc_' + p, l, '%', (g) => { const { out, n } = tally(g); return n ? (100 * (out[p] || 0)) / n : NaN; });
      } else if (cyc) for (const [p, l] of [['subG1', 'Sub-G1'], ['G1', 'G1'], ['S', 'S phase'], ['G2M', 'G2/M'], ['over4N', 'Over 4N']])
        def('cc_' + p, l + ' (DNA content)', '%', (g) => { const v = pull(g, seg + '|nuc_total').map(cyc.phase).filter(Boolean); return v.length ? (100 * v.filter((x) => x === p).length) / v.length : NaN; });
    }
    const perCell = D.filter((d) => cols.includes(d.id) && /^(nuc_area|cell_area|nuc_form)$|\|(nuc_mean|cell_mean|nc_ratio|spots|mem_excess|core_rim)$/.test(d.id)).map((d) => [d.id, d.label]).slice(0, 18);
    if (neg.length >= 3) for (const [id, lab] of perCell) def(id + '|responders', lab + ': responding cells', '%', (g) => { const G = gateFor(id); return G ? 100 * SG.share(pull(g, id), G) : NaN; });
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

    const T = R.target, byGoal = M3 ? { penetration: T && T + '|core_rim', size: 'volume', count: 'nuclei', intensity: T && T + '|cell_mean', phenotype: '_distance' } : BF ? { growth: st.times.length > 1 && 'growth', size: 'nuc_area', count: 'count', intensity: T && T + '|cell_mean', phenotype: '_distance' } : { membrane: R.membrane && (T || R.membrane.channel) + '|mem_excess', spots: T && T + '|spots', translocation: T && T + '|nc_ratio', cellcycle: ['cc_G2M', 'cc_G2', 'cc_S', 'cc_M'].find((k) => D.some((d) => d.id === k)), coloc: (D.find((d) => /pearson$/.test(d.id)) || {}).id, combination: 'count', traffic: R.traffic && R.traffic.channel + (R.traffic.partner && /deliver|degrad|payload|release|reach(es|ing)? the (lysosom|endosom)/i.test(st.input.goal) && !/internali[sz]|uptake|taken? in|how much/i.test(st.input.goal) ? '|ves_delivered' : '|taken_in'), tracking: st.fate && (/death|die|dying|apopto|kill|surviv/i.test(st.input.goal) ? 'fate_died' : 'fate_divided'), organelle: R.organelle && (R.organelle.partner && /mitophag|engulf|autophag|lysosom/i.test(st.input.goal) ? 'net_enrich' : 'net_objlen'), count: 'count', size: R.membrane && /cell (size|area)/i.test(st.input.goal) ? 'cell_area' : 'nuc_area', intensity: T && T + ((st.channelStats[T] || {}).nucLike > 0.6 ? '|nuc_mean' : '|cell_mean'), phenotype: '_distance' };

    // Phenotypic distance over non-redundant readouts
    const live = rows.filter((g) => g.used.length && g.cells > 0), feats = [];
    for (const d of D) { if (/positive$|spotpos$|^mem_traced$/.test(d.id)) continue; const v = live.map((g) => g.z[d.id]); if (v.filter(Number.isFinite).length < 0.7 * v.length || S.sd(v) < 1e-6) continue; if (!feats.some((k) => Math.abs(S.corr(live.map((g) => g.z[k]), v)) > 0.95)) feats.push(d.id); }
    for (const g of rows) { const v = feats.map((k) => g.z[k]).filter(Number.isFinite).map((z) => Math.max(-20, Math.min(20, z))); g.v._distance = v.length && g.cells ? Math.sqrt(v.reduce((s, z) => s + z * z, 0) / v.length) : NaN; }
    for (const gs of strata.values()) { const ng = gs.filter((g) => g.info.role === 'neg' && g.used.length), ref = (ng.length >= 3 ? ng : gs).map((g) => g.v._distance), m = S.median(ref), n = ref.length, s = Math.max(S.mad(ref) || 0, n < 20 ? (S.sd(ref) || 0) * (1 + 1.6 / Math.max(1, n - 1)) : 0, 0.15); gs.forEach((g) => (g.z._distance = gs.length >= 3 ? (g.v._distance - m) / s : NaN)); }
    D.unshift({ id: '_distance', label: 'Overall phenotype shift', unit: '', zprime: S.zPrime(pos.map((g) => g.v._distance), neg.map((g) => g.v._distance)) });
    const P = live.length >= 6 ? S.pca(live.map((g) => feats.map((k) => Math.max(-20, Math.min(20, Number.isFinite(g.z[k]) ? g.z[k] : 0)))), 2) : null;
    const pcaOut = P && { ev: P.ev, pts: live.map((g, i) => ({ key: g.key, x: P.scores[i][0], y: P.scores[i][1] || 0 })), top: P.loads.map((v) => v.map((x, i) => [feats[i], x]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3)) };

    // ---- mechanism: compare each test compound's whole profile with the reference compounds on the plate
    let mech = null;
    const refRows = rows.filter((g) => g.info.moa && g.used.length && g.t === tLast);
    if (refRows.length >= 2 && feats.length >= 4) {
      const byName = new Map();
      for (const g of rows) { if (!g.used.length || g.t !== tLast || g.info.role === 'neg') continue; const k = (g.info.compound || g.well) + (g.info.conc === null || g.info.conc === undefined ? '' : ' ' + g.info.conc + ' ' + st.concUnit); if (!byName.has(k)) byName.set(k, { name: k, moa: g.info.moa, rows: [] }); byName.get(k).rows.push(g); }
      const prof = [...byName.values()].map((c) => Object.assign(c, { v: feats.map((f) => S.mean(c.rows.map((g) => g.z[f]).filter(Number.isFinite))) })).filter((c) => c.v.every(Number.isFinite));
      const refs = prof.filter((c) => c.moa), tests = prof.filter((c) => !c.moa);
      if (refs.length >= 2 && tests.length) mech = tests.map((t) => { const sc = refs.map((r) => ({ ref: r.name, moa: r.moa, r: S.corr(t.v, r.v) })).sort((a, b) => b.r - a.r); return { name: t.name, best: sc[0], second: sc[1], strength: Math.sqrt(S.mean(t.v.map((x) => x * x))) }; }).sort((a, b) => b.best.r - a.best.r);
    }
    let primary = st.primaryOverride && D.some((d) => d.id === st.primaryOverride) ? st.primaryOverride : R.analyses.map((g) => byGoal[g]).find((id) => id && D.some((d) => d.id === id)) || 'count';
    const pd = D.find((d) => d.id === primary);

    // Dose response
    const fits = [], cps = [...new Set(rows.filter((g) => g.info.role === 'sample' && g.info.compound && g.info.conc > 0).map((g) => g.info.compound))];
    for (const c of cps) { const gs = rows.filter((g) => g.info.compound === c && g.info.conc > 0 && g.t === tLast && g.used.length && Number.isFinite(g.v[primary])); fits.push(Object.assign({ compound: c }, S.fit4PL(gs.map((g) => g.info.conc), gs.map((g) => g.v[primary])))); }

    // ---- combinations
    let combo = null;
    if (rows.some((g) => g.info.compound2 && g.info.conc2 > 0)) {
      const base = primary === '_distance' || /responders$/.test(primary) ? 'count' : primary; // an unbounded score makes a poor effect scale
      const live = rows.filter((g) => g.t === tLast && g.used.length && Number.isFinite(g.v[base])), ctrl = S.median((neg.length ? neg : live).map((g) => g.v[base]));
      const down = S.median(live.filter((g) => (g.info.conc || 0) + (g.info.conc2 || 0) > 0).map((g) => g.v[base])) < ctrl;
      const eff = (x) => { if (!(ctrl !== 0) || !Number.isFinite(x)) return NaN; const e = down ? 1 - x / ctrl : 1 - ctrl / x; return Math.max(0, Math.min(1, e)); };
      const names = [...new Set(live.filter((g) => g.info.compound2).map((g) => [g.info.compound, g.info.compound2].join(' + ')))];
      combo = names.slice(0, 4).map((nm) => {
        const [A, B] = nm.split(' + '), part = live.filter((g) => (g.info.compound === A || !g.info.conc) && (g.info.compound2 === B || !g.info.conc2));
        const cells = part.map((g) => ({ a: g.info.conc || 0, b: g.info.conc2 || 0, e: eff(g.v[base]), well: g.well })).filter((c) => Number.isFinite(c.e));
        const only = (k) => { const q = cells.filter((c) => c[k] > 0 && !(c[k === 'a' ? 'b' : 'a'] > 0)); return q.length >= 5 ? S.fit4PL(q.map((c) => c[k]), q.map((c) => c.e), 0) : null; };
        const fa = only('a'), fb = only('b');
        return Object.assign({ name: nm, a: A, b: B, readout: (D.find((x) => x.id === base) || {}).label }, SG.synergy(cells, fa && fa.ok && fb && fb.ok ? { a: fa.p, b: fb.p, at: (e) => e } : null));
      }).filter((c) => c.n >= 4);
    }
    const hits = rows.filter((g) => g.info.role === 'sample' && g.t === tLast && g.used.length && Math.abs(g.z[primary]) >= 3).sort((a, b) => Math.abs(b.z[primary]) - Math.abs(a.z[primary]));
    const findings = [], F = (text, evidence, tone) => findings.push({ text, evidence, tone: tone || 'info' });    const nm = (g) => g.well + (st.plates.length > 1 ? ' (' + g.plate.split('/').pop() + ')' : '') + (st.times.length > 1 && g.t !== tLast ? ' t' + g.t : '');
    const samples = rows.filter((g) => g.info.role === 'sample' && g.t === tLast && g.used.length);
    const timeNote = () => F(`Wells are compared at the last time point${st.timeUnit ? ' (' + sig(tLast) + ' ' + st.timeUnit + ')' : ''}.`, `${st.times.length} time points measured. The curves show all of them.`);
    if (rows.length < 3) F(`${pd.label}: ` + rows.map((g) => `${nm(g)} ${sig(g.v[primary])}`).join(', ') + '.', 'With fewer than three wells there is no basis for comparison.');
    else if (refKind === 'neg') F(hits.length ? `${hits.length} of ${plural(samples.length, 'test well')} differ from controls in ${lower(pd.label)}.` : `No test well differs clearly from controls in ${lower(pd.label)}.`, (hits.length ? 'Strongest: ' + hits.slice(0, 5).map((g) => `${nm(g)} (${sig(g.v[primary])}, z ${f1(g.z[primary])})`).join(', ') + '. ' : '') + `Controls: ${sig(S.median(neg.map((g) => g.v[primary])))}${pd.unit ? ' ' + pd.unit : ''}; test wells: ${sig(Math.min(...S.fin(samples.map((g) => g.v[primary]))))} to ${sig(Math.max(...S.fin(samples.map((g) => g.v[primary]))))}. Cut-off: 3 robust standard deviations from ${neg.length} control wells.`, hits.length && !(pd.zprime < 0) ? 'good' : 'info');
    else F(hits.length ? `${plural(hits.length, 'well')} stand out from the plate in ${lower(pd.label)}. Exploratory only.` : `No well stands out from the plate in ${lower(pd.label)}.`, (hits.length ? hits.slice(0, 5).map((g) => `${nm(g)} (${sig(g.v[primary])}, z ${f1(g.z[primary])})`).join(', ') + '. ' : '') + 'Fewer than 3 negative control wells were given, so wells are compared with the plate median. If most wells are active this will miss them.', 'warn');
    if (st.times.length > 1) timeNote();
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
    if (M3) {
      const lam = [...st.results.values()].map((r) => r.lambda).filter(Number.isFinite), cutN = rows.reduce((s, g) => s + pull(g, 'cut').filter(Boolean).length, 0), un = S.median(rows.flatMap((g) => pull(g, 'unlit')));
      if (lam.length) F(`Light fades by 63% every ${f1(S.median(lam), 0)} µm of tissue; corrected.`, `Estimated from ${label(seg)}. Voxels behind more than twice that depth are left out of depth profiles (${f1(100 * un, 0)}% of a typical spheroid).`, un > 0.3 ? 'warn' : 'info');
      if (cutN) F(`${plural(cutN, 'spheroid')} run past the top or bottom of the stack.`, 'Their volume and nuclei are left out, and their depth profile uses only the part that was imaged.', 'warn');
    }
    const G0 = gateFor(primary);
    if (G0 && hits.length) {
      const seen = new Set(), top = [];
      for (const g of hits) { const nmK = g.info.compound || g.well; if (seen.has(nmK) || top.length >= 4) continue; seen.add(nmK);
        const same = rows.filter((x) => x.t === tLast && (x.info.compound || x.well) === nmK && x.info.conc === g.info.conc && x.used.length), p = SG.population(same.flatMap((x) => pull(x, primary)), pool[primary], G0);
        if (p && p.kind !== 'none') top.push(Object.assign({ g, label: nmK + (g.info.conc === null || g.info.conc === undefined ? '' : ' ' + g.info.conc + ' ' + st.concUnit) + ` (${same.length} wells)` }, p)); }
      if (top.length) {
        const sub = top.filter((x) => x.kind === 'subset'), uni = top.filter((x) => x.kind === 'uniform');
        F(`${sub.length ? `${sub.length} of ${top.length} treatments moved only part of the cell population` : uni.length === top.length ? 'Every cell responded, not just a subset' : 'A mixture of whole-population and partial responses'}.`,
          top.map((x) => `${x.label}: ${f1(100 * x.responders, 0)}% of cells past the control gate, ${x.kind === 'weak' ? 'too small a shift to tell a subset from the whole population' : `${f1(100 * x.ifAll, 0)}% expected if every cell had moved as far as the top of the distribution, so about ${f1(100 * x.moved, 0)}% of cells responded${x.kind === 'subset' ? ' and the rest look untreated' : ''}`}`).join('\n') + `\nGate: ${sig(G0.level)}, set so ${f1(100 * G0.tail, 0)}% of control cells fall outside. A well average cannot tell these apart.`, sub.length ? 'warn' : 'info');
      }
    }
    if (mech) {
      const good = mech.filter((m) => m.best.r > 0.5 && m.strength > 1);
      F(good.length ? `${good.length} of ${plural(mech.length, 'test compound')} match a reference compound's phenotype.` : 'No test compound matches a reference compound closely enough to suggest a mechanism.',
        (good.length ? good.slice(0, 8).map((m) => `${m.name} looks most like ${m.best.ref} (${m.best.moa}), correlation ${sig(m.best.r)}${m.second && m.second.r > m.best.r - 0.1 ? `; nearly as close to ${m.second.ref} (${m.second.moa})` : ''}`).join('\n') + '\n' : '') + `Profiles are ${feats.length} readouts per well, scaled against the controls. A similar profile suggests a similar mechanism; it does not prove one, and compounds that simply kill cells look alike.`, good.length ? 'good' : 'info');
    }
    for (const c of combo || []) {
      const call = !c.clear ? 'about additive' : c.meanBliss > 0 ? 'more than additive' : 'less than additive';
      F(`${c.name}: ${call}.`, `Measured on ${lower(c.readout || 'the main readout')}. Bliss excess ${sig(c.meanBliss)} on average (give or take ${sig(2 * c.se)}), up to ${sig(c.maxBliss)} across ${c.n} combination wells; highest-single-agent excess ${sig(c.meanHSA)}.${Number.isFinite(c.ci) ? ` Loewe combination index ${sig(c.ci)} (below 1 is more than additive).` : ' Loewe needs a clear curve for each single agent, which this plate does not give.'} One experiment, no repeats.`, call === 'more than additive' ? 'good' : 'info');
    }
    if (cycMark) F(`Cell cycle uses ${Object.values(cycMark).map((u) => label(u.channel)).join(' and ')}, not DNA content alone.`, `${cycMark.edu ? 'EdU marks true S phase. ' : ''}${cycMark.ph3 ? 'Phospho-histone H3 separates mitosis from G2. ' : ''}Cells with S-phase DNA but no EdU are reported separately: that is a stalled fork, not synthesis.`);
    const few = rows.filter((g) => g.used.length && g.cells < 30 && !M3 && !BF && R.object !== 'spheroid');
    const lost = Object.keys(st.unreadable || {}); if (lost.length) { const have = new Set(rows.map((g) => g.well)), gone = [...new Set(lost.map((k) => k.split('|')[1]))].filter((w) => !have.has(w)); F(`${plural(lost.length, 'field')} could not be read and ${lost.length > 1 ? 'are' : 'is'} missing from these results.`, gone.length ? `No result at all for ${gone.slice(0, 12).join(', ')}${gone.length > 12 ? ` and ${gone.length - 12} more` : ''}. The reasons are in the log.` : 'Other fields in the same wells were used. The reasons are in the log.', 'warn'); }
    if (few.length) F(`${plural(few.length, 'well')} with fewer than 30 cells; averages there are noisy.`, few.slice(0, 8).map((g) => `${nm(g)} (${g.cells})`).join(', '), 'warn');
    const gone = rows.filter((g) => !g.used.length);
    if (gone.length) F(`${plural(gone.length, 'well')} with no usable field; no value reported.`, gone.slice(0, 8).map(nm).join(', '), 'warn');
    if (st.format && live.length >= 60) {
      const { rows: a, cols: b } = st.format, isEdge = (g) => { const p = HCI.layout.wellRC(g.well); return p && (!p[0] || !p[1] || p[0] === a - 1 || p[1] === b - 1); }, e = live.filter(isEdge), i = live.filter((g) => !isEdge(g));
      if (e.length >= 12 && i.length >= 12) { const d = S.median(e.map((g) => g.v.count)) / S.median(i.map((g) => g.v.count)) - 1; if (Math.abs(d) > 0.2) F(`Outer wells have ${f1(100 * Math.abs(d), 0)}% ${d < 0 ? 'fewer' : 'more'} cells than inner wells.`, 'This can be an edge effect, or simply where treatments were placed.', 'warn'); }
    }
    if (primary.startsWith('cc_')) F('Cell-cycle phases are estimated from DNA content alone.', 'S phase overlaps G1 and G2/M without EdU or a similar marker, and G2 cannot be told from mitosis.', 'warn');
    if (st.review && st.review.length) {
      const done = st.review.filter((x) => st.reviewed[x.key] || st.excluded[x.key]).length; // a field the tool dropped by itself has still not been seen by anyone
      const ex = st.review.filter((x) => st.excluded[x.key]).length;
      F(done === st.review.length ? `You checked all ${st.review.length} uncertain fields by eye${ex ? `, and excluded ${ex}` : ''}.` : `${st.review.length - done} of ${st.review.length} uncertain fields are still unchecked.`,
        done === st.review.length ? 'Recorded in the run file, so the next person can see what was looked at.' : 'They are listed under the image, worst first. Looking at the first few is usually enough to tell whether the plate can be trusted.', done === st.review.length ? 'good' : 'warn');
    }
    // Trafficking kinetics: how fast each arm takes the cargo in, from the time course itself
    let kinetics = null;
    if (R.traffic && st.times.length >= 4) try {
      const cn = R.traffic.channel + '|taken_in', unit = st.timeUnit || 'frames', out = [];
      const wells = new Map(); for (const g of rows) { const k = g.info.compound ? g.info.compound + (g.info.conc != null ? ' ' + g.info.conc + (st.concUnit ? ' ' + st.concUnit : '') : '') : g.key; if (!wells.has(k)) wells.set(k, new Set()); wells.get(k).add(g.key.split('|').slice(0, 2).join('|')); }
      for (const [name, keys] of wells) {
        const pts = st.times.map((t) => { const v = []; for (const f of st.fields) { if (f.t !== t || !keys.has([f.plate, f.well].join('|'))) continue; const r = st.results.get(f.key); if (!r) continue; const j = r.cols.indexOf(cn); if (j >= 0) for (let i = 0; i < r.n; i++) if (Number.isFinite(r.data[j][i])) v.push(r.data[j][i]); } return [t, v.length > 20 ? S.median(v) : NaN]; });
        const k = HCI.traffic.kinetics(pts);
        out.push({ name, points: pts, ...k });
        if (k.ok && k.plateau - k.base > 5) F(`${name}: half of the cargo that ever goes in is inside by ${f1(k.halfTime)} ${unit}, levelling off near ${f1(k.plateau, 0)}% inside.`, `Fitted as a rise to a plateau over ${plural(pts.filter((p) => Number.isFinite(p[1])).length, 'time point')}, r² ${f1(k.r2, 2)}. ${f1(k.base, 0)}% was already inside at the first time point.`);
        else if (!k.ok && pts.filter((p) => Number.isFinite(p[1])).length >= 4) F(`${name}: no clear rise in internal cargo over the time course (${k.reason}).`, 'Either the cargo does not go in, or the time points do not cover the rise.', 'warn');
      }
      kinetics = out;
    } catch (e) { kinetics = null; }
    st.summary = { rows, readouts: D, primary, combo, mech, kinetics, pull, gateFor, pool, cycleMarkers: cycMark && Object.fromEntries(Object.entries(cycMark).map(([k, v]) => [k, v.channel])), refKind, time: tLast, neg: neg.length, pos: pos.length, hits: hits.map((g) => g.key), fits, pca: pcaOut, findings, feats, cellCycle: cyc && { g1: cyc.g1 }, cols };
    return st.summary;
  }
  const lower = (s) => (/^[A-Z][a-z]/.test(s) && !/^(Hoechst|Draq|Alexa)/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
  const sig = (x) => (!Number.isFinite(x) ? 'n/a' : x === 0 ? '0' : Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : String(+x.toPrecision(3)));

  /** Average depth profile, or primary readout over time, for up to three treatment groups. */
  function groups(st) {
    const s = st.summary, key = (g) => (g.info.role === 'neg' ? 'Negative control' : g.info.role === 'pos' ? 'Positive control' : [g.info.compound || g.well, g.info.conc === null || g.info.conc === undefined ? '' : g.info.conc + ' ' + st.concUnit].join(' ').trim()), top = s.rows.find((g) => g.key === s.hits[0]) || s.rows.find((g) => g.info.role === 'sample' && g.used.length), want = [];
    for (const r of ['neg', 'pos']) { const g = s.rows.find((x) => x.info.role === r); if (g) want.push([key(g), r]); }
    if (top) want.push([key(top), 'sample']);
    return want.map(([name, role]) => ({ name: role === 'sample' ? name : (s.rows.find((x) => x.info.role === role).info.compound || name) + (role === 'neg' ? ' (negative)' : ' (positive)'), role, rows: s.rows.filter((g) => key(g) === name) }));
  }
  HCI.agent = { groups, Agent, summarise, parseGoal, pickSample, expandStacks, sig, VERSION, GOALS };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
