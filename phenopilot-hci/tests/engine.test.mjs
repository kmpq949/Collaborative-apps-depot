import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

const require = createRequire(import.meta.url);
for (const mod of [
  'tiff', 'imgio', 'zarr', 'layout', 'vision', 'stats', 'optics', 'membrane',
  'classifier', 'advanced', 'spatial3d', 'single', 'autonomy', 'concordance',
  'measure', 'agents', 'demo', 'model', 'report', 'charts'
]) {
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
  execFileSync('node', [cli, imgDir, '--ask', 'Count nuclei per well', '--custom', 'LargeNuclei=area > 30', '--out', out1, '--quiet'], { stdio: 'pipe' });
  const csv1 = await fs.readFile(path.join(out1, 'phenopilot-wells.csv'), 'utf8');
  const recPath = path.join(out1, 'phenopilot-recipe.json');
  const recJson = JSON.parse(await fs.readFile(recPath, 'utf8'));
  assert.ok(recJson.audit && /^[0-9a-f]{64}$/.test(recJson.audit.datasetSha256), 'CLI outputs 64-char SHA-256 audit hash');
  assert.ok(csv1.includes('LargeNuclei'), 'CLI evaluates --custom metric into wells CSV');
  const pzfx = await fs.readFile(path.join(out1, 'phenopilot-prism.pzfx'), 'utf8');
  assert.ok(pzfx.includes('<GraphPadPrismFile'), 'CLI writes GraphPad Prism .pzfx');
  const xlsxBuf = await fs.readFile(path.join(out1, 'phenopilot-results.xlsx'));
  assert.equal(xlsxBuf[0], 0x50); assert.equal(xlsxBuf[1], 0x4b);

  // Re-run workstation CLI with --recipe saved JSON!
  execFileSync('node', [cli, imgDir, '--ask', 'Count nuclei per well', '--custom', 'LargeNuclei=area > 30', '--recipe', recPath, '--out', out2, '--quiet'], { stdio: 'pipe' });
  const csv2 = await fs.readFile(path.join(out2, 'phenopilot-wells.csv'), 'utf8');
  assert.equal(csv1, csv2, 'workstation CLI reproduces exact results from saved --recipe JSON on PNG plate');
  await fs.rm(tmp, { recursive: true, force: true });
});

test('v4.0 OME-Zarr (NGFF v0.4) multiscale reader, CLI .zarr intake & optical restoration (shift, unmix, 3D RL, photobleaching)', async () => {
  const w = 48, h = 48;
  const p0 = new Float32Array(w * h).fill(200);
  const p1 = new Float32Array(w * h).fill(180);
  for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) {
    p0[y * w + x] = 3600;
    p1[y * w + x] = 1900;
  }
  const store = PP.zarr.createMemoryZarr([[p0], [p1]], w, h, { pixelSize: 0.325, zStep: 2.0, channelNames: ['Hoechst', 'GFP'] });
  const z = await PP.zarr.openZarr(store);
  assert.equal(z.entries.length, 2);
  assert.ok(Math.abs(z.pixelSize - 0.325) < 1e-6);
  const dec0 = await PP.imgio.decodeImage(z.entries[0].data.buffer.slice(z.entries[0].data.byteOffset, z.entries[0].data.byteOffset + z.entries[0].data.byteLength), z.entries[0].path);
  assert.equal(dec0.data[20 * w + 20], 3600);

  // Materialize OME-Zarr store to disk and verify Workstation CLI reads .zarr natively!
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'phenopilot-zarr-'));
  const zDir = path.join(tmp, 'sample.zarr');
  const zOut = path.join(tmp, 'out');
  for (const [rel, val] of store.files.entries()) {
    const dest = path.join(zDir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, val);
  }
  const cli = path.resolve('bin/phenopilot.mjs');
  execFileSync('node', [cli, zDir, '--ask', 'Count nuclei', '--out', zOut, '--quiet'], { stdio: 'pipe' });
  const zRec = JSON.parse(await fs.readFile(path.join(zOut, 'phenopilot-recipe.json'), 'utf8'));
  assert.equal(zRec.channels.length, 2, 'CLI read both OME-Zarr channels');
  await fs.rm(tmp, { recursive: true, force: true });

  // Chromatic shift recovery (<0.45px error)
  const shifted = PP.optics.shiftImage(p0, w, h, 2.0, -1.0);
  const est = PP.optics.estimateShift(p0, shifted, w, h, 5);
  assert.ok(Math.abs(est.dx - (-2.0)) < 0.45 && Math.abs(est.dy - 1.0) < 0.45, `shift est dx=${est.dx}, dy=${est.dy}`);

  // Spectral unmixing removes 25% crosstalk
  const bleed = new Float32Array(w * h);
  for (let i = 0; i < bleed.length; i++) bleed[i] = 120 + 0.25 * p0[i];
  const unmixed = PP.optics.unmixChannels({ ch1: p0, ch2: bleed }, ['ch1', 'ch2'], [[1, 0], [0.25, 1]]);
  assert.ok(unmixed.ch2[20 * w + 20] < 200, `unmixed bleed=${unmixed.ch2[20 * w + 20]}`);

  // 3D RL deconvolution + photobleaching check
  const stack = [0, 1, 2, 3, 4].map((zi) => {
    const sl = new Float32Array(24 * 24).fill(100);
    for (let y = 9; y <= 14; y++) for (let x = 9; x <= 14; x++) {
      sl[y * 24 + x] += 3000 * Math.exp(-((zi - 2) ** 2) / 1.5);
    }
    return sl;
  });
  const dec3d = PP.optics.deconvolve3DRL(stack, 24, 24, { strength: 'light', pixelSize: 0.5, zStep: 1.5 });
  assert.equal(dec3d.slices.length, 5);
  const pb = PP.optics.estimatePhotobleaching([1000, 820, 672, 551, 452]);
  assert.ok(pb.detected && pb.totalDropPct > 45 && pb.gains[4] > 2.0, `photobleaching=${JSON.stringify(pb)}`);
});

