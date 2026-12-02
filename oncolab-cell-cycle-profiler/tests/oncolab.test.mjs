import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const HarmonyParser = require(path.join(ROOT, 'js', 'harmony-parser.js'));
const DemoGenerator = require(path.join(ROOT, 'js', 'demo-generator.js'));
const AnalysisEngine = require(path.join(ROOT, 'js', 'analysis-engine.js'));
const Pharmacology = require(path.join(ROOT, 'js', 'pharmacology.js'));
const Charts = require(path.join(ROOT, 'js', 'charts.js'));
const Exporter = require(path.join(ROOT, 'js', 'exporter.js'));

test('Harmony parser handles metadata preamble, [Data] marker, malformed numerics, and DNA guardrails', () => {
  const sample = [
    'Application\tHarmony 5.1',
    'Plate Name\tTestPlate',
    '[Data]',
    'Row\tColumn\tField\tObject No\tNuclei - Intensity DAPI Sum\tNuclei - Intensity DAPI Mean\tNuclei - Nucleus Area [µm²]',
    '1\t1\t1\t1\t450000\t2200\t180',
    '1\t1\t1\t2\tBAD_NUM\t2100\t175',
    '1\t1\t1\t1\t460000\t2250\t182',
  ].join('\n');

  const parsed = HarmonyParser.parseHarmonyText(sample);
  assert.equal(parsed.rows.length, 3, 'Must never silently drop malformed or duplicate rows');
  assert.equal(parsed.invalidNumericCells, 1);
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.dataLevel, 'object_level');
  assert.equal(parsed.suggestedMapping.dapiSum, 'Nuclei - Intensity DAPI Sum');

  // DNA Guardrail: refuse multiplying Mean DAPI by µm² area
  const badMap = Object.assign({}, parsed.suggestedMapping, {
    dapiSum: '',
    reconstructFromPxArea: true,
    areaUnit: 'um2',
  });
  const valBad = HarmonyParser.validateMapping(badMap);
  assert.equal(valBad.valid, false);
  assert.equal(valBad.dnaStrategy, 'invalid_unit_reconstruction');

  // DNA Guardrail: refuse Mean DAPI alone without explicit opt-in
  const meanNoOpt = Object.assign({}, parsed.suggestedMapping, {
    dapiSum: '',
    reconstructFromPxArea: false,
    allowMeanDapiFallback: false,
  });
  assert.equal(HarmonyParser.validateMapping(meanNoOpt).valid, false);
});

