import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TiffDecoder = require('../js/tiff-decoder.js');
const Segmentation = require('../js/segmentation.js');
const SamMembrane = require('../js/sam-membrane.js');
const Colocalization = require('../js/colocalization.js');
const DemoData = require('../js/demo-data.js');
const PlateBatch = require('../js/plate-batch.js');
const Exporters = require('../js/exporters.js');

/**
 * Helper to construct a minimal valid uncompressed 8-bit RGB or Grayscale Little-Endian TIFF buffer.
 */
function buildSyntheticTiff(width, height, samplesPerPixel, pixelBytes) {
  const numTags = 10;
  const ifdOffset = 8;
  const ifdSize = 2 + numTags * 12 + 4;
  const extraOffset = ifdOffset + ifdSize;
  const bpsSize = samplesPerPixel === 3 ? 6 : 0;
  const dataOffset = extraOffset + bpsSize;
  const buf = new Uint8Array(dataOffset + pixelBytes.length);
  const dv = new DataView(buf.buffer);

  // Header: II 42 ifdOffset
  buf[0] = 0x49;
  buf[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  dv.setUint16(pos, numTags, true);
  pos += 2;
  const writeTag = (id, type, count, val) => {
    dv.setUint16(pos, id, true);
    dv.setUint16(pos + 2, type, true);
    dv.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) dv.setUint16(pos + 8, val, true);
    else dv.setUint32(pos + 8, val, true);
    pos += 12;
  };

  writeTag(256, 4, 1, width);
  writeTag(257, 4, 1, height);
  if (samplesPerPixel === 3) {
    writeTag(258, 3, 3, extraOffset);
    dv.setUint16(extraOffset, 8, true);
    dv.setUint16(extraOffset + 2, 8, true);
    dv.setUint16(extraOffset + 4, 8, true);
  } else {
    writeTag(258, 3, 1, 8);
  }
  writeTag(259, 3, 1, 1); // Uncompressed
  writeTag(262, 3, 1, samplesPerPixel === 3 ? 2 : 1); // RGB or BlackIsZero
  writeTag(273, 4, 1, dataOffset);
  writeTag(277, 3, 1, samplesPerPixel);
  writeTag(278, 4, 1, height);
  writeTag(279, 4, 1, pixelBytes.length);
  writeTag(284, 3, 1, 1);
  dv.setUint32(pos, 0, true); // next IFD

  buf.set(pixelBytes, dataOffset);
  return buf;
}

test('TiffDecoder decodes RGB pseudocolored TIFFs and auto-assigns 4 microscopy channels', async () => {
  const w = 16;
  const h = 16;
  const mkRgb = (r, g, b) => {
    const px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      px[i * 3] = r;
      px[i * 3 + 1] = g;
      px[i * 3 + 2] = b;
    }
    return px;
  };

  const fHoe = buildSyntheticTiff(w, h, 3, mkRgb(0, 60, 180));
  const fPoi = buildSyntheticTiff(w, h, 3, mkRgb(15, 140, 0));
  const fCm = buildSyntheticTiff(w, h, 3, mkRgb(190, 0, 0));
  const fCy7 = buildSyntheticTiff(w, h, 3, mkRgb(75, 75, 75));

  assert.equal(TiffDecoder.isTiffBuffer(fHoe), true);
  const dHoe = (await TiffDecoder.decodeTiff(fHoe)).pages[0];
  const dPoi = (await TiffDecoder.decodeTiff(fPoi)).pages[0];
  const dCm = (await TiffDecoder.decodeTiff(fCm)).pages[0];
  const dCy7 = (await TiffDecoder.decodeTiff(fCy7)).pages[0];

  assert.equal(dHoe.rawIntensity[0], 180);
  assert.equal(dPoi.rawIntensity[0], 140);
  assert.equal(dCm.rawIntensity[0], 190);
  assert.equal(dCy7.rawIntensity[0], 75);

  // Neutral filenames (like microscope Z1, Z1_(1), Z1_(2), Z1_(3) exports) must auto-assign by RGB signature
  const assigned = TiffDecoder.autoAssignChannels([
    { filename: 'Image_D6_F0_T1_Z1.tif', ...dHoe },
    { filename: 'Image_D6_F0_T1_Z1_(1).tif', ...dPoi },
    { filename: 'Image_D6_F0_T1_Z1_(2).tif', ...dCm },
    { filename: 'Image_D6_F0_T1_Z1_(3).tif', ...dCy7 },
  ]);

  assert.equal(assigned.hoechst.filename, 'Image_D6_F0_T1_Z1.tif');
  assert.equal(assigned.poi.filename, 'Image_D6_F0_T1_Z1_(1).tif');
  assert.equal(assigned.cellmask.filename, 'Image_D6_F0_T1_Z1_(2).tif');
  assert.equal(assigned.cy7.filename, 'Image_D6_F0_T1_Z1_(3).tif');
});

