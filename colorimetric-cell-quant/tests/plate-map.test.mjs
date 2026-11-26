import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../js/plate-map.js');

test('Sirius Red demo template populates all 96 wells with standards, blanks, controls, and samples', () => {
  const map = PM.createSiriusRedDemoTemplate();
  assert.equal(Object.keys(map).length, 96);
  const stds = Object.values(map).filter((w) => w.role === 'standard');
  const blanks = Object.values(map).filter((w) => w.role === 'blank');
  const pos = Object.values(map).filter((w) => w.role === 'positive');
  const neg = Object.values(map).filter((w) => w.role === 'negative');
  assert.equal(stds.length, 14);
  assert.equal(blanks.length, 2);
  assert.equal(pos.length, 4);
  assert.equal(neg.length, 4);
});

test('serial dilution generator fills duplicate downward dilution series with blank last step', () => {
  const map = PM.createEmptyPlateMap();
  const sel = ['A01', 'A02', 'B01', 'B02', 'C01', 'C02', 'D01', 'D02'];
  PM.applySerialDilution(map, sel, { topConc: 100, factor: 2, direction: 'down', includeZeroLast: true });
  assert.equal(map.A01.conc, 100);
  assert.equal(map.A02.conc, 100);
  assert.equal(map.B01.conc, 50);
  assert.equal(map.C01.conc, 25);
  assert.equal(map.D01.role, 'blank');
  assert.equal(map.D01.conc, 0);
});

test('plate map CSV export and import round-trips cleanly', () => {
  const orig = PM.createSiriusRedDemoTemplate();
  const csv = PM.exportPlateMapCSV(orig);
  const { plateMap, importedCount } = PM.parsePlateMapCSV(csv);
  assert.equal(importedCount, 96);
  assert.equal(plateMap.A01.role, 'standard');
  assert.equal(plateMap.A01.conc, 200);
  assert.equal(plateMap.E03.role, 'positive');
  assert.equal(plateMap.A04.group, orig.A04.group);
});
