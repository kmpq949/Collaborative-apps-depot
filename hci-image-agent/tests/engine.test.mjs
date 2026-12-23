import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const f of ['tiff', 'layout', 'vision', 'track', 'traffic', 'single', 'organelle', 'membrane', 'stats', 'illum', 'brightfield', 'volume', 'rl-wasm', 'deconv', 'measure', 'agent', 'demo', 'model', 'report']) require(`../js/${f}.js`);
const H = globalThis.HCI, L = H.layout, S = H.stats;
const one = (path) => { const p = L.parse([{ path }]); const { well, field, channel, z, t } = p.planes[0]; return [p.rule, well, field, channel, z, t]; };

test('vendor file names', () => {
  assert.deepEqual(one('P/Images/r02c11f03p04-ch2sk5fk1fl1.tiff'), ['harmony', 'B11', 3, 'ch2', 4, 5]);
  assert.deepEqual(one('P/TimePoint_2/ZStep_3/Pl_B04_s6_w2A1B2C3D4-1234-4321-ABCD-0123456789AB.tif'), ['imagexpress', 'B04', 6, 'w2', 3, 2]);
  assert.deepEqual(one('MFGTMP_201112150001_C07f02d1.TIF'), ['cellinsight', 'C07', 3, 'd1', 1, 1]);
  assert.deepEqual(one('AS_09_B02_T0001F004L01A01Z02C03.tif'), ['yokogawa', 'B02', 4, 'C03', 2, 1]);
  assert.deepEqual(one('B - 2(fld 3 wv DAPI - DAPI).tif'), ['incell', 'B02', 3, 'DAPI', 1, 1]);
  assert.deepEqual(one('plate_D5_field2_z3_GFP.tif'), ['generic', 'D05', 2, 'GFP', 3, 1]);
  assert.equal(one('my cells.png')[0], 'loose');
});
test('thumbnails are ignored and plates stay separate', () => {
  const p = L.parse(['a/r01c01f01p01-ch1sk1.tiff', 'b/r01c01f01p01-ch1sk1.tiff', 'a/r01c01f01p01-ch1sk1_thumb.tiff', '__MACOSX/x.tif'].map((path) => ({ path })));
  assert.equal(L.group(p.planes).length, 2);
});
test('plate map and well lists', () => {
  const m = L.parsePlateMap('Well,Compound,Conc (nM),Role\nA1,DMSO,,\nB02,"X, y",30,\nC3,E,1,Positive\nzz,,,');
  assert.equal(m.map.A01.role, 'neg'); assert.deepEqual(m.map.B02, { compound: 'X, y', conc: 30, compound2: '', conc2: null, moa: '', role: 'sample' });
  const k = L.parsePlateMap('well,drug,conc (uM),drug2,conc2,moa\nB2,A,1,B,0.5,kinase');
  assert.ok(k.hasCombo && k.hasMoa); assert.deepEqual(k.map.B02, { compound: 'A', conc: 1, compound2: 'B', conc2: 0.5, moa: 'kinase', role: 'sample' });
  assert.equal(m.map.C03.role, 'pos'); assert.equal(m.concUnit, 'nM'); assert.equal(m.bad.length, 1);
  assert.deepEqual(L.parseWellList('A1-B2, h12'), ['A01', 'A02', 'B01', 'B02', 'H12']);
  assert.throws(() => L.parseWellList('A1-Q'));
});
test('Harmony index', () => {
  const r = L.parseHarmonyIndex('<Entry ChannelID="1"><ChannelName>Hoechst 33342</ChannelName><ImageResolutionX Unit="m">2.99E-07</ImageResolutionX></Entry>');
  assert.equal(r.names.ch1, 'Hoechst 33342'); assert.ok(Math.abs(r.pixelSize - 0.299) < 1e-6);
});
test('goal reading', () => {
  assert.equal(H.agent.parseGoal('count γH2AX foci per nucleus')[0].id, 'spots');
  assert.equal(H.agent.parseGoal('How many nuclei per well?')[0].id, 'count');
  assert.equal(H.agent.parseGoal('NF-kB translocation')[0].id, 'translocation');
  assert.equal(H.agent.parseGoal('')[0].id, 'phenotype');
  for (const [q, id] of [['Which compounds reduce cell number, and what is the EC50?', 'count'], ['How many LC3 puncta per cell?', 'spots'], ['Which doses cause G2/M arrest in the cell cycle?', 'cellcycle'],
    ['Which wells lose HER2 intensity?', 'intensity'], ['Trace closed-loop membranes from dim CellBrite', 'membrane'], ['Does the antibody cause HER2 internalization?', 'traffic'], ['Do LAMP1 and HER2 colocalize?', 'coloc'], ['Which wells have an unusual phenotype compared with DMSO?', 'phenotype'], ['Do treated spheroids change in size?', 'size']])
    assert.equal(H.agent.parseGoal(q)[0].id, id, q);
});
test('distance transform is exact', () => {
  const w = 31, h = 23, m = new Uint8Array(w * h).fill(1); m[5 * w + 7] = 0; m[20 * w + 25] = 0;
  const d = H.vision.edt(m, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) assert.ok(Math.abs(d[y * w + x] - Math.min(Math.hypot(x - 7, y - 5), Math.hypot(x - 25, y - 20))) < 1e-4);
});
test('shape features of a disc', () => {
  const w = 64, m = new Int32Array(w * w); for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 32, y - 32) < 20) m[y * w + x] = 1;
  const s = H.vision.shapes(m, w, w, 1); assert.ok(s.solidity[1] > 0.95); assert.ok(s.ecc[1] < 0.1); assert.ok(Math.abs(s.perim[1] - 2 * Math.PI * 20) < 5); assert.equal(s.edge[1], 0);
});
test('4PL recovers a known EC50 and refuses to guess', () => {
  const c = [0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30], f = (x) => 10 + 80 / (1 + (0.5 / x) ** 1.3), r = S.fit4PL(c, c.map(f), 20);
  assert.ok(r.ok && Math.abs(r.ec50 / 0.5 - 1) < 0.03);
  assert.equal(S.fit4PL(c, c.map((_, i) => 10 + (i % 2)), 0).ok, false);
  assert.equal(S.fit4PL(c, c.map((x) => 100 / (1 + 500 / x)), 0).ok, false);
  assert.equal(S.fit4PL([1, 2, 3], [1, 2, 3], 0).ok, false);
  const noisy = S.fit4PL([...c, ...c], [...c, ...c].map((x, i) => 60 - 40 / (1 + 6 / x) + (i % 3 - 1) * 9), 100);
  assert.ok(!noisy.ok || noisy.ci[1] / noisy.ci[0] <= 10, 'never reports a very wide interval');
});
test("Z' and robust z", () => {
  assert.ok(Math.abs(S.zPrime([99, 100, 101], [-1, 0, 1]) - 0.94) < 1e-9); assert.ok(Number.isNaN(S.zPrime([1, 2], [1, 2, 3])));
  const { z } = S.robustZ([5], [5, 5, 5]); assert.equal(z[0], 0);
});
test('exports neutralise spreadsheet formulas', () => {
  assert.equal(H.report.cell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`); assert.equal(H.report.cell(-3), '-3'); assert.equal(H.report.esc('<img>'), '&lt;img&gt;');
});
test('whole agent on a synthetic plate with known truth', { timeout: 300000 }, async () => {
  const d = await H.demo.dataset(), log = [];
  const a = new H.agent.Agent({ pool: { run: (j) => H.measure.handle(j) }, emit: (k, e) => k === 'log' && log.push(e.text) });
  const st = await a.run({ entries: d.entries, goal: d.goal, plateMap: d.plateMap, concUnit: d.concUnit, channelNames: d.channelNames }), s = st.summary;
  assert.equal(st.recipe.segChannel, 'ch1'); assert.equal(s.primary, 'ch2|spots');
  const used = s.rows.filter((r) => r.used.length);
  assert.ok(used.every((r) => Math.abs(r.v.count / d.truth[r.well].cells - 1) < 0.06), 'counts within 6%');
  assert.ok(S.corr(used.map((r) => r.v['ch2|spots']), used.map((r) => d.truth[r.well].foci)) > 0.98);
  const A = s.fits.find((f) => f.compound === 'Compound A'), B = s.fits.find((f) => f.compound === 'Compound B');
  assert.ok(A.ok && A.ci[0] < d.ec50 && A.ci[1] > d.ec50, 'interval covers the planted EC50'); assert.equal(B.ok, false);
  assert.ok(!s.rows.some((r) => r.info.compound === 'Compound B' && s.hits.includes(r.key)), 'no false hits');
  assert.ok(st.qc[st.fields.find((f) => f.well === 'F06').key].fail, 'blurred well caught');
  const rec = JSON.parse(H.report.record(st)), again = await new H.agent.Agent({ pool: { run: (j) => H.measure.handle(j) } }).run({ entries: d.entries, goal: d.goal, plateMap: d.plateMap, recipe: rec.recipe });
  assert.deepEqual(again.summary.rows.map((r) => r.v.count), s.rows.map((r) => r.v.count), 'saved run reproduces');
  assert.ok(!H.model.digest(st).includes('Synthetic demo plate'), 'model digest has no paths');
});

test('closed-loop membranes: dim outlines are recovered and pure noise is refused', () => {
  const V = H.vision, W = 480, run = (o, seed) => {
    const f = H.demo.membraneField(o, seed), P = V.prepare(f.images[0], W, W, 22), s = V.segmentPrepared(P, { method: 'otsu', smooth: 1.2, split: 1, sens: 1 }), sh = V.shapes(s.lab, W, W, s.n);
    const m = H.membrane.segment(f.images[1], s, W, W, 22, V.noise(f.images[1], W, W), sh), I = new Map(), A = new Map(), B = new Map(), inc = (M, k) => M.set(k, (M.get(k) || 0) + 1);
    for (let i = 0; i < W * W; i++) { if (m.cell[i]) inc(A, m.cell[i]); if (f.lab[i]) inc(B, f.lab[i]); if (m.cell[i] && f.lab[i]) inc(I, m.cell[i] * 1000 + f.lab[i]); }
    const iou = new Map(); for (const [k, v] of I) { const g = k % 1000, p = (k - g) / 1000, j = v / (A.get(p) + B.get(g) - v); if (j > (iou.get(g) || 0)) iou.set(g, j); }
    return { iou: V.median([...iou.values()]), ok: m.loops.filter((l) => l.ok).length / m.loops.length };
  };
  const dim = run({ inside: 0 }, 77), none = run({ inside: 0, stain: false }, 78);
  assert.ok(dim.iou > 0.85 && dim.ok > 0.85, JSON.stringify(dim)); assert.ok(none.ok < 0.05, JSON.stringify(none));
});
test('membrane plate: planted EC50 recovered, unstained wells give no membrane value', { timeout: 300000 }, async () => {
  const d = await H.demo.membraneDataset(), st = await new H.agent.Agent({ pool: { run: (j) => H.measure.handle(j) } }).run({ ...d }), s = st.summary, fit = s.fits.find((f) => f.compound === 'Antibody X');
  assert.equal(st.recipe.membrane.channel, 'ch2'); assert.equal(s.primary, 'ch3|mem_excess');
  assert.ok(fit.ok && Math.abs(Math.log(fit.ec50 / d.ec50)) < Math.log(1.3), 'EC50 ' + fit.ec50);
  assert.ok(s.hits.length >= 10, 'hits ' + s.hits.length);
  for (const w of ['F02', 'F03']) assert.ok(!(s.rows.find((r) => r.well === w).v.mem_traced > 5));
});

const pool = { run: (j) => H.measure.handle(j) };
test('z step, Incucyte names and new questions', () => {
  const x = [1, 2, 3].map((k) => `<Image><PlaneID>${k}</PlaneID><PositionZ Unit="m">${(k * 2.5e-6).toExponential()}</PositionZ></Image>`).join('');
  assert.ok(Math.abs(L.parseHarmonyIndex(x).zStep - 2.5) < 1e-6);
  const p = L.parse([{ path: 'a/Org_B2_1_2026y12m01d_10h00m.tif' }, { path: 'a/Org_B2_1_2026y12m02d_22h30m.tif' }]);
  assert.equal(p.rule, 'incucyte'); assert.deepEqual(p.planes.map((q) => q.t), [0, 36.5]); assert.equal(p.planes[0].well, 'B02');
  assert.equal(H.agent.parseGoal('How deep does the ADC penetrate?')[0].id, 'penetration'); assert.equal(H.agent.parseGoal('Do organoids grow more slowly?')[0].id, 'growth');
});
test('illumination: recovers a lamp pattern, ignores cell placement, refuses noise', () => {
  const u = H.demo.rng(3), make = (f, place) => Array.from({ length: 24 }, () => Array.from({ length: 40 }, () => { const x = place(u() * 2 - 1), y = u() * 2 - 1; return [x, y, f(x, y) * (1 + 0.25 * u.n())]; }));
  const lamp = (x, y) => 1 - 0.15 * (x * x + y * y), ok = H.illum.fit(make(lamp, (x) => x * 0.7 + 0.3)); // cells crowd to one side
  assert.ok(ok.ok); const g = H.illum.grid(ok.coef); assert.ok(Math.abs(g[7 * 16 + 7] / g[0] - 1 / 0.736) < 0.12, String(g[7 * 16 + 7] / g[0]));
  assert.equal(H.illum.fit(make(() => 1, (x) => x)).ok, false);
});
test('3D: volume, light loss and depth of signal at different z steps', () => {
  for (const [dz, px, Ld] of [[3, 1.2, 20], [8, 1.6, 40]]) {
    const s = H.demo.spheroidStack({ rad: 65, L: Ld, lambda: 130, dz, px, w: Math.ceil(210 / px) }, 11), r = H.volume.analyse({ v: { a: s.images[0], b: s.images[1] }, w: s.w, h: s.w, d: s.d, b: 1 }, { segChannel: 'a', vol: { px, dz, nuc: 9.5, minUm: 40 } }), g = (k) => r.data[r.cols.indexOf(k)][0];
    assert.equal(r.n, 1); assert.ok(Math.abs(g('volume') / s.truth.volume - 1) < 0.12); assert.ok(Math.abs(r.lambda / 130 - 1) < 0.2, 'lambda ' + r.lambda); assert.ok(Math.abs(g('b|half_depth') / (5 + Ld * Math.LN2) - 1) < 0.2, 'half ' + g('b|half_depth'));
  }
});
test('3D plate: enhancer found, inactive arm not', { timeout: 300000 }, async () => {
  const d = await H.demo.spheroidDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary, by = (n) => s.rows.filter((r) => r.info.compound === n);
  assert.equal(st.recipe.mode, '3d'); assert.equal(st.zStep, 6); assert.equal(s.primary, 'ch2|core_rim');
  assert.ok(by('ADC + enhancer').every((r) => s.hits.includes(r.key))); assert.ok(!by('ADC + inactive').some((r) => s.hits.includes(r.key)));
  await assert.rejects(new H.agent.Agent({ pool }).run({ ...d, xml: null }), /z step/);
});
test('brightfield plate: organoids counted, tracked, and the planted dose recovered', { timeout: 300000 }, async () => {
  const d = await H.demo.organoidDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary, f = s.fits[0];
  assert.equal(st.recipe.mode, 'bf'); assert.ok(st.trackRate > 0.9); assert.ok(s.rows.every((r) => Math.abs(r.v.count - 26) <= 6), s.rows.map((r) => r.v.count).join());
  assert.ok(f.ok && Math.abs(Math.log(f.ec50 / d.ec50)) < Math.log(1.4), String(f.ec50));
  assert.ok(H.report.html(st, []).length > 1000 && H.report.wells(st).includes('Growth since start'));
});

test('gating: a marker that is on or off, however rare the positives', () => {
  const u = H.demo.rng(5), mk = (frac) => Array.from({ length: 4000 }, () => (u() < frac ? 1400 * Math.exp(0.3 * u.n()) : 50 * Math.exp(0.25 * u.n())));
  for (const f of [0.3, 0.02]) { const g = H.single.markerGate(mk(f)); assert.ok(g, 'no gate at ' + f); assert.ok(Math.abs(H.single.share(mk(f), g) - f) < 0.25 * f + 0.01, `${f} -> ${H.single.share(mk(f), g)}`); }
  assert.equal(H.single.markerGate(Array.from({ length: 4000 }, () => 50 * Math.exp(0.25 * u.n()))), null);
});
test('populations: a whole-population shift and a resistant subset are told apart', () => {
  const u = H.demo.rng(9), ctrl = Array.from({ length: 3000 }, () => 300 * Math.exp(0.33 * u.n()));
  const make = (f, fold) => Array.from({ length: 800 }, () => 300 * Math.exp(0.33 * u.n()) * (u() < f ? 1 : fold));
  const g = H.single.gate(ctrl, make(0, 3.4));
  const all = H.single.population(make(0, 3.4), ctrl, g), part = H.single.population(make(0.35, 3.4), ctrl, g), none = H.single.population(make(1, 1), ctrl, g);
  assert.equal(all.kind, 'uniform'); assert.ok(all.moved > 0.85, String(all.moved));
  assert.equal(part.kind, 'subset'); assert.ok(Math.abs(part.moved - 0.65) < 0.12, String(part.moved));
  assert.equal(none.kind, 'none');
});
test('combination: Bliss recovers a planted interaction and calls additivity additive', () => {
  const dose = [0, 0.03, 0.1, 0.3, 1, 3], cells = (boost) => { const o = []; for (const a of dose) for (const b of dose) { const ea = (0.9 * a) / (a + 0.5), eb = (0.85 * b) / (b + 0.4); o.push({ a, b, e: Math.min(0.97, ea + eb - ea * eb + boost * ea * eb), well: 'X' }); } return o; };
  const syn = H.single.synergy(cells(0.55), null), add = H.single.synergy(cells(0), null);
  assert.ok(syn.clear && syn.meanBliss > 0.05, JSON.stringify(syn.meanBliss)); assert.ok(!add.clear || Math.abs(add.meanBliss) < 0.02, String(add.meanBliss));
});
test('subset plate: cell cycle from markers, and the resistant arm is found', { timeout: 300000 }, async () => {
  const d = await H.demo.resistantDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary;
  assert.deepEqual(s.cycleMarkers, { edu: 'ch2', ph3: 'ch3' });
  for (const w of ['B02', 'C03', 'D04']) { const g = s.rows.find((r) => r.well === w); assert.ok(Math.abs(g.v.cc_S - d.truth[w].S) < 6, `${w} S ${g.v.cc_S} vs ${d.truth[w].S}`); assert.ok(Math.abs(g.v.cc_M - d.truth[w].M) < 3, `${w} M`); }
  const G = s.gateFor(s.primary), bit = (nm) => H.single.population(s.rows.filter((r) => r.info.compound.startsWith(nm)).flatMap((r) => s.pull(r, s.primary)), s.pool[s.primary], G);
  assert.ok(bit('Drug U').moved > 0.85, 'U ' + bit('Drug U').moved); assert.ok(bit('Drug P').moved < 0.8, 'P ' + bit('Drug P').moved);
});
test('combination plate: the planted interaction is reported', { timeout: 300000 }, async () => {
  const d = await H.demo.comboDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), c = st.summary.combo[0];
  assert.ok(c.clear && c.meanBliss > 0.04, JSON.stringify({ b: c.meanBliss, se: c.se }));
  assert.ok(st.summary.findings.some((f) => /more than additive/.test(f.text)));
});

test('organelle network: counts separate pieces and measures their length', () => {
  const w = 260, h = 160, img = new Float32Array(w * h).fill(100), cell = new Int32Array(w * h).fill(1);
  const draw = (x0, y0, len) => { for (let t = 0; t < len; t++) for (let dy = -1; dy <= 1; dy++) img[(y0 + dy) * w + x0 + t] += 900 * (dy ? 0.5 : 1); };
  for (let k = 0; k < 5; k++) draw(20, 20 + k * 25, 40); // five straight, well-separated filaments
  const m = H.organelle.mask(img, w, h, 1.2, 3, 1), net = H.organelle.network(m, cell, w, h, 1);
  assert.equal(net.count[1], 5); assert.ok(Math.abs(net.len[1] / 5 - 40) < 8, 'length ' + net.len[1] / 5);
  assert.ok(net.br[1] <= 2, 'spurious branch points ' + net.br[1]);
  const lys = new Uint8Array(w * h); for (let k = 0; k < 5; k++) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) lys[(20 + k * 25 + dy) * w + 30 + dx] = 1;
  const ov = H.organelle.overlap(lys, m, cell, 1); assert.ok(ov.both[1] / ov.inA[1] > 0.5, 'overlap ' + ov.both[1] / ov.inA[1]);
});

test('mitochondria plate: fragmentation, membrane potential and mitophagy', { timeout: 300000 }, async () => {
  const d = await H.demo.mitoDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary;
  assert.equal(st.recipe.organelle.channel, 'ch2'); assert.equal(st.recipe.organelle.partner, 'ch4');
  const by = (nm, k) => S.median(s.rows.filter((r) => r.info.compound === nm).map((r) => r.v[k]));
  assert.ok(by('Uncoupler', 'ch3|in_net') / by('DMSO', 'ch3|in_net') < 0.55, 'TMRM not reduced');
  assert.ok(by('Uncoupler', 'net_objlen') < 0.6 * by('DMSO', 'net_objlen'), 'not fragmented');
  assert.ok(by('Mitophagy inducer', 'net_enrich') > 3 * by('DMSO', 'net_enrich'), 'mitophagy missed');
  assert.ok(by('Fusion promoter', 'net_objlen') > 1.3 * by('DMSO', 'net_objlen'), 'longer networks not told apart from normal ones');
  assert.ok(Math.abs(by('DMSO', 'net_objlen') - 40) < 8, `piece length ${by('DMSO', 'net_objlen')} vs 40 drawn`);
});
test('Cell Painting plate: unknown compounds are matched to the right reference', { timeout: 300000 }, async () => {
  const d = await H.demo.paintDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary;
  assert.ok(s.mech && s.mech.length >= 10, 'no profile matching');
  const where = (nm) => s.rows.find((r) => r.info.compound === nm.trim()), right = s.mech.filter((m) => m.best.moa === (d.truth[(where(m.name) || {}).well] || {}).moa).length;
  assert.ok(right >= 8, `${right} of ${s.mech.length} matched`);
});

test('ADC plate: surface to internal over time, and delivery to the lysosome', { timeout: 600000 }, async () => {
  const d = await H.demo.adcDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary;
  assert.equal(st.recipe.traffic.channel, 'ch3'); assert.equal(st.recipe.traffic.partner, 'ch4');
  const at = (nm, t, k) => S.median(s.rows.filter((r) => r.info.compound + ' ' + r.info.conc === nm && r.t === t).map((r) => r.v[k]));
  const first = Math.min(...st.times), last = Math.max(...st.times);
  assert.ok(at('ADC 100', last, 'ch3|taken_in') - at('ADC 100', first, 'ch3|taken_in') > 25, 'no internalization');
  assert.ok(Math.abs(at('Control IgG null', last, 'ch3|taken_in') - at('Control IgG null', first, 'ch3|taken_in')) < 6, 'control moved');
  assert.ok(at('ADC 100', last, 'ch3|ves_delivered') > 25, 'nothing delivered to lysosomes');
  const k = Object.fromEntries((s.kinetics || []).map((q) => [q.name, q]));
  assert.ok(k['ADC 100 nM'].ok && k['ADC 10 nM'].ok && !k['Control IgG'].ok, 'kinetics fitted wrongly');
  assert.ok(k['ADC 100 nM'].halfTime < k['ADC 10 nM'].halfTime, 'dose does not speed uptake');
  assert.ok(Math.abs(k['ADC 100 nM'].halfTime - 1.12) < 0.6, `half-time ${k['ADC 100 nM'].halfTime}`);
});
test('live-cell plate: divisions and deaths per well', { timeout: 600000 }, async () => {
  const d = await H.demo.liveDataset(), st = await new H.agent.Agent({ pool }).run({ ...d }), s = st.summary;
  assert.ok(st.fate && st.fate.start > 100, 'no cells followed');
  const by = (nm, k) => S.median(s.rows.filter((r) => r.info.compound + ' ' + r.info.conc === nm).map((r) => r.v[k]));
  const truth = (nm, k) => S.median(s.rows.filter((r) => r.info.compound + ' ' + r.info.conc === nm).map((r) => (100 * d.truth[r.well][k]) / d.truth[r.well].cells));
  for (const nm of ['DMSO null', 'Cytotoxic 1', 'Cytotoxic 10']) {
    assert.ok(Math.abs(by(nm, 'fate_divided') - truth(nm, 'divisions')) < 10, `${nm} divisions ${by(nm, 'fate_divided')} vs ${truth(nm, 'divisions')}`);
    assert.ok(by(nm, 'fate_died') < truth(nm, 'deaths') + 10 && by(nm, 'fate_died') > 0.5 * truth(nm, 'deaths') - 5, `${nm} deaths ${by(nm, 'fate_died')} vs ${truth(nm, 'deaths')}`);
  }
  assert.ok(by('DMSO null', 'fate_divided') > 2 * by('Cytotoxic 10', 'fate_divided'), 'dose does not stop division');
});

test('workstation version: same answer from the command line', { timeout: 900000 }, async () => {
  const { execFile } = await import('node:child_process'), { promisify } = await import('node:util'), fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const run = promisify(execFile), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hci-cli-')), plate = path.join(dir, 'plate'), out = path.join(dir, 'out');
  const d = await H.demo.membraneDataset();
  for (const e of d.entries) { const p = path.join(plate, e.path); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, Buffer.from(e.data)); }
  const rows = ['well,role,compound,conc']; for (const [w, m] of Object.entries(d.plateMap)) rows.push([w, m.role, m.compound ?? '', m.conc ?? ''].join(','));
  await fs.writeFile(path.join(plate, 'platemap.csv'), rows.join('\n'));
  const names = Object.entries(d.channelNames).map(([k, v]) => `${k}=${v}`).join(',');
  const cli = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'hci.mjs');
  const { stdout } = await run(process.execPath, [cli, plate, '-q', d.goal, '--map', path.join(plate, 'platemap.csv'), '--channels', names, '-o', out, '--json', '--quiet', '-j', '2'], { maxBuffer: 1 << 24 });
  const got = JSON.parse(stdout);
  assert.ok(got.answer.length, 'no answer'); assert.equal(got.wells, Object.keys(d.plateMap).length);
  const ec = got.answer.map((a) => /EC50 ([\d.]+)/.exec(a)).find(Boolean);
  assert.ok(ec && Math.abs(+ec[1] - d.ec50) / d.ec50 < 0.5, `EC50 ${ec && ec[1]} vs planted ${d.ec50}`);
  // The same files through the engine directly must give the same table, every well and every readout.
  const entries = d.entries.map((e) => ({ path: e.path, data: e.data })), map = L.parsePlateMap(rows.join('\n'));
  const st = await new H.agent.Agent({ pool }).run({ entries, goal: d.goal, plateMap: map.map, concUnit: map.unit || '', channelNames: d.channelNames });
  assert.equal(await fs.readFile(path.join(out, 'wells.csv'), 'utf8'), H.report.wells(st), 'command line and engine disagree');
  for (const f of ['report.html', 'wells.csv', 'run.json']) assert.ok((await fs.stat(path.join(out, f))).size > 500, `${f} missing or tiny`);
  await fs.rm(dir, { recursive: true, force: true });
});

test('review queue: the blurred field is ranked first and marking it is recorded', { timeout: 300000 }, async () => {
  const d = await H.demo.dataset(), st = await new H.agent.Agent({ pool }).run({ ...d });
  assert.ok(st.review && st.review.length, 'no review queue');
  assert.match(st.review[0].key, /\|F06\|/, `first for review was ${st.review[0].key}`);
  assert.ok(st.review[0].why.join(' ').includes('focus'), st.review[0].why.join('; '));
  assert.ok(st.summary.findings.some((f) => /unchecked/.test(f.text)), 'no prompt to check them');
  for (const x of st.review) st.reviewed[x.key] = true;
  H.agent.summarise(st);
  assert.ok(st.summary.findings.some((f) => /checked all/.test(f.text)), 'marking them is not reported');
  const rec = JSON.parse(H.report.record(st));
  assert.equal(rec.reviewQueue.length, st.review.length);
  assert.ok(rec.reviewQueue.every((x) => x.checkedByEye), 'not written to the run file');
});

// A small stack blurred with full diffraction sums, not with the shapes deconv.js uses for confocal data.
function blurred(confocal) {
  const X = H.deconv, w = 64, d = 8, px = 0.16, dz = 0.5, na = 0.95, r = 14, src = [[2, 20, 20], [4, 20, 40], [5, 44, 30]], a = new Float32Array(w * w * d).fill(100);
  const P = Array.from({ length: d }, (_, k) => { const t = new Float32Array((r + 1) ** 2 * 2 + 2); for (let q = 0; q < t.length; q++) { const s = Math.sqrt(q) * px; if (q <= 2 * r * r) t[q] = X.point(s, k * dz, na, 1, 0.52) * (confocal ? X.point(s, k * dz, na, 1, 0.488) : 1); } return t; });
  for (const [z0, y0, x0] of src) for (let z = 0; z < d; z++) for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { const Y = y0 + y, X0 = x0 + x; if (Y >= 0 && X0 >= 0 && Y < w && X0 < w) a[(z * w + Y) * w + X0] += 1000 * P[Math.abs(z - z0)][x * x + y * y]; }
  return { a, w, d, src, b: X.blur({ na, ni: 1, em: 0.52, ex: 0.488, px, dz, confocal, planes: d }) };
}
test('deconvolution puts light back at its source and keeps the total', () => {
  for (const confocal of [true, false]) {
    const { a, w, d, src, b } = blurred(confocal), o = H.deconv.run(a, w, w, d, b, 15, 100), at = (v, [z, y, x]) => v[(z * w + y) * w + x] - 100, sum = (v) => v.reduce((s, x) => s + x - 100, 0);
    for (const p of src) assert.ok(at(o, p) > 1.5 * at(a, p), `${confocal ? 'confocal' : 'widefield'} source not sharper: ${at(a, p)} to ${at(o, p)}`);
    const off = [2, 20, 24]; assert.ok(at(o, off) <= at(a, off) + 1, 'light next to a source grew');
    if (confocal) assert.ok(Math.abs(sum(o) / sum(a) - 1) < 0.02, 'light not conserved'); assert.ok(o.every(Number.isFinite));
  }
});
test('deconvolution in tiles matches the whole image', () => {
  const R = H.demo.rng(3), w = 1100, h = 1100, d = 5, a = new Float32Array(w * h * d); for (let i = 0; i < a.length; i++) a[i] = 100 + (R() < 0.001 ? 2000 : 0) + 5 * R();
  const b = H.deconv.blur({ na: 0.8, ni: 1, em: 0.52, ex: 0.488, px: 0.15, dz: 0.5, confocal: true, planes: d }), o = H.deconv.run(a, w, h, d, b, 8, 100), u = H.deconv.restore(a, w, h, d, b, 8, 100);
  let m = 0; for (let i = 0; i < o.length; i++) m = Math.max(m, Math.abs(o[i] - u[i])); assert.ok(m < 2, `seam difference ${m}`);
});
test('deconvolution asks for missing optics, refuses coarse pixels, and leaves brightness alone', { timeout: 300000 }, async () => {
  const d = await H.demo.mitoDataset(), four = d.entries.filter((e) => /r0[23]c0[2-5]/.test(e.path)), go = (x) => new H.agent.Agent({ pool }).run({ ...d, entries: four, ...x });
  await assert.rejects(go({ deconv: { strength: 'auto' }, pixelSize: 0.15 }), /objective NA/);
  await assert.rejects(go({ deconv: { na: 1.2, medium: 'air', confocal: true }, pixelSize: 0.15 }), /not possible/);
  const coarse = await go({ deconv: { na: 0.8, confocal: true }, pixelSize: 1.3 }); assert.equal(coarse.recipe.deconv, undefined); assert.ok(coarse.trace.some((t) => /too coarse/.test(t.text)));
  const raw = await go({ pixelSize: 0.15 }), on = await go({ deconv: { na: 0.95, confocal: true }, pixelSize: 0.15 }), v = (s, k) => s.summary.rows.map((r) => r.v[k]);
  assert.deepEqual(H.deconv.uses(on.recipe).sort(), ['ch2', 'ch4']); assert.deepEqual(v(on, 'ch3|cell_mean'), v(raw, 'ch3|cell_mean')); assert.notDeepEqual(v(on, 'net_length'), v(raw, 'net_length'));
});
test('Harmony index gives the optics', () => {
  const x = `<Maps/><Image Version="1"><ChannelID>2</ChannelID><ChannelName>Alexa 488</ChannelName><AcquisitionType>NipkowConfocal</AcquisitionType><ObjectiveNA Unit="">1.1</ObjectiveNA><MainExcitationWavelength Unit="nm">488</MainExcitationWavelength><MainEmissionWavelength Unit="nm">522</MainEmissionWavelength></Image>`, o = L.parseHarmonyIndex(x).optics;
  assert.deepEqual(o, { na: 1.1, confocal: true, waves: { ch2: { ex: 488, em: 522 } } }); assert.equal(L.parseHarmonyIndex(x.replace('NipkowConfocal', 'NonConfocal')).optics.confocal, false);
});

test('the order files arrive in does not change any value', { timeout: 300000 }, async () => {
  const d = await H.demo.mitoDataset(), R = H.demo.rng(8), few = d.entries.filter((e) => /r0[23]c/.test(e.path)), run = (entries) => new H.agent.Agent({ pool }).run({ ...d, entries });
  const mixed = few.map((e) => [R(), e]).sort((a, b) => a[0] - b[0]).map((x) => x[1]), a = await run(few), b = await run(mixed), lines = async (x) => (typeof x === 'string' ? x : await x.text()).split('\r\n').sort();
  assert.deepEqual(await lines(H.report.wells(b)), await lines(H.report.wells(a))); assert.deepEqual(await lines(H.report.cells(b)), await lines(H.report.cells(a)));
});

test('damaged files are skipped, not fatal', { timeout: 300000 }, async () => {
  const d = await H.demo.dataset(), part = d.entries.filter((e) => /r0[2345]c0[2-9]/.test(e.path)), spoil = (re, data) => { const e = part.find((x) => re.test(x.path)); e.data = data; return e.path; };
  spoil(/r02c02.*ch2/, new Uint8Array(40).buffer); spoil(/r03c03.*ch1/, new Uint8Array(0).buffer); spoil(/r04c04.*ch3/, new TextEncoder().encode('not a tiff file at all').buffer);
  const st = await new H.agent.Agent({ pool }).run({ ...d, entries: part });
  assert.ok(st.summary.rows.length === new Set(part.map((e) => /r\d\dc\d\d/.exec(e.path)[0])).size - 3, `only ${st.summary.rows.length} wells survived`);
  assert.deepEqual(st.excluded, {}, 'damaged fields were recorded as excluded by the user');
  assert.ok(st.summary.findings.some((f) => /could not be read/.test(f.text) && ['B02', 'C03', 'D04'].every((w) => f.evidence.includes(w))), 'missing wells are not named in the findings');
  const said = st.trace.filter((t) => /could not be read/.test(t.text));
  assert.ok(said.length, 'damaged files were not reported');
  assert.ok(/too small|Not a TIFF/.test(said.map((t) => t.evidence).join(' ')), 'the reason was not given');
  for (const w of ['B02', 'C03', 'D04']) assert.ok(!st.summary.rows.some((r) => r.well === w && Number.isFinite(r.v[st.summary.primary])), `${w} reported a value from a damaged field`);
  assert.ok(st.summary.rows.some((r) => Number.isFinite(r.v[st.summary.primary])), 'no well produced a value');
});
test('every sampled field damaged gives one clear message', { timeout: 120000 }, async () => {
  const d = await H.demo.dataset(), part = d.entries.filter((e) => /r02c0[2-5]/.test(e.path)).map((e) => ({ ...e, data: new Uint8Array(40).buffer }));
  await assert.rejects(new H.agent.Agent({ pool }).run({ ...d, entries: part }), /could be read.*(too small|Not a TIFF)/s);
});

test('a blank plate says so instead of counting noise', { timeout: 120000 }, async () => {
  const R = H.demo.rng(4), entries = []; for (const w of ['B02', 'B03', 'B04', 'C02', 'C03', 'C04']) for (const c of [1, 2]) entries.push({ path: `P_${w}_s1_w${c}.tif`, data: H.demo.encode(Float32Array.from({ length: 256 * 256 }, () => Math.round(100 + 8 * R.n())), 256, 256) });
  await assert.rejects(new H.agent.Agent({ pool }).run({ entries, goal: 'How many cells?' }), /camera noise/);
});
test('well names are never read as channels or fields, and stains in names are', () => {
  const see = (names) => L.parse(names.map((path) => ({ path }))).planes.map((p) => [p.well, p.field, p.channel].join(' '));
  assert.deepEqual(see(['C05_w1.tif', 'C05_w2.tif', 'F03_w1.tif', 'F03_w2.tif']), ['C05 1 ch1', 'C05 1 ch2', 'F03 1 ch1', 'F03 1 ch2']);
  assert.deepEqual(see(['C02_dapi.tif', 'C02_gH2AX.tif']), ['C02 1 dapi', 'C02 1 gH2AX']); assert.deepEqual(see(['img_B02.png', 'img_B03.png']), ['B02 1 ch1', 'B03 1 ch1']);
});
test('with no channel named, foci are counted where there are foci', { timeout: 300000 }, async () => {
  const d = await H.demo.dataset(), st = await new H.agent.Agent({ pool }).run({ ...d, channelNames: {}, goal: 'How many foci per nucleus?' }); assert.equal(st.recipe.spots[0].channel, 'ch2');
});