test('Cy7-guided membrane segmentation achieves strong Cy7 agreement on synthetic 4-channel cells', () => {
  const demo = DemoData.generateDemoDataset({ width: 256, height: 256, seed: 2026, phenotype: 'membrane' });
  const seg = Segmentation.segmentMembranes(
    {
      hoechst: demo.channels.hoechst.rawIntensity,
      poi: demo.channels.poi.rawIntensity,
      cellmask: demo.channels.cellmask.rawIntensity,
      cy7: demo.channels.cy7.rawIntensity,
    },
    demo.width,
    demo.height,
    {
      mode: 'cy7-watershed',
      targetWorkSize: 256,
      minNucleusAreaPx: 40,
      cy7BgSigmaFullPx: 14,
      membraneHalfWidthFullPx: 3,
    }
  );

  assert.ok(seg.cellCount >= 10, `Expected >=10 cells, got ${seg.cellCount}`);
  assert.ok(seg.cy7Agreement.hasCy7);
  assert.ok(
    seg.cy7Agreement.cy7EnrichmentRatio >= 3.0,
    `Expected Cy7 membrane enrichment >= 3.0x, got ${seg.cy7Agreement.cy7EnrichmentRatio.toFixed(2)}x`
  );
  assert.ok(
    seg.cy7Agreement.cy7RidgeRecallPct >= 75,
    `Expected Cy7 ridge recall >= 75%, got ${seg.cy7Agreement.cy7RidgeRecallPct.toFixed(1)}%`
  );
  assert.ok(
    seg.cy7Agreement.medianPeakOffsetPx <= 3.0,
    `Expected median boundary-to-Cy7-peak offset <= 3 px, got ${seg.cy7Agreement.medianPeakOffsetPx}`
  );
});

test('Colocalization metrics satisfy analytical ground truth for correlated vs anti-correlated signals', () => {
  const n = 200;
  const a = new Float32Array(n);
  const bPos = new Float32Array(n);
  const bNeg = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a[i] = i < 100 ? 0 : (i - 100) * 2;
    bPos[i] = i < 100 ? 0 : (i - 100) * 1.5;
    bNeg[i] = i < 100 ? (100 - i) * 1.5 : 0;
  }

  const posStats = Colocalization.computePairStats(a, bPos);
  const negStats = Colocalization.computePairStats(a, bNeg);
  assert.ok(posStats.pearsonR > 0.999, `Expected r > 0.999, got ${posStats.pearsonR}`);
  assert.ok(posStats.liICQ > 0.45, `Expected Li ICQ > 0.45, got ${posStats.liICQ}`);
  assert.ok(negStats.pearsonR < -0.5, `Expected negative r < -0.5, got ${negStats.pearsonR}`);

  const rhoPos = Colocalization.computeSpearmanRho(a, bPos);
  assert.ok(rhoPos > 0.99, `Expected Spearman rho > 0.99, got ${rhoPos}`);

  const costesPos = Colocalization.computeCostesThresholds(a, bPos);
  assert.ok(costesPos.tM1 > 0.85, `Expected high tM1 for overlapping positive signal, got ${costesPos.tM1}`);
  assert.ok(costesPos.tM2 > 0.85, `Expected high tM2 for overlapping positive signal, got ${costesPos.tM2}`);
});