test('v4.0 Brushstroke Random Forest pixel classifier, denoiser & promptable segmentation', () => {
  const w = 64, h = 64;
  const img = new Float32Array(w * h).fill(200);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (Math.hypot(x - 20, y - 24) < 8 || Math.hypot(x - 44, y - 40) < 8) img[y * w + x] = 3800;
  }
  const dn = PP.classifier.denoiseLowPhoton(img, w, h);
  assert.equal(dn.data.length, w * h);

  const bank = PP.classifier.extractFeatureBank(img, w, h);
  assert.equal(bank.features.length, 10);
  const strokes = [
    { x: 20, y: 24, cls: 1, radius: 4 },
    { x: 44, y: 40, cls: 1, radius: 4 },
    { x: 5, y: 5, cls: 0, radius: 4 },
    { x: 58, y: 8, cls: 0, radius: 4 },
    { x: 8, y: 58, cls: 0, radius: 4 }
  ];
  const rf = PP.classifier.trainRandomForest(bank, strokes, { nTrees: 10, maxDepth: 4 });
  assert.ok(rf.oobAccuracy >= 0.85, `RF OOB accuracy=${rf.oobAccuracy}`);
  const pred = PP.classifier.predictRandomForest(bank, rf, 1, 0.5);
  assert.equal(pred.count, 2, 'RF segments both painted objects cleanly');

  const pr = PP.classifier.segmentFromPrompts(img, w, h, [{ x: 20, y: 24, pos: true }]);
  assert.ok(pr.area > 80 && pr.area < 400, `prompt mask area=${pr.area}`);
});

