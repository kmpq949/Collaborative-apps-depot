import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
for (const mod of ['tiff', 'layout', 'vision', 'measure', 'stats', 'agents', 'demo', 'model', 'report', 'charts']) {
  require(`../js/${mod}.js`);
}
const PP = globalThis.PP;
const L = PP.layout;
const V = PP.vision;
const S = PP.stats;

test('vendor filename parser recognizes major HCS instruments', () => {
  const parse1 = (path) => {
    const r = L.parse([{ path }]);
    const p = r.planes[0];
    return [r.rule, p.well, p.field, p.channel, p.z, p.t];
  };
  assert.deepEqual(parse1('Plate01/Images/r02c11f03p04-ch2sk5fk1fl1.tiff'), ['harmony', 'B11', 3, 'ch2', 4, 5]);
  assert.deepEqual(parse1('P/TimePoint_2/ZStep_3/Pl_B04_s6_w2A1B2C3D4.tif'), ['imagexpress', 'B04', 6, 'w2', 3, 2]);
  assert.deepEqual(parse1('AS_09_B02_T0001F004L01A01Z02C03.tif'), ['yokogawa', 'B02', 4, 'C03', 2, 1]);
  assert.deepEqual(parse1('MFGTMP_2026_C07f02d1.TIF'), ['cellinsight', 'C07', 3, 'd1', 1, 1]);
  assert.deepEqual(parse1('B - 2(fld 3 wv DAPI - DAPI).tif'), ['incell', 'B02', 3, 'DAPI', 1, 1]);
  assert.deepEqual(parse1('plate_D5_field2_z3_GFP.tif'), ['generic', 'D05', 2, 'GFP', 3, 1]);
});

test('Harmony Index.xml and OME-XML metadata parsing', () => {
  const h = L.parseHarmonyIndex('<Entry ChannelID="1"><ChannelName>Hoechst 33342</ChannelName><ImageResolutionX Unit="m">3.0E-07</ImageResolutionX></Entry>');
  assert.equal(h.names.ch1, 'Hoechst 33342');
  assert.ok(Math.abs(h.pixelSize - 0.3) < 1e-6);

  const ome = PP.tiff.parseOMEXML('<OME><Image><Pixels SizeC="3" SizeZ="2" SizeT="1" DimensionOrder="XYZCT" PhysicalSizeX="0.325" PhysicalSizeXUnit="µm"><Channel Name="DAPI" Fluor="Hoechst"/><Channel Name="GFP"/></Pixels></Image></OME>');
  assert.equal(ome.sizeC, 3);
  assert.equal(ome.sizeZ, 2);
  assert.equal(ome.names[0], 'DAPI');
  assert.ok(Math.abs(ome.pixelSize - 0.325) < 1e-6);
});

test('plate map CSV parser and well list expansion', () => {
  const pm = L.parsePlateMap('Well,Compound,Conc (µM),Role\nA1,DMSO,,\nB02,"Drug, A",1.5,\nC03,Etop,10,pos\nBADROW,,,');
  assert.equal(pm.map.A01.role, 'neg');
  assert.deepEqual(pm.map.B02, { compound: 'Drug, A', conc: 1.5, role: 'sample' });
  assert.equal(pm.map.C03.role, 'pos');
  assert.equal(pm.concUnit, 'µM');
  assert.equal(pm.bad.length, 1);
  assert.deepEqual(L.parseWellList('A1-B2, h12'), ['A01', 'A02', 'B01', 'B02', 'H12']);
  assert.throws(() => L.parseWellList('A1-Q9'));
});

test('16-bit TIFF round-trip preserves exact pixel values', async () => {
  const w = 16, h = 12;
  const src = new Float32Array(w * h);
  for (let i = 0; i < src.length; i++) src[i] = (i * 137) % 65535;
  const encoded = PP.tiff.encode16(src, w, h);
  const buf = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  const info = PP.tiff.inspect(buf);
  assert.equal(info.width, w);
  assert.equal(info.height, h);
  assert.equal(info.bits, 16);
  const dec = await PP.tiff.readPage(buf, 0, 0);
  for (let i = 0; i < src.length; i++) assert.equal(dec.data[i], src[i]);
});

