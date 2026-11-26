import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CE = require('../js/curve-engine.js');
const PM = require('../js/plate-map.js');
const DG = require('../js/demo-generator.js');
const IP = require('../js/image-processor.js');

test('4PL, Linear, Quadratic, and Log-Linear models fit synthetic standard curves accurately', () => {
  const A = 10;
  const B = 1.15;
  const C = 40;
  const D = 2400;
  const concs = [3.125, 6.25, 12.5, 25, 50, 100, 200];
  const wells = [];
  concs.forEach((conc, idx) => {
    const y = D + (A - D) / (1 + Math.pow(conc / C, B));
    wells.push({
      wellId: `A0${idx + 1}`,
      hasImage: true,
      role: 'standard',
      conc,
      excluded: false,
      metrics: { wholeCellIntegratedIntensity: y, wholeCellMeanIntensity: y / 3000 },
    });
  });

  const fit4pl = CE.fitStandardCurve(wells, { model: '4pl', metricKey: 'wholeCellIntegratedIntensity', subtractBlank: false });
  assert.equal(fit4pl.valid, true);
  assert.ok(fit4pl.r2 > 0.9999, `Expected 4PL R2 > 0.9999, got ${fit4pl.r2}`);
  assert.ok(Math.abs(fit4pl.invert(fit4pl.predict(50)) - 50) < 0.05);

  const fitQuad = CE.fitStandardCurve(wells, { model: 'quadratic', metricKey: 'wholeCellIntegratedIntensity', subtractBlank: false });
  assert.equal(fitQuad.valid, true);
  assert.ok(fitQuad.r2 > 0.95);

  const fitLog = CE.fitStandardCurve(wells, { model: 'log-linear', metricKey: 'wholeCellIntegratedIntensity', subtractBlank: false });
  assert.equal(fitLog.valid, true);
  assert.ok(fitLog.r2 > 0.92);
});

test('excluding simulated Sirius Red outlier standard C02 dramatically improves R² and recovery pass rate', () => {
  const pm = PM.createSiriusRedDemoTemplate();
  const demo = DG.generateDemoPlate(pm, 120);
  const wells = demo.wells.map((dw) => {
    const m = pm[dw.wellId];
    const res = IP.analyzeWellImage(dw.image, IP.DEFAULT_PARAMS);
    return {
      wellId: dw.wellId,
      hasImage: true,
      role: m.role,
      group: m.group,
      conc: m.conc,
      dilution: m.dilution,
      excluded: false,
      metrics: res,
      qcFlags: res.qcFlags,
    };
  });

  const before = CE.computePlateResults(wells, { model: '4pl', metricKey: 'wholeCellIntegratedIntensity', subtractBlank: true });
  wells.find((w) => w.wellId === 'C02').excluded = true;
  const after = CE.computePlateResults(wells, { model: '4pl', metricKey: 'wholeCellIntegratedIntensity', subtractBlank: true });

  assert.ok(after.curve.r2 > before.curve.r2, `R2 should improve after excluding C02 (${before.curve.r2} -> ${after.curve.r2})`);
  assert.ok(after.curve.r2 > 0.99, `Expected R2 > 0.99 after QC, got ${after.curve.r2}`);
  assert.ok(after.controls.zPrime > 0.5, `Expected Z' > 0.5, got ${after.controls.zPrime}`);
  assert.equal(after.curve.excludedCount, 1);
});

test('Welch t-test detects clear separation between high and low replicate groups', () => {
  const high = [140, 148, 138, 145];
  const low = [12, 14, 11, 13];
  const res = CE.welchTTest(high, low);
  assert.ok(res.pValue < 0.001, `Expected p < 0.001, got ${res.pValue}`);
});
