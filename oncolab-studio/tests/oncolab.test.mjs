import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Pharma = require('../js/pharma.js');
const Synergy = require('../js/synergy.js');
const Tools = require('../js/tools.js');
const Export = require('../js/export.js');

test('4PL nonlinear regression recovers exact IC50 and flags inactive / partial curves honestly', () => {
  const concs = [0.003, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0, 30.0];
  const trueIc50 = 0.25;
  const ys = concs.map((c) => 5 + 95 / (1 + Math.pow(c / trueIc50, 1.4)));
  const fit = Pharma.fit4PL(concs, ys, { decreasing: true });
  assert.equal(fit.converged, true);
  assert.ok(fit.rSquared > 0.999);
  assert.ok(Math.abs(Math.log10(fit.relativeIc50.value) - Math.log10(trueIc50)) < 0.03);

  // Partial responder plateauing at 62%: Relative IC50 in range, Absolute IC50 not reached
  const partialY = concs.map((c) => 62 + 38 / (1 + Math.pow(c / 0.4, 1.2)));
  const pFit = Pharma.fit4PL(concs, partialY, { decreasing: true });
  assert.equal(pFit.relativeIc50.status, 'in_range');
  assert.equal(pFit.absoluteIc50.status, 'not_reached');

  // Inactive flat curve
  const flatY = concs.map(() => 97);
  const fFit = Pharma.fit4PL(concs, flatY, { decreasing: true });
  assert.equal(fFit.inactive, true);
});

test('Synthetic oncology study computes Plate Z-prime > 0.5 and separates cytotoxic vs cytostatic', () => {
  const rows = Pharma.generateSyntheticOncologyStudy();
  const res = Pharma.analyzePharmacology(rows, { normalization: 'percent_viability', subtractBlank: true });
  assert.ok(res.plateQcs['MDA-MB-231_P1'].zPrime > 0.5);
  const atr = res.series.find((s) => s.compound === 'ONC-101_ATRi' && s.cellLine === 'MDA-MB-231');
  const cdk = res.series.find((s) => s.compound === 'ONC-204_CDK46i' && s.cellLine === 'MCF-7');
  assert.equal(atr.phenotype, 'cytotoxic');
  assert.equal(cdk.phenotype, 'cytostatic');
});

test('Drug Synergy analyzer separates Synergistic, Additive, and Antagonistic 6x6 matrices', () => {
  const pairs = Synergy.generateSyntheticSynergyPairs();
  assert.equal(pairs[0].classification, 'SYNERGISTIC');
  assert.ok(pairs[0].meanBliss > 8);
  assert.equal(pairs[1].classification, 'ADDITIVE');
  assert.ok(Math.abs(pairs[1].meanBliss) < 3);
  assert.equal(pairs[2].classification, 'ANTAGONISTIC');
  assert.ok(pairs[2].meanBliss < -8);
});

test('Plate Designer, Lab Calculator, Power Planner, Antibody Panel, Flow Unmixing & PROTAC DC50', () => {
  // Plate Designer DMSO safety check (100 uM from 10 mM stock = 1.0% DMSO > 0.5%)
  const plateBad = Tools.generatePlateLayout({ format: 96, topConc: 100, stockMm: 10, maxDmsoPct: 0.5 });
  assert.ok(plateBad.dmsoAlerts.length > 0);
  const plateOk = Tools.generatePlateLayout({ format: 384, topConc: 10, stockMm: 10, maxDmsoPct: 0.5 });
  assert.equal(plateOk.wells.length, 384);
  assert.equal(plateOk.dmsoAlerts.length, 0);

  // Lab Calculator
  assert.equal(Tools.calcMolarity(434.47, 10, 1).massMg, 4.345);
  assert.equal(Tools.calcDoublingTime(1000, 4000, 48).doublingTimeH, 24);

  // Power analysis (d=1.5, alpha=0.05, power=0.80 -> n=9 per group)
  const pw = Tools.computePowerCurve(1.5, 0.05, 0.8);
  assert.ok(pw.requiredBioReplicatesPerGroup >= 8 && pw.requiredBioReplicatesPerGroup <= 10);

  // Antibody Panel collision check
  const conflict = Tools.evaluateAntibodyPanel([
    { target: 'A', fluorophore: 'FITC' },
    { target: 'B', fluorophore: 'AF488' },
  ]);
  assert.equal(conflict.status, 'conflict');

  // Flow 2x2 exact spillover unmixing
  const spill = [[1.0, 0.2], [0.02, 1.0]];
  const meas = [[10000 * 1.0 + 120 * 0.02, 10000 * 0.2 + 120 * 1.0]];
  const comp = Tools.compensate2x2(meas, spill);
  assert.ok(Math.abs(comp[0][0] - 10000) < 0.01);
  assert.ok(Math.abs(comp[0][1] - 120) < 0.01);

  // Western Blot PROTAC DC50
  const wb = Tools.analyzeWesternProtac([
    { lane: 1, concentration_uM: 0, target_iod: 40000, loading_iod: 40000 },
    { lane: 2, concentration_uM: 0.003, target_iod: 34000, loading_iod: 40000 },
    { lane: 3, concentration_uM: 0.01, target_iod: 24000, loading_iod: 40000 },
    { lane: 4, concentration_uM: 0.03, target_iod: 12000, loading_iod: 40000 },
    { lane: 5, concentration_uM: 0.1, target_iod: 5500, loading_iod: 40000 },
    { lane: 6, concentration_uM: 1.0, target_iod: 3500, loading_iod: 40000 },
  ]);
  assert.ok(wb.dmaxObservedPct > 90);
  assert.ok(wb.dc50Value > 0.005 && wb.dc50Value < 0.05);

  // Exporters
  const csv = Export.toCsv(['A', 'B'], [[1, 'hello, world']]);
  assert.ok(csv.includes('"hello, world"'));
  const xls = Export.toMultiSheetExcelXml([{ name: 'Metrics', headers: ['IC50'], rows: [[0.12]] }]);
  assert.ok(xls.includes('<Workbook') && xls.includes('0.12'));
});
