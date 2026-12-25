import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

const require = createRequire(import.meta.url);
for (const mod of ['tiff', 'imgio', 'layout', 'vision', 'stats', 'membrane', 'advanced', 'single', 'measure', 'agents', 'demo', 'model', 'report', 'charts']) {
  require(`../js/${mod}.js`);
}
const PP = globalThis.PP;
const L = PP.layout;
const V = PP.vision;
const S = PP.stats;

test('vendor filename parser recognizes major HCS instruments + plain well C05_w1.tif', () => {
  const parse1 = (p) => {
    const r = L.parse([{ path: p }]);
    const pl = r.planes[0];
    return [r.rule, pl.well, pl.field, pl.channel, pl.z, pl.t];
  };
  assert.deepEqual(parse1('Plate01/Images/r02c11f03p04-ch2sk5fk1fl1.tiff'), ['harmony', 'B11', 3, 'ch2', 4, 5]);
  assert.deepEqual(parse1('P/TimePoint_2/ZStep_3/Pl_B04_s6_w2A1B2C3D4.tif'), ['imagexpress', 'B04', 6, 'w2', 3, 2]);
  assert.deepEqual(parse1('AS_09_B02_T0001F004L01A01Z02C03.tif'), ['yokogawa', 'B02', 4, 'C03', 2, 1]);
  assert.deepEqual(parse1('MFGTMP_2026_C07f02d1.TIF'), ['cellinsight', 'C07', 3, 'd1', 1, 1]);
  assert.deepEqual(parse1('B - 2(fld 3 wv DAPI - DAPI).tif'), ['incell', 'B02', 3, 'DAPI', 1, 1]);
  assert.deepEqual(parse1('C05_w1.tif'), ['generic', 'C05', 1, 'w1', 1, 1]);
  assert.deepEqual(parse1('plate_D5_field2_z3_GFP.tif'), ['generic', 'D05', 2, 'GFP', 3, 1]);
});

test('Harmony Index.xml & OME-XML parse pixelSize, zStep, and NA', () => {
  const h = L.parseHarmonyIndex(
    '<Entry ChannelID="1"><ChannelName>Hoechst 33342</ChannelName><ImageResolutionX Unit="m">3.0E-07</ImageResolutionX><ObjectiveNA>0.8</ObjectiveNA></Entry>' +
    '<PositionZ Unit="m">0.0E+00</PositionZ><PositionZ Unit="m">6.0E-06</PositionZ><PositionZ Unit="m">1.2E-05</PositionZ>'
  );
  assert.equal(h.names.ch1, 'Hoechst 33342');
  assert.ok(Math.abs(h.pixelSize - 0.3) < 1e-6);
  assert.ok(Math.abs(h.zStep - 6.0) < 1e-3);
  assert.equal(h.na, 0.8);

  const ome = PP.tiff.parseOMEXML('<OME><Image><Pixels SizeC="3" SizeZ="5" SizeT="1" DimensionOrder="XYZCT" PhysicalSizeX="0.325" PhysicalSizeXUnit="µm" PhysicalSizeZ="4.5" PhysicalSizeZUnit="µm"><Channel Name="DAPI"/></Pixels></Image></OME>');
  assert.equal(ome.sizeZ, 5);
  assert.ok(Math.abs(ome.zStep - 4.5) < 1e-6);
});

test('plate map parses controls, combination drug2, and Cell Painting MoA', () => {
  const pm = L.parsePlateMap('Well,Compound,Conc (µM),Compound2,Conc2,Role,MoA\nA1,DMSO,,,,, \nB02,PARPi,0.5,ATRi,1.0,,\nC03,Etop,10,,,pos,DNA Damage');
  assert.equal(pm.map.A01.role, 'neg');
  assert.equal(pm.map.B02.compound2, 'ATRi');
  assert.equal(pm.map.B02.conc2, 1.0);
  assert.equal(pm.map.C03.moa, 'DNA Damage');
  assert.equal(pm.concUnit, 'µM');
});