test('exact EDT, focus metric, and shape descriptors', () => {
  const w = 24, h = 20, m = new Uint8Array(w * h).fill(1);
  m[4 * w + 6] = 0;
  const d = V.edt(m, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    assert.ok(Math.abs(d[y * w + x] - Math.hypot(x - 6, y - 4)) < 1e-4);
  }
  const disc = new Int32Array(64 * 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (Math.hypot(x - 32, y - 32) < 16) disc[y * 64 + x] = 1;
  const sh = V.shapes(disc, 64, 64, 1);
  assert.ok(sh.solidity[1] > 0.9);
  assert.ok(sh.circ[1] > 0.85);
  assert.ok(sh.ecc[1] < 0.1);
  const sharp = Float32Array.from(disc, (v) => v * 1000);
  const blurred = V.gaussian(sharp, 64, 64, 4.0);
  assert.ok(V.focusScore(sharp, 64, 64).score > V.focusScore(blurred, 64, 64).score * 2);
});

test('statistics: Z-prime, SSMD, BH-FDR, edge effect, and 4PL EC50 with honest refusal', () => {
  assert.ok(Math.abs(S.zPrime([99, 100, 101], [-1, 0, 1]) - 0.94) < 1e-6);
  assert.ok(S.ssmd([100, 101, 99], [0, 1, -1]) > 50);
  const q = S.bhFDR([0.001, 0.01, 0.2, 0.8]);
  assert.ok(q[0] <= q[1] && q[1] <= q[2] && q[2] <= q[3]);
  const ee = S.edgeEffectTest([10, 11, 10.5, 11.2, 10.8], [5, 5.1, 4.9, 5.2, 5.0]);
  assert.equal(ee.flagged, true);

  const concs = [0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10];
  const truth = (x) => 1 + 7 / (1 + Math.pow(0.25 / x, 1.3));
  const fit = S.fit4PL(concs, concs.map(truth), 30);
  assert.ok(fit.ok, 'should fit valid curve');
  assert.ok(Math.abs(fit.ec50 / 0.25 - 1) < 0.05, `EC50=${fit.ec50}`);
  assert.equal(S.fit4PL(concs, concs.map(() => 1.2), 0).ok, false, 'flat curve refused');
  assert.equal(S.fit4PL([1, 2, 3], [1, 2, 3], 0).ok, false, '<5 doses refused');
});

test('offline exporters neutralize formulas and build valid OOXML ZIP (.xlsx)', () => {
  assert.equal(PP.report.csvCell('=CMD|"/c calc"!A0'), `"'=CMD|""/c calc""!A0"`);
  assert.equal(PP.report.csvCell(-4.2), '-4.2');
  const xlsx = PP.report.buildXLSX([{ name: 'Results', rows: [['Well', 'Score'], ['A01', 12.3]] }]);
  assert.equal(xlsx[0], 0x50); // 'P'
  assert.equal(xlsx[1], 0x4b); // 'K'
  assert.ok(xlsx.length > 500);
});

test('end-to-end 6-agent pipeline on DDR demo recovers truth, flags blur & toxic confounder, and reproduces locked recipe', async () => {
  const d = await PP.demo.dataset('ddr');
  const orch = new PP.agents.Orchestrator();
  const st = await orch.run({
    entries: d.entries,
    goal: d.goal,
    plateMap: d.plateMap,
    concUnit: d.concUnit,
    channelNames: d.channelNames
  });
  const s = st.summary;
  assert.equal(st.recipe.segChannel, 'ch1');
  assert.equal(s.primary, 'ch2|spots');
  assert.ok(st.qc[st.fields.find((f) => f.well === 'F06').key].fail, 'blurred well F06 auto-excluded');
  assert.ok(s.zMetrics[s.primary].zPrime > 0.35, `Z'=${s.zMetrics[s.primary].zPrime}`);
  const active = s.fits.find((f) => f.compound.includes('PP-104'));
  const inactive = s.fits.find((f) => f.compound.includes('PP-208'));
  assert.ok(active && active.ok && Math.abs(active.ec50 / d.ec50 - 1) < 0.35, `active EC50=${active && active.ec50}`);
  assert.ok(inactive && !inactive.ok, 'inactive compound honestly refused');
  assert.ok(s.confoundedHits.length >= 1, 'toxic confounder Stauro-X flagged by Critic');
  assert.ok(st.tournament.length >= 8, 'segmentation tournament executed');
  assert.ok(s.pca && s.pca.coords.length > 20, 'PCA computed');

  // Verify privacy-safe model digest strips paths
  const digest = PP.model.digest(st);
  assert.ok(!digest.includes('Demo_DDR_Plate'));

  // Verify locked recipe reproducibility
  const saved = JSON.parse(PP.report.recipeJSON(st));
  const st2 = await new PP.agents.Orchestrator().run({
    entries: d.entries, goal: d.goal, plateMap: d.plateMap, concUnit: d.concUnit, channelNames: d.channelNames, recipe: saved.recipe
  });
  assert.deepEqual(st2.summary.rows.map((r) => r.v.count), s.rows.map((r) => r.v.count));

  // Verify XLSX + HTML report generation
  assert.ok(PP.report.workbookXLSX(st).length > 1000);
  const html = PP.report.htmlReport(st, [{ title: 'Plate', html: PP.charts.plateSVG(st, s.primary) }]);
  assert.ok(html.includes('PhenoPilot HCI'));
});

test('end-to-end NF-kB translocation & ADC colocalization demos', async () => {
  const nf = await PP.demo.dataset('nfkb');
  const stN = await new PP.agents.Orchestrator().run({
    entries: nf.entries, goal: nf.goal, plateMap: nf.plateMap, concUnit: nf.concUnit, channelNames: nf.channelNames
  });
  assert.equal(stN.summary.primary, 'w2|ncRatio');
  const tnf = stN.summary.fits.find((f) => f.compound === 'TNFα');
  assert.ok(tnf && tnf.ok, `NF-kB EC50 fit: ${tnf && tnf.reason}`);

  const adc = await PP.demo.dataset('adc');
  const stA = await new PP.agents.Orchestrator().run({
    entries: adc.entries, goal: adc.goal, plateMap: adc.plateMap, concUnit: adc.concUnit, channelNames: adc.channelNames
  });
  assert.ok(stA.summary.readouts.some((r) => r.id.startsWith('coloc|')), 'colocalization readouts computed');
  assert.ok(stA.wells.length === 16);
});
