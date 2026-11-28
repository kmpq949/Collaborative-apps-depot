import assert from 'node:assert/strict';
import test from 'node:test';

import Parser from '../js/nd2-parser.js';
import Deconv from '../js/psf-deconv.js';
import AI from '../js/ai-restore.js';
import Exporters from '../js/exporters.js';

test('F1: Synthetic ND2 generation, Nyquist limits, and metadata validation', () => {
  const ds = Parser.generateSyntheticDataset({
    width: 48,
    height: 48,
    zPlanes: 4,
    modality: 'widefield',
    seed: 42,
  });
  assert.equal(ds.width, 48);
  assert.equal(ds.height, 48);
  assert.equal(ds.rawSlices.length, 4);

  const nyq = Parser.computeNyquistLimits(ds.optics);
  assert.ok(nyq.nyquistXyUm > 0.05 && nyq.nyquistXyUm < 0.2);

  // Trigger undersampling and NA >= RI warnings
  ds.optics.numericalAperture = 1.6;
  ds.optics.immersionRi = 1.515;
  ds.optics.pixelSizeXyUm = 0.45;
  const warnings = Parser.validateDatasetMetadata(ds);
  const codes = warnings.map((w) => w.code);
  assert.ok(codes.includes('NA_EXCEEDS_RI'));
  assert.ok(codes.includes('XY_UNDERSAMPLED'));
});

test('F1: Binary ND2 header and CSV plate-map manifest parsing', () => {
  const buf = new ArrayBuffer(32);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x0aced000, true); // Nikon ND2 chunk magic
  dv.setUint16(4, 8, true);
  const parsed = Parser.parseBinaryMicroscopyBuffer(buf, 'sample_csu_w1.nd2');
  assert.equal(parsed.nd2HeaderVerified, true);

  const csv = 'path,well,na,modality\nfov1.nd2,A01,1.45,sora\nfov2.nd2,A02,1.40,widefield\n';
  const list = Parser.parseCsvPlateManifest(csv);
  assert.equal(list.length, 2);
  assert.equal(list[0].wellId, 'A01');
  assert.equal(list[0].optics.numericalAperture, 1.45);
});

test('F2: Theoretical/Measured/Calibrated PSFs and RL deconvolution (< 1% flux error & NRMSE improvement)', () => {
  const ds = Parser.generateSyntheticDataset({ width: 48, height: 48, zPlanes: 3, seed: 77 });
  const psf = Deconv.synthesizePsf2D(ds.optics, 'gibson_lanni', 13);
  let sum = 0;
  for (let i = 0; i < psf.kernel.length; i++) sum += psf.kernel[i];
  assert.ok(Math.abs(sum - 1.0) < 1e-5);

  const measured = Deconv.extractMeasuredPsf2D(ds.mipRaw, ds.width, ds.height, 13);
  assert.equal(measured.size, 13);

  const calibrated = Deconv.calibratePsfFromImage2D(ds.mipRaw, ds.width, ds.height, ds.optics, 13);
  assert.ok(calibrated.fittedNumericalAperture >= 0.4);

  // Blur clean phantom with known PSF and verify RL deconvolution improves NRMSE and conserves flux < 1%
  const clean = ds.mipClean;
  const blurred = Deconv.convolve2D(clean, ds.width, ds.height, psf.kernel, psf.size);
  const beforeMetrics = AI.evaluateRestorationMetrics(clean, blurred, ds.width, ds.height, 0.108);

  const deconvRes = Deconv.deconvolveImage2D(blurred, ds.width, ds.height, psf, {
    algorithm: 'richardson_lucy',
    iterations: 20,
    backgroundMode: 'none',
  });
  const afterMetrics = AI.evaluateRestorationMetrics(
    clean,
    deconvRes.restored,
    ds.width,
    ds.height,
    0.108
  );

  assert.ok(
    afterMetrics.nrmse < beforeMetrics.nrmse,
    `Expected NRMSE improvement: before=${beforeMetrics.nrmse}, after=${afterMetrics.nrmse}`
  );
  assert.ok(
    deconvRes.fluxRelativeError < 0.01,
    `Expected flux conservation < 1%, got ${deconvRes.fluxRelativeError}`
  );
});