test('End-to-end 96-well synthetic assay: DNA calibration, classification accuracy, 4PL EC50 & T0 GI50/GR50', () => {
  const demo = DemoGenerator.generateSynthetic96Well(202601);
  const parsed = HarmonyParser.parseHarmonyText(demo.harmonyText);
  assert.equal(parsed.inferredPlateFormat, 96);
  assert.ok(parsed.rows.length > 8000);

  const qc = AnalysisEngine.evaluateQC(parsed.rows, parsed.suggestedMapping, demo.plateMap);
  assert.ok(qc.summary.qcPassRatePct > 95, `Expected >95% QC pass rate, got ${qc.summary.qcPassRatePct}`);

  const cal = AnalysisEngine.calibrateDNA(qc.records, demo.plateMap);
  assert.equal(cal.twoPeakSupported, true);
  assert.ok(Math.abs(cal.g1PeakRaw - 450000) / 450000 < 0.03, `G1 peak accuracy drift too high: ${cal.g1PeakRaw}`);
  assert.ok(cal.g2ToG1Ratio >= 1.8 && cal.g2ToG1Ratio <= 2.15, `Unexpected G2/G1 ratio: ${cal.g2ToG1Ratio}`);

  const thresholds = {};
  for (const m of ['edu', 'ph3', 'cc3']) {
    const est = AnalysisEngine.estimateMarkerThreshold(qc.records, m, demo.plateMap, { transform: 'arcsinh', cofactor: 150 });
    const cand = est.candidates[est.recommendedMethod];
    thresholds[m] = {
      marker: m,
      method: est.recommendedMethod,
      transform: 'arcsinh',
      cofactor: 150,
      thresholdTransformed: cand.thresholdTransformed,
      thresholdRaw: cand.thresholdRaw,
    };
  }

  const cls = AnalysisEngine.classifyCells(qc.records, cal, thresholds);
  let correctPhase = 0;
  let totalValid = 0;
  let correctApop = 0;
  for (let i = 0; i < cls.cells.length; i++) {
    const gt = demo.groundTruth[i];
    if (gt.phase.startsWith('QC_')) continue;
    totalValid++;
    if (cls.cells[i].phase === gt.phase) correctPhase++;
    if (cls.cells[i].apoptotic === gt.apoptotic) correctApop++;
  }
  const phaseAcc = correctPhase / totalValid;
  const apopAcc = correctApop / totalValid;
  assert.ok(phaseAcc > 0.94, `Expected >94% phase accuracy, got ${(phaseAcc * 100).toFixed(2)}%`);
  assert.ok(apopAcc > 0.99, `Expected >99% apoptosis accuracy, got ${(apopAcc * 100).toFixed(2)}%`);

  const summaries = AnalysisEngine.summarizeWellsAndTreatments(cls.cells, demo.plateMap, 'qc_passed');
  // Without T0, GI50 and GR50 MUST be withheld
  const pharmNoT0 = Pharmacology.runPharmacologyAnalysis(summaries.wells, { endpoint: 'pctS', model: '4pl', direction: 'decreasing' });
  assert.equal(pharmNoT0.t0Provided, false);
  const palbo = pharmNoT0.fits.find((f) => f.compound === 'Palbociclib');
  assert.ok(palbo && palbo.fitSucceeded);
  assert.equal(palbo.gi50uM, null);
  assert.equal(palbo.gr50uM, null);
  assert.ok(palbo.relativeEc50uM > 0.04 && palbo.relativeEc50uM < 0.35, `Expected Palbociclib EC50 near 0.12 uM, got ${palbo.relativeEc50uM}`);

  // With explicit T0 baseline, GI50/GR50/GRmax are computed
  const pharmWithT0 = Pharmacology.runPharmacologyAnalysis(summaries.wells, {
    endpoint: 'qcPassedCells',
    model: '4pl',
    direction: 'decreasing',
    t0BaselineCount: demo.t0BaselineCount,
  });
  assert.equal(pharmWithT0.t0Provided, true);
  const stauro = pharmWithT0.fits.find((f) => f.compound === 'Staurosporine');
  assert.ok(stauro && stauro.grmax !== null && stauro.grmax < 0.5);

  // Verify 5-sheet XLSX ZIP export & SVG figure generation
  const xlsxBytes = Exporter.exportFullExcelWorkbook({
    datasetName: demo.name,
    qc,
    dnaCalibration: cal,
    classification: cls,
    summaries,
    pharmacology: pharmNoT0,
  });
  assert.equal(xlsxBytes[0], 0x50, 'XLSX must start with ZIP magic PK');
  assert.equal(xlsxBytes[1], 0x4b, 'XLSX must start with ZIP magic PK');
  assert.ok(xlsxBytes.length > 5000);

  const svg = Charts.buildStackedTreatmentSvg(summaries.treatments);
  assert.ok(svg.startsWith('<svg') && svg.includes('Palbociclib'));
});

test('3D Organoid PDO spatial profiler detects Periphery > Core S-phase and Z-depth attenuation', () => {
  const demo = DemoGenerator.generateSynthetic3DOrganoids(202603);
  const parsed = HarmonyParser.parseHarmonyText(demo.harmonyText);
  const qc = AnalysisEngine.evaluateQC(parsed.rows, parsed.suggestedMapping, demo.plateMap);
  const cal = AnalysisEngine.calibrateDNA(qc.records, demo.plateMap);
  const thresholds = {};
  for (const m of ['edu', 'ph3', 'cc3']) {
    const est = AnalysisEngine.estimateMarkerThreshold(qc.records, m, demo.plateMap, { transform: 'arcsinh', cofactor: 150 });
    const cand = est.candidates[est.recommendedMethod];
    thresholds[m] = { marker: m, method: est.recommendedMethod, transform: 'arcsinh', cofactor: 150, thresholdTransformed: cand.thresholdTransformed, thresholdRaw: cand.thresholdRaw };
  }
  const cls = AnalysisEngine.classifyCells(qc.records, cal, thresholds);
  const spatial = AnalysisEngine.analyze3DOrganoids(cls.cells, demo.plateMap);
  assert.equal(spatial.available, true);
  assert.equal(spatial.organoidCount, 64);
  assert.ok(spatial.radialSummary.peripheryPctS > spatial.radialSummary.corePctS, 'Expected proliferating periphery > core S-phase');
  assert.ok(spatial.zDepthAttenuation.pearsonR < -0.1, `Expected negative Z-depth attenuation correlation, got ${spatial.zDepthAttenuation.pearsonR}`);
});

test('Every DOM id referenced in js/app.js exists in index.html', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  const htmlIds = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]));
  const referenced = Array.from(appJs.matchAll(/\$\('([^']+)'\)/g)).map((m) => m[1]);
  const missing = referenced.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
});
