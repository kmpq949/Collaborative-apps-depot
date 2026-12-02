import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const PlateGeometry = require('../js/plate-geometry.js');
const CVEngine = require('../js/cv-engine.js');
const StatsEngine = require('../js/stats-engine.js');
const DemoGenerator = require('../js/demo-generator.js');
const Charts = require('../js/charts.js');
const Exporter = require('../js/exporter.js');
const TiffDecoder = require('../js/tiff-decoder.js');

test('PlateGeometry computes standard 6-well and 12-well layouts & calibration', () => {
  const g6 = PlateGeometry.createDefaultGrid(960, 640, '6-well');
  const w6 = PlateGeometry.computeWells(g6);
  assert.equal(w6.length, 6);
  assert.deepEqual(
    w6.map((w) => w.id),
    ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']
  );

  const cal6 = PlateGeometry.getCalibration(g6);
  assert.ok(cal6.mmPerPx > 0 && cal6.mmPerPx < 1);
  assert.equal(cal6.wellDiameterMm, 34.8);

  const g12 = PlateGeometry.createDefaultGrid(960, 660, '12-well');
  const w12 = PlateGeometry.computeWells(g12);
  assert.equal(w12.length, 12);
  assert.equal(w12[0].id, 'A1');
  assert.equal(w12[11].id, 'C4');
  assert.ok(w12[0].innerRadius < w12[0].outerRadius);
});

test('PlateGeometry auto-detects 6-well and 12-well plates accurately from synthetic scans', () => {
  const demo6 = DemoGenerator.generateSixWellClonogenicDemo(60421);
  const det6 = PlateGeometry.autoDetectPlateGrid(demo6.rgba, demo6.width, demo6.height, '6-well');
  assert.equal(det6.detected, true);
  assert.ok(det6.confidence > 0.25, `expected confidence > 0.25, got ${det6.confidence}`);
  assert.ok(Math.abs(det6.grid.centerX - demo6.trueGrid.centerX) < 10, '6-well centerX within 10px');
  assert.ok(Math.abs(det6.grid.centerY - demo6.trueGrid.centerY) < 10, '6-well centerY within 10px');
  assert.ok(Math.abs(det6.grid.pitchX - demo6.trueGrid.pitchX) < 14, '6-well pitchX within 14px');
  assert.ok(Math.abs(det6.grid.wellRadius - demo6.trueGrid.wellRadius) < 10, '6-well radius within 10px');

  const demo12 = DemoGenerator.generateTwelveWellSurvivalDemo(12889);
  const det12 = PlateGeometry.autoDetectPlateGrid(demo12.rgba, demo12.width, demo12.height, '12-well');
  assert.equal(det12.detected, true);
  assert.ok(Math.abs(det12.grid.centerX - demo12.trueGrid.centerX) < 10, '12-well centerX within 10px');
  assert.ok(Math.abs(det12.grid.centerY - demo12.trueGrid.centerY) < 10, '12-well centerY within 10px');
  assert.ok(Math.abs(det12.grid.pitchX - demo12.trueGrid.pitchX) < 12, '12-well pitchX within 12px');
  assert.ok(Math.abs(det12.grid.wellRadius - demo12.trueGrid.wellRadius) < 9, '12-well radius within 9px');
});

test('CVEngine spectral unmixing rejects neutral gray shadows relative to purple crystal violet', () => {
  const bg = [240, 240, 240];
  // Neutral gray shadow (equal drop across R, G, B)
  const odShadow = CVEngine.pixelSignal(170, 170, 170, bg[0], bg[1], bg[2], 'cv-spectral');
  const odGreenShadow = CVEngine.pixelSignal(170, 170, 170, bg[0], bg[1], bg[2], 'green-od');
  assert.ok(odShadow < odGreenShadow * 0.55, 'spectral mode should strongly suppress neutral gray shadow');

  // Crystal violet stained pixel (strong green absorption, higher blue transmission)
  const odViolet = CVEngine.pixelSignal(150, 90, 195, bg[0], bg[1], bg[2], 'cv-spectral');
  assert.ok(odViolet > odShadow * 4.5, 'purple crystal violet must score far higher than gray shadow');
});