test('v4.0 Advanced microscopy demos: Neurite/Sholl, Spatial Tissue, Super-Res FRC/DBSCAN, Functional FRAP/Ca2+', async () => {
  // 11. Neurite Outgrowth & Sholl
  const neur = await PP.demo.dataset('neurite');
  const stNeur = await new PP.agents.Orchestrator().run({ entries: neur.entries, goal: neur.goal, plateMap: neur.plateMap, channelNames: neur.channelNames });
  const bdnf = stNeur.summary.evalRows.find((r) => r.info.compound.includes('BDNF')).v['neur|lengthPerNeuronUm'];
  const rot = stNeur.summary.evalRows.find((r) => r.info.compound.includes('Rotenone')).v['neur|lengthPerNeuronUm'];
  assert.ok(bdnf > rot, `BDNF neurite length (${bdnf}) > Rotenone (${rot})`);

  // 12. Multiplexed Tissue Spatial Biology
  const spat = await PP.demo.dataset('spatial');
  const stSpat = await new PP.agents.Orchestrator().run({ entries: spat.entries, goal: spat.goal, plateMap: spat.plateMap, channelNames: spat.channelNames });
  const tceDist = stSpat.summary.evalRows.find((r) => r.info.compound.includes('Bispecific')).v['spat|immuneToTumorDistPx'];
  const excDist = stSpat.summary.evalRows.find((r) => r.info.compound.includes('Excluded')).v['spat|immuneToTumorDistPx'];
  assert.ok(tceDist < excDist, `infiltrated immune->tumor dist (${tceDist}) < excluded (${excDist})`);

  // 13. Super-Resolution FRC Resolution QC & DBSCAN Nanoclusters
  const sr = await PP.demo.dataset('superres');
  const stSR = await new PP.agents.Orchestrator().run({ entries: sr.entries, goal: sr.goal, plateMap: sr.plateMap, channelNames: sr.channelNames });
  const sharpRes = stSR.summary.evalRows.find((r) => r.info.compound.includes('Sharp')).v['sr|resolutionNm'];
  const blurRes = stSR.summary.evalRows.find((r) => r.info.compound.includes('Blurred')).v['sr|resolutionNm'];
  assert.ok(sharpRes < blurRes, `sharp FRC resolution (${sharpRes}nm) < blurred (${blurRes}nm)`);

  // 14. Functional Microscopy (FRAP & Ca2+ Spikes)
  const fn = await PP.demo.dataset('functional');
  const stFn = await new PP.agents.Orchestrator().run({ entries: fn.entries, goal: fn.goal, plateMap: fn.plateMap, channelNames: fn.channelNames });
  assert.equal(stFn.summary.functional.length, 6);
  const mobile = stFn.summary.functional.find((x) => x.info.compound === 'FRAP-Mobile');
  const immob = stFn.summary.functional.find((x) => x.info.compound === 'FRAP-Immobilized');
  const burst = stFn.summary.functional.find((x) => x.info.compound === 'Ca2+ Bursting-B');
  assert.ok(mobile.frap.ok && mobile.frap.mobileFraction > immob.frap.mobileFraction, 'FRAP mobile > immobilized');
  assert.ok(burst.spikes.spikeCount >= 2, `Ca2+ spikes=${burst.spikes.spikeCount}`);
});

test('v4.0 Sandboxed custom metrics (injection-safe), Vendor Concordance, FAIR SHA-256 & Experimental Advisor', async () => {
  // Security: injection must throw in AST compiler
  assert.throws(() => PP.autonomy.compileExpression('process.exit(1)'), /Disallowed|Unknown|Unexpected/i);
  assert.throws(() => PP.autonomy.compileExpression('area; alert(1)'), /Disallowed/i);
  assert.throws(() => PP.autonomy.compileExpression('eval(area)'), /Unknown function/i);

  const mem = await PP.demo.dataset('membrane');
  const st = await new PP.agents.Orchestrator().run({ entries: mem.entries, goal: mem.goal, plateMap: mem.plateMap, channelNames: mem.channelNames });
  assert.ok(st.audit && /^[0-9a-f]{64}$/.test(st.audit.datasetSha256));
  assert.ok(Array.isArray(st.summary.recommendations) && st.summary.recommendations.length >= 1);

  const cm = PP.autonomy.runCustomMetric(st, 'LargeMemCells', 'area > 120 and solidity > 0.7');
  assert.equal(cm.isBoolean, true);
  assert.ok(st.summary.readouts.some((r) => r.id === cm.id));

  // Vendor Concordance against synthetic Harmony CSV (with small realistic 2% scaling + 0.02 bias)
  const lines = ['Well,Harmony_MemRatio'];
  for (const g of st.summary.evalRows) lines.push(`${g.well},${(g.v['mem|ratio'] * 1.02 + 0.02).toFixed(4)}`);
  const parsed = PP.concordance.parseVendorCSV(lines.join('\n'));
  const conc = PP.concordance.computeConcordance(st, 'mem|ratio', parsed.rows, 'Harmony_MemRatio');
  assert.ok(conc.pearsonR > 0.99 && conc.linsCCC > 0.90, `Concordance r=${conc.pearsonR}, CCC=${conc.linsCCC}`);
  assert.ok(PP.concordance.concordanceSVG(conc).includes('<svg'));

  const pzfx = PP.concordance.buildPrismPZFX(st);
  assert.ok(pzfx.includes('<GraphPadPrismFile') && pzfx.includes('</GraphPadPrismFile>'));
});