test('Phenotype discrimination: Membrane-Enriched POI yields higher MLI and Membrane % than Internalized POI', () => {
  function runPheno(phenotype) {
    const demo = DemoData.generateDemoDataset({ width: 256, height: 256, seed: 2026, phenotype });
    const fullCh = {
      hoechst: demo.channels.hoechst.rawIntensity,
      poi: demo.channels.poi.rawIntensity,
      cellmask: demo.channels.cellmask.rawIntensity,
      cy7: demo.channels.cy7.rawIntensity,
    };
    const seg = Segmentation.segmentMembranes(fullCh, demo.width, demo.height, {
      targetWorkSize: 256,
      minNucleusAreaPx: 40,
      cy7BgSigmaFullPx: 14,
      membraneHalfWidthFullPx: 3,
    });
    const analysis = Colocalization.analyzeColocalization(fullCh, seg, {
      channelA: 'poi',
      channelB: 'cy7',
      roiMode: 'membrane',
      costesIterations: 25,
    });
    return { seg, analysis, fullCh };
  }

  const mem = runPheno('membrane');
  const intl = runPheno('internalized');

  assert.ok(
    mem.analysis.summary.meanMLI > intl.analysis.summary.meanMLI * 1.5,
    `Expected Membrane MLI (${mem.analysis.summary.meanMLI.toFixed(2)}) > 1.5x Internalized MLI (${intl.analysis.summary.meanMLI.toFixed(2)})`
  );
  assert.ok(
    mem.analysis.summary.meanPoiMemFracPct > intl.analysis.summary.meanPoiMemFracPct,
    `Expected Membrane POI% (${mem.analysis.summary.meanPoiMemFracPct.toFixed(1)}) > Internalized POI% (${intl.analysis.summary.meanPoiMemFracPct.toFixed(1)})`
  );

  // Line profile & Exporters integration check
  const prof = Colocalization.extractLineProfile(mem.fullCh, mem.seg, 20, 128, 236, 128, 0.25);
  assert.ok(prof.points.length > 50);
  assert.ok(prof.points.some((p) => p.isMembrane === 1));

  const xlsx = Exporters.buildWorkbookXlsx(mem.seg, mem.analysis, { fovName: 'Test_FOV', umPerPixel: 0.25 });
  assert.equal(xlsx[0], 0x50); // 'P'
  assert.equal(xlsx[1], 0x4b); // 'K'
  assert.ok(xlsx.length > 2500);

  const csv = Exporters.buildSingleCellCsv(mem.analysis, 'Test_FOV');
  assert.ok(csv.includes('Cy7_Enrichment_Ratio'));
  assert.ok(csv.includes('Manders_tM1'));

  const session = JSON.parse(Exporters.buildSessionJson(mem.seg, mem.analysis, { fovName: 'Test_FOV' }));
  assert.equal(session.schema, 'membrane-coloc-studio/session/v1');
  assert.equal(session.perCell.length, mem.seg.cellCount);
});

test('PlateBatch parses multi-well microscopy filenames (Cytation/EVOS, Harmony, ImageXpress) and groups FOVs', () => {
  const files = [
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F0_T1_Z1.tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F0_T1_Z1_(1).tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F0_T1_Z1_(2).tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F0_T1_Z1_(3).tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F1_T1_Z1.tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F1_T1_Z1_(1).tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F1_T1_Z1_(2).tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_D6_F1_T1_Z1_(3).tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_B2_F0_T1_Z1.tif' },
    { name: 'Re-run_the_anti488-647_and_cy7_rabbit_B2_F0_T1_Z1_(1).tif' },
    { name: 'r03c11f02p01-ch1sk1fk1fl1.tiff' },
    { name: 'r03c11f02p01-ch2sk1fk1fl1.tiff' },
  ];

  const grouped = PlateBatch.groupFilesIntoFovs(files);
  assert.equal(grouped.plateFormat, 96);
  assert.equal(grouped.wellCount, 3);
  assert.equal(grouped.fovs.length, 4);

  // Naturally sorted: B02 -> C11 -> D06_F0 -> D06_F1
  assert.equal(grouped.fovs[0].wellId, 'B02');
  assert.equal(grouped.fovs[0].files.length, 2);
  assert.equal(grouped.fovs[1].wellId, 'C11');
  assert.equal(grouped.fovs[1].fieldId, 'F2');
  assert.equal(grouped.fovs[2].wellId, 'D06');
  assert.equal(grouped.fovs[2].fieldId, 'F0');
  assert.equal(grouped.fovs[2].files.length, 4);
  assert.equal(grouped.fovs[3].wellId, 'D06');
  assert.equal(grouped.fovs[3].fieldId, 'F1');
  assert.equal(grouped.fovs[3].files.length, 4);

  // 384-well auto-detection when row > H or col > 12
  const g384 = PlateBatch.groupFilesIntoFovs([{ name: 'Plate_M22_F0_Cy7.tif' }]);
  assert.equal(g384.plateFormat, 384);
  assert.equal(g384.fovs[0].wellId, 'M22');
});