test('CVEngine + StatsEngine quantify 6-well clonogenic dose-response, PE/SF, and IC50', () => {
  const demo = DemoGenerator.generateSixWellClonogenicDemo(60421);
  const wells = PlateGeometry.computeWells(demo.trueGrid);
  const cal = PlateGeometry.getCalibration(demo.trueGrid);
  const analysis = CVEngine.analyzePlate(
    { width: demo.width, height: demo.height, data: demo.rgba },
    wells,
    demo.plateMap,
    cal,
    demo.recommendedParams
  );
  const stats = StatsEngine.computeStatistics(analysis, 'areaPct');

  const byId = Object.fromEntries(stats.wells.map((w) => [w.id, w]));

  // Blank well B3 must stay near zero
  assert.ok(byId.B3.areaPct < 0.8, `Blank well areaPct should be <0.8%, got ${byId.B3.areaPct}`);
  assert.equal(byId.B3.colonyCount, 0, 'Blank well should have 0 colonies');

  // Monotonic decrease in % area, integrated OD, and colony count with increasing Cisplatin dose
  assert.ok(byId.A1.colonyCount > byId.A2.colonyCount, 'A1 > A2 colonies');
  assert.ok(byId.A2.colonyCount > byId.A3.colonyCount, 'A2 > A3 colonies');
  assert.ok(byId.A3.colonyCount > byId.B1.colonyCount, 'A3 > B1 colonies');
  assert.ok(byId.B1.colonyCount > byId.B2.colonyCount, 'B1 > B2 colonies');

  assert.ok(byId.A1.integratedOD > byId.A2.integratedOD);
  assert.ok(byId.A2.integratedOD > byId.A3.integratedOD);
  assert.ok(byId.A3.integratedOD > byId.B1.integratedOD);
  assert.ok(byId.B1.integratedOD > byId.B2.integratedOD);

  // Plating efficiency & Surviving Fraction checks
  assert.ok(Math.abs(byId.A1.survivingFraction - 1.0) < 1e-6, 'Control SF should equal 1.0');
  assert.ok(byId.B2.survivingFraction < 0.2, '10 uM SF should be < 0.2');

  // 4PL Dose-response IC50 recovery
  assert.ok(stats.doseResponse, 'Should fit 4PL dose-response curve');
  assert.ok(stats.doseResponse.r2 > 0.9, `Expected R² > 0.9, got ${stats.doseResponse.r2}`);
  assert.ok(stats.doseResponse.ic50 > 0.4 && stats.doseResponse.ic50 < 4.5, `IC50 in realistic range: ${stats.doseResponse.ic50}`);
});

test('CVEngine protects confluent 12-well monolayers and Welch t-test detects drug cytotoxicity', () => {
  const demo = DemoGenerator.generateTwelveWellSurvivalDemo(12889);
  const wells = PlateGeometry.computeWells(demo.trueGrid);
  const cal = PlateGeometry.getCalibration(demo.trueGrid);
  const analysis = CVEngine.analyzePlate(
    { width: demo.width, height: demo.height, data: demo.rgba },
    wells,
    demo.plateMap,
    cal,
    demo.recommendedParams
  );
  const stats = StatsEngine.computeStatistics(analysis, 'areaPct');

  assert.equal(stats.groups.length, 4);
  const [gVeh, g10, g50, g250] = stats.groups;

  // Confluent vehicle wells must remain > 75% covered (proving confluent background protection works!)
  assert.ok(gVeh.areaPctMean > 75, `Vehicle confluent wells should be >75%, got ${gVeh.areaPctMean}`);
  assert.ok(gVeh.areaPctMean > g10.areaPctMean, 'Vehicle > 10 nM');
  assert.ok(g10.areaPctMean > g50.areaPctMean, '10 nM > 50 nM');
  assert.ok(g50.areaPctMean > g250.areaPctMean, '50 nM > 250 nM');
  assert.ok(g250.areaPctMean < 18, `250 nM should be sparse (<18%), got ${g250.areaPctMean}`);

  // Welch's t-test significance vs Vehicle (n=3 per group)
  assert.ok(g50.welch.pValue != null && g50.welch.pValue < 0.01, `50 nM p-value should be <0.01, got ${g50.welch.pValue}`);
  assert.ok(g250.welch.pValue != null && g250.welch.pValue < 0.005, `250 nM p-value should be <0.005, got ${g250.welch.pValue}`);

  // 4PL IC50 recovery
  assert.ok(stats.doseResponse && stats.doseResponse.r2 > 0.92);
  assert.ok(stats.doseResponse.ic50 > 8 && stats.doseResponse.ic50 < 80, `Expected Paclitaxel IC50 ~15-50 nM, got ${stats.doseResponse.ic50}`);
});

test('Watershed splitting separates two touching synthetic colonies', () => {
  const w = 180;
  const h = 180;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 240;
    rgba[i * 4 + 1] = 240;
    rgba[i * 4 + 2] = 240;
    rgba[i * 4 + 3] = 255;
  }

  // Paint two touching circular purple colonies (radius 18, centers 28 px apart -> overlapping neck)
  const centers = [
    [76, 90, 18],
    [104, 90, 18],
  ];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let stained = false;
      for (const [cx, cy, r] of centers) {
        if (Math.hypot(x - cx, y - cy) <= r) {
          stained = true;
          break;
        }
      }
      if (stained) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 110;
        rgba[idx + 1] = 45;
        rgba[idx + 2] = 155;
      }
    }
  }

  const fakeWell = [{ id: 'A1', row: 0, col: 0, cx: 90, cy: 90, outerRadius: 80, innerRadius: 74 }];
  const cal = { mmPerPx: 0.2, mm2PerPx2: 0.04 };
  const plateMap = { A1: { role: 'control', condition: 'Ctrl', excluded: false } };

  const resNoSplit = CVEngine.analyzePlate({ width: w, height: h, data: rgba }, fakeWell, plateMap, cal, {
    thresholdMethod: 'manual',
    manualThreshold: 0.15,
    splitColonies: false,
    minColonyAreaMm2: 0.5,
  });
  assert.equal(resNoSplit.wells[0].colonyCount, 1, 'Without watershed, touching pair is 1 component');

  const resSplit = CVEngine.analyzePlate({ width: w, height: h, data: rgba }, fakeWell, plateMap, cal, {
    thresholdMethod: 'manual',
    manualThreshold: 0.15,
    splitColonies: true,
    watershedSensitivity: 6,
    minColonyAreaMm2: 0.5,
  });
  assert.equal(resSplit.wells[0].colonyCount, 2, 'With watershed, touching pair splits into 2 colonies');
});

