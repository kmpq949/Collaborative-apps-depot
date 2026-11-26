import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const IP = require('../js/image-processor.js');
const DG = require('../js/demo-generator.js');

test('Sirius Red quantification increases monotonically with collagen concentration', () => {
  const blankImg = DG.generateSiriusRedWellImage({ conc: 0, size: 120, seed: 11 });
  const lowImg = DG.generateSiriusRedWellImage({ conc: 12.5, size: 120, seed: 12 });
  const midImg = DG.generateSiriusRedWellImage({ conc: 50, size: 120, seed: 13 });
  const highImg = DG.generateSiriusRedWellImage({ conc: 200, size: 120, seed: 14 });

  const rBlank = IP.analyzeWellImage(blankImg, IP.DEFAULT_PARAMS);
  const rLow = IP.analyzeWellImage(lowImg, IP.DEFAULT_PARAMS);
  const rMid = IP.analyzeWellImage(midImg, IP.DEFAULT_PARAMS);
  const rHigh = IP.analyzeWellImage(highImg, IP.DEFAULT_PARAMS);

  assert.ok(rBlank.wholeCellIntegratedIntensity < rLow.wholeCellIntegratedIntensity, 'Blank < Low');
  assert.ok(rLow.wholeCellIntegratedIntensity < rMid.wholeCellIntegratedIntensity, 'Low < Mid');
  assert.ok(rMid.wholeCellIntegratedIntensity < rHigh.wholeCellIntegratedIntensity, 'Mid < High');
  assert.ok(rLow.wholeCellMeanIntensity < rHigh.wholeCellMeanIntensity, 'Mean intensity Low < High');
  assert.ok(Math.abs(rHigh.wholeCellMeanIntensity * rHigh.wholeCellAreaPx - rHigh.wholeCellIntegratedIntensity) < 1e-2);
});

test('Sirius Red color deconvolution strongly suppresses neutral gray shadows vs crimson stain', () => {
  const w = 80;
  const h = 80;
  const grayShadow = new Uint8ClampedArray(w * h * 4);
  const crimsonStain = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const inPatch = Math.hypot(x - 40, y - 40) < 14;
      // Neutral gray shadow patch on warm-white RGB brightfield background
      grayShadow[o] = inPatch ? 112 : 242;
      grayShadow[o + 1] = inPatch ? 110 : 238;
      grayShadow[o + 2] = inPatch ? 107 : 232;
      grayShadow[o + 3] = 255;

      // Crimson Sirius Red patch on same warm-white RGB brightfield background
      crimsonStain[o] = inPatch ? 215 : 242;
      crimsonStain[o + 1] = inPatch ? 60 : 238;
      crimsonStain[o + 2] = inPatch ? 90 : 232;
      crimsonStain[o + 3] = 255;
    }
  }

  const params = { ...IP.DEFAULT_PARAMS, roiMode: 'full-fov', backgroundMode: 'flat-well' };
  const resGray = IP.analyzeWellImage({ rgba: grayShadow, width: w, height: h }, params);
  const resRed = IP.analyzeWellImage({ rgba: crimsonStain, width: w, height: h }, params);

  assert.ok(resRed.wholeCellIntegratedIntensity > resGray.wholeCellIntegratedIntensity * 5);
});

test('supports AU (0-255) scale and multi-field aggregation', () => {
  const img1 = DG.generateSiriusRedWellImage({ conc: 60, size: 100, seed: 21 });
  const img2 = DG.generateSiriusRedWellImage({ conc: 60, size: 100, seed: 22 });
  const paramsAU = { ...IP.DEFAULT_PARAMS, signalScale: 'au' };

  const r1 = IP.analyzeWellImage(img1, paramsAU);
  const r2 = IP.analyzeWellImage(img2, paramsAU);
  const agg = IP.aggregateMultiFieldResults([r1, r2]);

  assert.equal(agg.fieldCount, 2);
  assert.equal(agg.signalScale, 'au');
  assert.ok(agg.wholeCellMeanIntensity > 10 && agg.wholeCellMeanIntensity < 255);
  assert.ok(Math.abs(agg.wholeCellMeanIntensity - (r1.wholeCellMeanIntensity + r2.wholeCellMeanIntensity) / 2) < 1e-6);
});

test('flags simulated air-bubble artifact well during QC analysis', () => {
  const bubbleImg = DG.generateSiriusRedWellImage({ conc: 50, size: 150, seed: 99, artifact: 'bubble-pool' });
  const res = IP.analyzeWellImage(bubbleImg, IP.DEFAULT_PARAMS);
  const hasArtifactFlag = res.qcFlags.some((f) => f.code === 'artifact');
  assert.equal(hasArtifactFlag, true);
});