test('PlateBatch aggregates wells/conditions and Exporters builds valid 5-sheet Plate XLSX', () => {
  const makeDoneFov = (wellId, fieldId, condition, memPct, mli) => ({
    wellId,
    fieldId,
    name: `${wellId}_${fieldId}`,
    condition,
    status: 'done',
    result: {
      nucleiCount: 10,
      cy7Agreement: { agreementGrade: 'Excellent', cy7EnrichmentRatio: 8.5, cy7RidgeRecallPct: 95, medianPeakOffsetPx: 0 },
      summary: { totalCells: 10, includedCells: 10, meanPoiMemFracPct: memPct, meanPoiCytoFracPct: 100 - memPct, meanPoiNucFracPct: 0, meanMLI: mli },
      activeRoi: { pearsonR: 0.42, spearmanRho: 0.45, tM1: 0.72, tM2: 0.68, liICQ: 0.21, costesShuffle: { pValue: 1.0 } },
      regions: { membrane: { pearsonR: 0.42 }, cells: { pearsonR: 0.35 } },
      perCell: [
        { id: 1, excluded: false, nucleiCount: 1, areaUm2: 120, membraneAreaUm2: 28, cy7Enrichment: 8.5, pearsonR: 0.4, membranePearsonR: 0.42, tM1: 0.72, tM2: 0.68, liICQ: 0.21, poiMemFracPct: memPct, poiCytoFracPct: 100 - memPct, poiNucFracPct: 0, membraneLocalizationIndex: mli, memToInternalRatio: memPct / (100 - memPct) },
      ],
    },
  });

  const fovs = [
    makeDoneFov('A01', 'F0', 'Control', 62, 2.8),
    makeDoneFov('A01', 'F1', 'Control', 66, 3.0),
    makeDoneFov('B01', 'F0', 'Treated', 22, 0.7),
  ];

  const agg = PlateBatch.aggregatePlateResults(fovs);
  assert.equal(agg.wells.length, 2);
  assert.equal(agg.wells[0].wellId, 'A01');
  assert.equal(agg.wells[0].fovCount, 2);
  assert.equal(agg.wells[0].includedCells, 20);
  assert.ok(Math.abs(agg.wells[0].poiMemFracPct - 64) < 1e-6);
  assert.equal(agg.conditions.length, 2);

  const mockSeg = { params: Segmentation.DEFAULT_PARAMS };
  const mockAn = { options: { subtractBackground: true }, backgrounds: { hoechst: 1, poi: 2, cellmask: 3, cy7: 10 } };
  const xlsx = Exporters.buildPlateWorkbookXlsx(fovs, agg, mockSeg, mockAn, { fovName: 'Plate1' });
  assert.equal(xlsx[0], 0x50);
  assert.equal(xlsx[1], 0x4b);
  assert.ok(xlsx.length > 3500);

  const csv = Exporters.buildPlateWellsCsv(agg);
  assert.ok(csv.includes('Well_ID'));
  assert.ok(csv.includes('A01'));
  assert.ok(csv.includes('Treated'));
});

