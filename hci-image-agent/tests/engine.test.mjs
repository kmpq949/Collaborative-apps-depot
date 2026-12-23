import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const f of ['tiff', 'layout', 'vision', 'membrane', 'stats', 'illum', 'brightfield', 'volume', 'measure', 'agent', 'demo', 'model', 'report']) require(`../js/${f}.js`);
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
  assert.equal(m.map.A01.role, 'neg'); assert.deepEqual(m.map.B02, { compound: 'X, y', conc: 30, role: 'sample' });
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
    ['Which wells lose HER2 intensity?', 'intensity'], ['Trace closed-loop membranes from dim CellBrite', 'membrane'], ['Does the antibody cause HER2 internalization?', 'membrane'], ['Do LAMP1 and HER2 colocalize?', 'coloc'], ['Which wells have an unusual phenotype compared with DMSO?', 'phenotype'], ['Do treated spheroids change in size?', 'size']])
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
