import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ImageProcessor = require('../js/image-processor.js');
const DemoGenerator = require('../js/demo-generator.js');

test('detectWellROI accurately locates synthetic circular well membrane', () => {
  const synth = DemoGenerator.generateSyntheticWell({ size: 320, spotCount: 45, seed: 42 });
  const roi = ImageProcessor.detectWellROI(synth.rgba, synth.width, synth.height, 90);

  assert.equal(roi.method, 'auto-radial');
  assert.ok(Math.abs(roi.cx - synth.roiTruth.cx) < 4, `cx error too high: ${roi.cx} vs ${synth.roiTruth.cx}`);
  assert.ok(Math.abs(roi.cy - synth.roiTruth.cy) < 4, `cy error too high: ${roi.cy} vs ${synth.roiTruth.cy}`);
  assert.ok(
    Math.abs(roi.detectedRadius - synth.roiTruth.wellR) < 10,
    `radius error too high: ${roi.detectedRadius} vs ${synth.roiTruth.wellR}`
  );
});

test('accurately counts spots across negative, moderate, and high BCIP/NBT wells', () => {
  const cases = [
    { target: 0, tol: 1 },
    { target: 5, tol: 2 },
    { target: 42, tol: 5 },
    { target: 115, tol: 14 },
  ];

  for (const c of cases) {
    const synth = DemoGenerator.generateSyntheticWell({
      size: 320,
      spotCount: c.target,
      seed: 100 + c.target,
      stain: 'bcip_nbt',
    });
    const res = ImageProcessor.analyzeWellImage(synth, { stainPreset: 'bcip_nbt' });
    const truthCount = synth.groundTruthSpots.length;
    const err = Math.abs(res.metrics.spotCount - truthCount);
    assert.ok(
      err <= c.tol,
      `Target ${truthCount} spots: detected ${res.metrics.spotCount} (error ${err} > tolerance ${c.tol})`
    );
  }
});

test('supports AEC red and TMB blue colorimetric stains accurately', () => {
  for (const stain of ['aec_red', 'tmb_blue']) {
    const synth = DemoGenerator.generateSyntheticWell({ size: 320, spotCount: 30, seed: 777, stain });
    const res = ImageProcessor.analyzeWellImage(synth, { stainPreset: stain });
    const truth = synth.groundTruthSpots.length;
    assert.ok(
      Math.abs(res.metrics.spotCount - truth) <= 4,
      `${stain}: expected ~${truth}, got ${res.metrics.spotCount}`
    );
  }
});

test('watershed splits two touching confluent spots into 2 distinct spots', () => {
  const size = 240;
  const rgba = new Uint8ClampedArray(size * size * 4);
  const cx = 120;
  const cy = 120;
  const wellR = 105;

  // Render clean bright circular membrane + dark outer wall
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const o = (y * size + x) * 4;
      const v = d < wellR ? 238 : 24;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }

  // Paint two overlapping BCIP/NBT spots whose halos merge cleanly into one connected component
  const centers = [
    { x: 112, y: 120 },
    { x: 127, y: 120 },
  ];
  for (const s of centers) {
    for (let y = 95; y <= 145; y++) {
      for (let x = 90; x <= 150; x++) {
        const dSq = (x - s.x) ** 2 + (y - s.y) ** 2;
        const prof = Math.exp(-dSq / (2 * 5.2 * 5.2)) * 0.85;
        const o = (y * size + x) * 4;
        rgba[o] = Math.round(rgba[o] * (1 - prof * 0.7));
        rgba[o + 1] = Math.round(rgba[o + 1] * (1 - prof * 0.8));
        rgba[o + 2] = Math.round(rgba[o + 2] * (1 - prof * 0.35));
      }
    }
  }

  const withoutSplit = ImageProcessor.analyzeWellImage({ width: size, height: size, rgba }, { watershedSplit: false });
  const withSplit = ImageProcessor.analyzeWellImage({ width: size, height: size, rgba }, { watershedSplit: true });

  assert.equal(withoutSplit.metrics.spotCount, 1, 'Expected unsplit touching pair to form 1 connected component');
  assert.equal(withSplit.metrics.spotCount, 2, 'Expected watershed to split touching pair into 2 spots');
  assert.ok(withSplit.spots.every((s) => s.split), 'Split spots should be flagged as watershed-split');
});

test('circularity filter rejects thin dust fiber artifact on empty well', () => {
  const synth = DemoGenerator.generateSyntheticWell({
    size: 320,
    spotCount: 0,
    seed: 555,
    addFiber: true,
  });
  const res = ImageProcessor.analyzeWellImage(synth, { minCircularity: 0.4 });
  assert.equal(res.metrics.spotCount, 0, `Expected fiber to be rejected, got ${res.metrics.spotCount}`);
});