test('Weak / Dim Cy7 Boost preserves accurate membrane segmentation even when Cy7 signal is 4x weaker', () => {
  const demo = DemoData.generateDemoDataset({ width: 256, height: 256, seed: 2026, phenotype: 'mixed' });
  // Attenuate Cy7 membrane signal above background by 4x while preserving background haze & noise
  const origCy7 = demo.channels.cy7.rawIntensity;
  const medCy7 = Segmentation.percentile(origCy7, 45);
  const weakCy7 = new Float32Array(origCy7.length);
  for (let i = 0; i < origCy7.length; i++) {
    weakCy7[i] = Math.max(0, medCy7 + (origCy7[i] - medCy7) * 0.25);
  }

  const segWeak = Segmentation.segmentMembranes(
    {
      hoechst: demo.channels.hoechst.rawIntensity,
      poi: demo.channels.poi.rawIntensity,
      cellmask: demo.channels.cellmask.rawIntensity,
      cy7: weakCy7,
    },
    demo.width,
    demo.height,
    {
      mode: 'cy7-watershed',
      targetWorkSize: 256,
      minNucleusAreaPx: 40,
      cy7BgSigmaFullPx: 14,
      membraneHalfWidthFullPx: 3,
      cy7WeakBoost: 3.0,
      cy7LocalAdapt: 0.82,
      cy7BridgeGaps: true,
      cy7NoiseSuppression: 1.15,
      cy7RidgeFusionThreshold: 0.12,
      cy7RidgeSnapRadiusFullPx: 16,
      mergeBinucleated: false,
    }
  );

  assert.ok(segWeak.cellCount >= 12, `Expected >=12 cells under weak Cy7, got ${segWeak.cellCount}`);
  assert.ok(
    segWeak.cy7Agreement.cy7EnrichmentRatio >= 2.5,
    `Expected weak-Cy7 membrane enrichment >= 2.5x, got ${segWeak.cy7Agreement.cy7EnrichmentRatio.toFixed(2)}x`
  );
  assert.ok(
    segWeak.cy7Agreement.cy7RidgeRecallPct >= 70,
    `Expected weak-Cy7 ridge recall >= 70%, got ${segWeak.cy7Agreement.cy7RidgeRecallPct.toFixed(1)}%`
  );
});

test('Grayscale multi-field w0/w1/w2/w4 filenames group by well/site and map channels deterministically', () => {
  const mkGray = (filename) => ({
    filename,
    samplesPerPixel: 1,
    rgbProfile: { rMean: 0, gMean: 0, bMean: 0, grayFraction: 1, dominantColor: 'grey' },
  });

  // Deliberately scrambled OS directory order + extra unused w3 channel!
  const entries = [
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w4_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w2_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w3_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w0_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w1_z0.tif'),
  ];

  const assigned = TiffDecoder.autoAssignChannels(entries);
  assert.ok(assigned.hoechst.filename.includes('_w0_'), `Expected w0 -> hoechst, got ${assigned.hoechst.filename}`);
  assert.ok(assigned.poi.filename.includes('_w1_'), `Expected w1 -> poi, got ${assigned.poi.filename}`);
  assert.ok(assigned.cellmask.filename.includes('_w2_'), `Expected w2 -> cellmask, got ${assigned.cellmask.filename}`);
  assert.ok(assigned.cy7.filename.includes('_w4_'), `Expected w4 -> cy7 membrane, got ${assigned.cy7.filename}`);

  // Multi-field grouping across s0, s1, s2 in Well B06
  const multiFieldFiles = [
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s2_w0_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s2_w4_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w0_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w1_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w2_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s0_w4_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s1_w0_z0.tif' },
    { name: 'IF_ Anti488recy 63x-skbr3-live_2_projection_t0_B06_s1_w4_z0.tif' },
  ];

  const grouped = PlateBatch.groupFilesIntoFovs(multiFieldFiles);
  assert.equal(grouped.wellCount, 1);
  assert.equal(grouped.fovs.length, 3);
  assert.equal(grouped.fovs[0].wellId, 'B06');
  assert.equal(grouped.fovs[0].fieldId, 'F0');
  assert.equal(grouped.fovs[0].files.length, 4);
  assert.equal(grouped.fovs[1].fieldId, 'F1');
  assert.equal(grouped.fovs[2].fieldId, 'F2');

  // Ensure Row C (C06) and Row D (D06) well IDs NEVER hijack w0/w1/w2/w4 channel token extraction!
  const rowCEntries = [
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_C06_s0_w4_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_C06_s0_w1_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_C06_s0_w2_z0.tif'),
    mkGray('IF_ Anti488recy 63x-skbr3-live_2_projection_t0_C06_s0_w0_z0.tif'),
  ];
  const assignedC = TiffDecoder.autoAssignChannels(rowCEntries);
  assert.ok(assignedC.hoechst.filename.includes('_w0_'));
  assert.ok(assignedC.poi.filename.includes('_w1_'));
  assert.ok(assignedC.cellmask.filename.includes('_w2_'));
  assert.ok(assignedC.cy7.filename.includes('_w4_'));
});