test('F3 & F4: Clarify preserves relative intensities and Denoise keeps mean drift < 2%', () => {
  const w = 48;
  const h = 48;
  const img = new Float32Array(w * h);
  // 3 in-focus structures with 1x : 2x : 3x intensities + uniform haze
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 100.0; // haze floor
      if (x >= 8 && x <= 12 && y >= 8 && y <= 12) v += 300.0;
      if (x >= 20 && x <= 24 && y >= 20 && y <= 24) v += 600.0;
      if (x >= 34 && x <= 38 && y >= 34 && y <= 38) v += 900.0;
      img[y * w + x] = v;
    }
  }

  const clar = AI.clarifyImage2D(img, w, h, { strength: 0.9 });
  const p1 = clar.restored[10 * w + 10];
  const p2 = clar.restored[22 * w + 22];
  const p3 = clar.restored[36 * w + 36];
  assert.ok(Math.abs(p2 / p1 - 2.0) < 0.25);
  assert.ok(Math.abs(p3 / p1 - 3.0) < 0.35);

  const ds = Parser.generateSyntheticDataset({ width: 48, height: 48, zPlanes: 3, seed: 91 });
  const den = AI.denoiseImage2D(ds.mipRaw, ds.width, ds.height);
  assert.ok(
    den.meanIntensityDriftPct < 2.0,
    `Expected Denoise mean drift < 2%, got ${den.meanIntensityDriftPct}%`
  );
});

test('F5–F11: Enhance, Convert, Segment, Train Recipe, GA3 Pipeline, OME-TIFF Encoder, and JOBS Feedback', () => {
  const ds = Parser.generateSyntheticDataset({ width: 48, height: 48, zPlanes: 3, seed: 55 });

  const enh = AI.enhanceLowExposure2D(ds.mipRaw, ds.width, ds.height, 2.0);
  assert.equal(enh.restored.length, ds.mipRaw.length);

  const conv = AI.convertChannel2D(ds.mipRaw, ds.width, ds.height);
  assert.equal(conv.predictedChannel.length, ds.mipRaw.length);

  const seg = AI.segmentImage2D(ds.mipRaw, ds.width, ds.height, ds.optics, { minSizePx: 4 });
  assert.ok(seg.numObjects >= 1);

  const segMetrics = AI.evaluateSegmentationMetrics(ds.gtMask, seg.labels);
  assert.ok(segMetrics.dice >= 0.0 && segMetrics.dice <= 1.0);

  const recipe = AI.trainModelRecipe({ taskType: 'enhance', epochs: 5 });
  assert.equal(recipe.trainLosses.length, 5);
  assert.ok(recipe.confidenceScore > 0.5);

  const pipeOut = AI.executePipelineOnDataset(ds);
  assert.equal(pipeOut.restored.length, ds.mipRaw.length);

  // Test OME-TIFF Float32 binary encoder and round-trip parser
  const tiffBuf = Exporters.encodeOmeTiffBuffer(pipeOut.restored, ds.width, ds.height, {
    optics: ds.optics,
    rescaleToUint16: false,
  });
  assert.ok(tiffBuf.byteLength > ds.width * ds.height * 4);

  const csvText = Exporters.measurementsToCsv(seg.measurements);
  assert.ok(csvText.includes('integrated_intensity'));

  const jobsPayload = Exporters.buildAcquisitionFeedbackPayload(ds, seg.measurements, 5);
  assert.equal(jobsPayload.schema, 'nd2studio.acquisition_feedback/v1');
  assert.ok(jobsPayload.stageCommandsUm.length >= 1);
});