test('PNG & 16-bit TIFF round-trips preserve exact intensities', async () => {
  const w = 16, h = 12;
  const src = new Float32Array(w * h);
  for (let i = 0; i < src.length; i++) src[i] = (i * 19) % 255;
  const tiffBytes = PP.tiff.encode16(src, w, h);
  const tBuf = tiffBytes.buffer.slice(tiffBytes.byteOffset, tiffBytes.byteOffset + tiffBytes.byteLength);
  const decT = await PP.imgio.decodeImage(tBuf, 'test.tif');
  for (let i = 0; i < src.length; i++) assert.equal(decT.data[i], src[i]);

  const pngBytes = PP.imgio.encodePNG8(src, w, h);
  const pBuf = pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength);
  const decP = await PP.imgio.decodeImage(pBuf, 'test.png');
  for (let i = 0; i < src.length; i++) assert.equal(decP.data[i], src[i]);
});

test('Active learning optimizes segmentation from user-marked missed & false-positive points', () => {
  const w = 96, h = 96;
  const img = new Float32Array(w * h).fill(200);
  // Draw 4 bright cells + 2 dimmer valid cells + 1 dim noise artifact
  const addDisc = (cx, cy, r, amp) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d < r) img[y * w + x] += amp * (1 - (d / r) ** 2 * 0.4);
    }
  };
  addDisc(20, 20, 7, 3200); addDisc(50, 20, 7, 3100); addDisc(20, 50, 7, 3000); addDisc(50, 50, 7, 3200);
  addDisc(78, 24, 7, 1100); addDisc(78, 60, 7, 1150);
  const learned = V.learnFromCorrections(img, w, h, { method: 'otsu', scale: 1.8, split: 1.0, diam: 14 }, {
    missed: [{ x: 78, y: 24 }, { x: 78, y: 60 }],
    falsePos: [{ x: 5, y: 5 }]
  });
  assert.ok(learned && learned.after.hitMissed === 2, 'learned config captures missed dim cells');
  assert.ok(learned.after.objective >= learned.before.objective);
});

test('Reliability: blank plate rejected, damaged file skipped, shuffled files match exactly', async () => {
  // 1. Blank plate rejection
  const blank = new Float32Array(64 * 64).fill(200);
  const blankEntries = ['A01', 'A02', 'A03'].map((w, i) => ({
    path: `Blank/r01c0${i + 1}f01p01-ch1sk1.tiff`,
    data: PP.tiff.encode16(blank, 64, 64)
  }));
  await assert.rejects(() => new PP.agents.Orchestrator().run({ entries: blankEntries, goal: 'count cells' }), /blank/i);

  // 2. Shuffled file order invariance + damaged file skipping on membrane demo (12w)
  const mem = await PP.demo.dataset('membrane');
  const st1 = await new PP.agents.Orchestrator().run({ entries: mem.entries, goal: mem.goal, plateMap: mem.plateMap, concUnit: mem.concUnit, channelNames: mem.channelNames });
  const shuffled = mem.entries.slice().reverse();
  const st2 = await new PP.agents.Orchestrator().run({ entries: shuffled, goal: mem.goal, plateMap: mem.plateMap, concUnit: mem.concUnit, channelNames: mem.channelNames });
  assert.deepEqual(
    st1.summary.rows.map((r) => [r.well, r.v.count, r.v['mem|ratio']]),
    st2.summary.rows.map((r) => [r.well, r.v.count, r.v['mem|ratio']]),
    'shuffled browser file list yields identical channel readouts'
  );

  // 3. Corrupt one file — plate still completes and flags damaged well!
  const damagedEntries = mem.entries.map((e, i) => (i === mem.entries.length - 1 ? { path: e.path, data: new Uint8Array([0, 1, 2, 3]) } : e));
  const stDam = await new PP.agents.Orchestrator().run({ entries: damagedEntries, goal: mem.goal, plateMap: mem.plateMap, concUnit: mem.concUnit, channelNames: mem.channelNames });
  assert.ok(stDam.qcStats.damagedN >= 1, 'damaged file skipped and counted in QC');
  assert.ok(stDam.summary.rows.filter((r) => r.used.length).length === 11, 'other 11 wells still measured cleanly');
});