test('16-bit sCMOS camera pedestal offsets (200+ ADU dark floor) segment cleanly without flooding background', () => {
  const demo = DemoData.generateDemoDataset({ width: 256, height: 256, seed: 2026, phenotype: 'mixed' });
  const lift16 = (arr, offset, gain) => {
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = offset + arr[i] * gain;
    return out;
  };
  const seg16 = Segmentation.segmentMembranes(
    {
      hoechst: lift16(demo.channels.hoechst.rawIntensity, 216, 55),
      poi: lift16(demo.channels.poi.rawIntensity, 400, 80),
      cellmask: lift16(demo.channels.cellmask.rawIntensity, 221, 15),
      cy7: lift16(demo.channels.cy7.rawIntensity, 128, 6),
    },
    demo.width,
    demo.height,
    {
      targetWorkSize: 256,
      minNucleusAreaPx: 40,
      cy7BgSigmaFullPx: 14,
      membraneHalfWidthFullPx: 3,
    }
  );
  assert.ok(seg16.cellCount >= 12, `Expected >=12 cells on 16-bit offset image, got ${seg16.cellCount}`);
  let bgPx = 0;
  for (let i = 0; i < seg16.compartmentMap.length; i++) if (seg16.compartmentMap[i] === 0) bgPx++;
  assert.ok(bgPx > seg16.compartmentMap.length * 0.15, `Expected extracellular background to remain unflooded (>15%), got ${(100 * bgPx / seg16.compartmentMap.length).toFixed(1)}%`);
  assert.ok(seg16.cy7Agreement.cy7EnrichmentRatio >= 3.0);
});

test('SamMembrane auto-segments exact closed-loop plasma membranes and integrates with Colocalization', () => {
  const demo = DemoData.generateDemoDataset({ width: 256, height: 256, seed: 2026, phenotype: 'membrane' });
  const fullCh = {
    hoechst: demo.channels.hoechst.rawIntensity,
    poi: demo.channels.poi.rawIntensity,
    cellmask: demo.channels.cellmask.rawIntensity,
    cy7: demo.channels.cy7.rawIntensity,
  };

  const ctx = SamMembrane.buildEnergyContext(fullCh, demo.width, demo.height, {
    targetWorkSize: 256,
    minNucleusAreaPx: 40,
    cy7BgSigmaFullPx: 14,
  });

  const loops = SamMembrane.autoSegmentClosedLoops(ctx);
  assert.ok(loops.length >= 10, `Expected >=10 auto closed loops, got ${loops.length}`);
  for (const loop of loops) {
    assert.equal(loop.closed, true, 'Every SAM membrane contour must be topologically closed');
    assert.equal(loop.pointsWork.length, SamMembrane.DEFAULT_SAM_PARAMS.numAngles);
    // Verify wrap-around smoothness between last vertex and first vertex (exact periodic closure!)
    const first = loop.pointsWork[0];
    const last = loop.pointsWork[loop.pointsWork.length - 1];
    assert.ok(Math.hypot(first.x - last.x, first.y - last.y) < 10, 'Closed loop wrap-around gap must be continuous');
    assert.ok(loop.circularity > 0.25 && loop.circularity <= 1.0);
  }

  const seg = SamMembrane.rasterizeClosedLoopsToSegmentation(ctx, loops, {
    membraneHalfWidthFullPx: 3,
    cy7RidgeFusionThreshold: 0.2,
    cy7RidgeSnapRadiusFullPx: 10,
  });

  assert.equal(seg.cellCount, loops.length);
  assert.ok(seg.cy7Agreement.cy7EnrichmentRatio >= 3.0, `Expected SAM Cy7 enrichment >= 3.0x, got ${seg.cy7Agreement.cy7EnrichmentRatio.toFixed(2)}x`);
  assert.ok(seg.cy7Agreement.cy7RidgeRecallPct >= 75, `Expected SAM Cy7 ridge recall >= 75%, got ${seg.cy7Agreement.cy7RidgeRecallPct.toFixed(1)}%`);

  // Seamless Colocalization integration check
  const an = Colocalization.analyzeColocalization(fullCh, seg, {
    channelA: 'poi',
    channelB: 'cy7',
    roiMode: 'membrane',
    costesIterations: 20,
  });
  assert.equal(an.perCell.length, seg.cellCount);
  assert.ok(an.summary.meanMLI > 1.5, `Expected Membrane phenotype MLI > 1.5 under SAM loops, got ${an.summary.meanMLI.toFixed(2)}`);
});