test('Charts, Exporter (.xlsx, CSV, JSON), and RGB TIFF decoder round-trip cleanly', async () => {
  const demo = DemoGenerator.generateSixWellClonogenicDemo(60421);
  const wells = PlateGeometry.computeWells(demo.trueGrid);
  const cal = PlateGeometry.getCalibration(demo.trueGrid);
  const analysis = CVEngine.analyzePlate(
    { width: demo.width, height: demo.height, data: demo.rgba },
    wells,
    demo.plateMap,
    cal,
    demo.recommendedParams
  );
  const stats = StatsEngine.computeStatistics(analysis, 'areaPct');

  // Verify SVG chart generators
  const histSvg = Charts.renderWellHistogramSvg(stats.wells[0], analysis.thresholdUsed);
  const grpSvg = Charts.renderGroupComparisonSvg(stats, 'areaPct', 'Area Covered', '%');
  const drSvg = Charts.renderDoseResponseSvg(stats);
  const colSvg = Charts.renderColonySizeHistSvg(analysis.colonies);
  assert.ok(histSvg.includes('<svg') && grpSvg.includes('<svg') && drSvg.includes('<svg') && colSvg.includes('<svg'));

  const mockState = {
    imageMeta: { name: 'demo6.png', width: demo.width, height: demo.height },
    demoId: demo.id,
    grid: demo.trueGrid,
    params: demo.recommendedParams,
    plateMap: demo.plateMap,
    display: { viewMode: 'composite', maskOpacity: 0.45 },
    activeMetric: 'areaPct',
    analysis,
    stats,
  };

  // Multi-sheet XLSX
  const xlsxBytes = Exporter.buildXlsxWorkbook(mockState);
  assert.ok(xlsxBytes instanceof Uint8Array && xlsxBytes.length > 1500);
  assert.equal(xlsxBytes[0], 0x50); // 'P'
  assert.equal(xlsxBytes[1], 0x4b); // 'K'
  const xlsxStr = new TextDecoder().decode(xlsxBytes);
  assert.ok(xlsxStr.includes('Well Results'));
  assert.ok(xlsxStr.includes('Group Summary &amp; Stats'));
  assert.ok(xlsxStr.includes('Colony Catalog'));
  assert.ok(xlsxStr.includes('Analysis Audit'));

  // CSV
  const csv = Exporter.buildWellCsv(mockState);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 7, '1 header + 6 well rows');

  // Session JSON round-trip
  const jsonStr = Exporter.serializeSession(mockState);
  const parsed = Exporter.parseSession(jsonStr);
  assert.equal(parsed.schema, 'crystalplate-session-v1');
  assert.equal(parsed.grid.format, '6-well');

  // RGB TIFF round-trip
  const smallW = 16;
  const smallH = 12;
  const smallRgba = new Uint8ClampedArray(smallW * smallH * 4);
  for (let i = 0; i < smallW * smallH; i++) {
    smallRgba[i * 4] = 120;
    smallRgba[i * 4 + 1] = 60;
    smallRgba[i * 4 + 2] = 175;
    smallRgba[i * 4 + 3] = 255;
  }
  const tiffBuf = TiffDecoder.encodeTiffRGB(smallW, smallH, smallRgba);
  assert.equal(TiffDecoder.isTiffBuffer(tiffBuf), true);
  const decoded = await TiffDecoder.decodeTiff(tiffBuf);
  assert.equal(decoded.width, smallW);
  assert.equal(decoded.height, smallH);
  assert.equal(decoded.rgba[0], 120);
  assert.equal(decoded.rgba[1], 60);
  assert.equal(decoded.rgba[2], 175);
});

test('DOM integrity: every element ID referenced in js/app.js exists in index.html', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'js/app.js'), 'utf8');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

  // Extract the ids array inside cacheDom()
  const cacheMatch = appJs.match(/function cacheDom\(\)\s*\{\s*const ids = \[([\s\S]*?)\];/);
  assert.ok(cacheMatch, 'cacheDom() ids list should exist in js/app.js');

  const appIds = [...cacheMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(appIds.length > 40, `Expected >40 cached DOM IDs, found ${appIds.length}`);

  const missing = appIds.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `Missing HTML IDs referenced in app.js: ${missing.join(', ')}`);
});