test('DDR 60-well benchmark: multi-part headline, blur QC, toxic confounder, EC50, and locked recipe', async () => {
  const d = await PP.demo.dataset('ddr');
  const st = await new PP.agents.Orchestrator().run({
    entries: d.entries, goal: d.goal, plateMap: d.plateMap, concUnit: d.concUnit, channelNames: d.channelNames
  });
  const s = st.summary;
  assert.ok(s.subAnswers.length >= 2, 'two-part question answered in multiple sub-clauses');
  assert.ok(s.headline.includes('—'), 'headline covers both parts of the question');
  assert.ok(st.qc[st.fields.find((f) => f.well === 'F06').key].fail, 'blurred well F06 auto-excluded');
  assert.ok(st.reviewQueue.length >= 1, 'doubtful fields populated in review queue');
  assert.ok(s.zMetrics[s.primary].zPrime > 0.7, `Z'=${s.zMetrics[s.primary].zPrime}`);
  const active = s.fits.find((f) => f.compound.includes('PP-104'));
  assert.ok(active && active.ok && Math.abs(active.ec50 / d.ec50 - 1) < 0.25, `EC50=${active && active.ec50}`);
  assert.ok(s.confoundedHits.length >= 1, 'toxic confounder flagged');
});

test('All specialized domains: membrane, 3D spheroid, brightfield organoid, cell cycle, synergy, mito/mitophagy, Cell Painting, ADC kinetics, live-cell fate', async () => {
  // Dim CellBrite Membrane
  const mem = await PP.demo.dataset('membrane');
  const stMem = await new PP.agents.Orchestrator().run({ entries: mem.entries, goal: mem.goal, plateMap: mem.plateMap, channelNames: mem.channelNames });
  assert.equal(stMem.recipe.useMembrane, true);
  assert.equal(stMem.summary.primary, 'mem|ratio');

  // 3D Spheroid
  const sph = await PP.demo.dataset('spheroid');
  const stSph = await new PP.agents.Orchestrator().run({ entries: sph.entries, goal: sph.goal, plateMap: sph.plateMap, channelNames: sph.channelNames });
  assert.equal(stSph.recipe.mode, '3d');
  assert.equal(stSph.zStep, 6.0, 'reads zStep directly from OME-XML');
  const poor = stSph.summary.evalRows.find((r) => r.well === 'A01').v['sph|halfPenDepthUm'];
  const deep = stSph.summary.evalRows.find((r) => r.well === 'B04').v['sph|halfPenDepthUm'];
  assert.ok(deep > poor, `deep penetration (${deep}) > poor (${poor})`);

  // Brightfield Organoid Growth
  const org = await PP.demo.dataset('organoid');
  const stOrg = await new PP.agents.Orchestrator().run({ entries: org.entries, goal: org.goal, plateMap: org.plateMap, channelNames: org.channelNames });
  assert.equal(stOrg.recipe.mode, 'brightfield');
  assert.ok(stOrg.summary.organoidGrowth.length === 8);
  const vehGrow = stOrg.summary.organoidGrowth.find((g) => g.well === 'A01').fold;
  const drugGrow = stOrg.summary.organoidGrowth.find((g) => g.well === 'B04').fold;
  assert.ok(vehGrow > drugGrow, `vehicle organoid growth (${vehGrow}x) > drug (${drugGrow}x)`);

  // 4-Phase Cell Cycle + Responders
  const cc = await PP.demo.dataset('cellcycle');
  const stCC = await new PP.agents.Orchestrator().run({ entries: cc.entries, goal: cc.goal, plateMap: cc.plateMap, channelNames: cc.channelNames });
  assert.ok(stCC.summary.cellCycle && stCC.summary.responders);

  // Bliss/HSA Synergy
  const syn = await PP.demo.dataset('synergy');
  const stSyn = await new PP.agents.Orchestrator().run({ entries: syn.entries, goal: syn.goal, plateMap: syn.plateMap, channelNames: syn.channelNames });
  assert.ok(stSyn.summary.synergy && stSyn.summary.synergy.meanBliss > 0.05, `Bliss=${stSyn.summary.synergy && stSyn.summary.synergy.meanBliss}`);

  // Mitochondrial Network & Mitophagy (with optional RL deconvolution!)
  const mito = await PP.demo.dataset('mito');
  const stMito = await new PP.agents.Orchestrator().run({ entries: mito.entries, goal: mito.goal, plateMap: mito.plateMap, channelNames: mito.channelNames, deconv: { strength: 'light' } });
  const ind = stMito.summary.evalRows.find((r) => r.info.compound.includes('Mitophagy')).v['orgNet|mitophagyEnrichment'];
  const ctrl = stMito.summary.evalRows.find((r) => r.info.compound.includes('Normal')).v['orgNet|mitophagyEnrichment'];
  assert.ok(ind > ctrl, `mitophagy enrichment (${ind}x) > normal (${ctrl}x)`);

  // Cell Painting MoA Matching
  const cp = await PP.demo.dataset('painting');
  const stCP = await new PP.agents.Orchestrator().run({ entries: cp.entries, goal: cp.goal, plateMap: cp.plateMap, channelNames: cp.channelNames });
  assert.ok(stCP.summary.cellPainting && stCP.summary.cellPainting.matches.length === 3);

  // ADC Uptake Kinetics
  const adc = await PP.demo.dataset('adc');
  const stADC = await new PP.agents.Orchestrator().run({ entries: adc.entries, goal: adc.goal, plateMap: adc.plateMap, channelNames: adc.channelNames });
  assert.ok(stADC.summary.uptakeKinetics.some((k) => k.ok), 'fitted exponential ADC uptake kinetics');

  // Live-Cell Fate Tracking
  const fate = await PP.demo.dataset('fate');
  const stFate = await new PP.agents.Orchestrator().run({ entries: fate.entries, goal: fate.goal, plateMap: fate.plateMap, channelNames: fate.channelNames });
  assert.ok(stFate.summary.fate.length === 9);
});