test('SamMembrane interactive Point, Box, + Include, and - Exclude prompts steer closed-loop radius accurately', () => {
  const demo = DemoData.generateDemoDataset({ width: 256, height: 256, seed: 2026, phenotype: 'mixed' });
  const ctx = SamMembrane.buildEnergyContext(
    {
      hoechst: demo.channels.hoechst.rawIntensity,
      poi: demo.channels.poi.rawIntensity,
      cellmask: demo.channels.cellmask.rawIntensity,
      cy7: demo.channels.cy7.rawIntensity,
    },
    demo.width,
    demo.height,
    { targetWorkSize: 256, minNucleusAreaPx: 40, cy7BgSigmaFullPx: 14 }
  );

  const seed = ctx.nucleiInfo[0];
  assert.ok(seed, 'Expected at least one nucleus seed');

  // 1. Point Prompt
  const ptLoop = SamMembrane.solveClosedLoop(ctx, { cx: seed.cx, cy: seed.cy });
  assert.equal(ptLoop.closed, true);
  assert.equal(SamMembrane.findLoopAtPoint([ptLoop], seed.cx, seed.cy), 0);

  // 2. Box Prompt constrains loop inside the drawn box
  const box = { x0: seed.cx - 26, y0: seed.cy - 26, x1: seed.cx + 26, y1: seed.cy + 26 };
  const boxLoop = SamMembrane.solveClosedLoop(ctx, { box });
  assert.equal(boxLoop.closed, true);
  assert.ok(boxLoop.bboxWork.x0 >= box.x0 - 4 && boxLoop.bboxWork.x1 <= box.x1 + 4);
  assert.ok(boxLoop.bboxWork.y0 >= box.y0 - 4 && boxLoop.bboxWork.y1 <= box.y1 + 4);

  // 3. + Include pushes loop outward; - Exclude pulls loop inward
  const incLoop = SamMembrane.solveClosedLoop(ctx, {
    cx: ptLoop.cx,
    cy: ptLoop.cy,
    positivePoints: [{ x: ptLoop.cx + 34, y: ptLoop.cy }],
  });
  const excLoop = SamMembrane.solveClosedLoop(ctx, {
    cx: ptLoop.cx,
    cy: ptLoop.cy,
    negativePoints: [{ x: ptLoop.cx + 12, y: ptLoop.cy }],
  });
  // Theta = 0 (index 0) points along +X
  assert.ok(
    incLoop.pointsWork[0].x > excLoop.pointsWork[0].x + 8,
    `Expected + Include x (${incLoop.pointsWork[0].x.toFixed(1)}) > - Exclude x (${excLoop.pointsWork[0].x.toFixed(1)}) + 8`
  );
});