test('Workstation CLI reads PNG files natively AND reloads saved Recipe JSON reproducibly', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'phenopilot-cli-'));
  const imgDir = path.join(tmp, 'plate_png');
  const out1 = path.join(tmp, 'out1');
  const out2 = path.join(tmp, 'out2');
  await fs.mkdir(imgDir, { recursive: true });

  // Synthesize a 4-well PNG plate (plain well naming C01_w1.png..C04_w1.png)
  const w = 96, h = 96;
  for (let c = 1; c <= 4; c++) {
    const arr = new Float32Array(w * h).fill(15);
    for (let k = 0; k < 6 + c * 2; k++) {
      const cx = 14 + (k % 4) * 20, cy = 14 + Math.floor(k / 4) * 20;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - cx, y - cy) < 6) arr[y * w + x] = 220;
    }
    await fs.writeFile(path.join(imgDir, `C0${c}_w1.png`), PP.imgio.encodePNG8(arr, w, h));
  }

  const cli = path.resolve('bin/phenopilot.mjs');
  execFileSync('node', [cli, imgDir, '--ask', 'Count nuclei per well', '--out', out1, '--quiet'], { stdio: 'pipe' });
  const csv1 = await fs.readFile(path.join(out1, 'phenopilot-wells.csv'), 'utf8');
  const recPath = path.join(out1, 'phenopilot-recipe.json');
  const xlsxBuf = await fs.readFile(path.join(out1, 'phenopilot-results.xlsx'));
  assert.equal(xlsxBuf[0], 0x50); assert.equal(xlsxBuf[1], 0x4b);

  // Re-run workstation CLI with --recipe saved JSON!
  execFileSync('node', [cli, imgDir, '--ask', 'Count nuclei per well', '--recipe', recPath, '--out', out2, '--quiet'], { stdio: 'pipe' });
  const csv2 = await fs.readFile(path.join(out2, 'phenopilot-wells.csv'), 'utf8');
  assert.equal(csv1, csv2, 'workstation CLI reproduces exact results from saved --recipe JSON on PNG plate');
  await fs.rm(tmp, { recursive: true, force: true });
});
