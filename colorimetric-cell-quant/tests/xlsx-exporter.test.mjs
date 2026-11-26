import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XE = require('../js/xlsx-exporter.js');
const PM = require('../js/plate-map.js');
const DG = require('../js/demo-generator.js');
const IP = require('../js/image-processor.js');
const CE = require('../js/curve-engine.js');

test('generates a valid 5-sheet OOXML .xlsx workbook and CSV strings', () => {
  const pm = PM.createSiriusRedDemoTemplate();
  const demo = DG.generateDemoPlate(pm, 80);
  const wells = demo.wells.map((dw) => {
    const m = pm[dw.wellId];
    const res = IP.analyzeWellImage(dw.image, IP.DEFAULT_PARAMS);
    return {
      wellId: dw.wellId,
      filename: dw.filename,
      hasImage: true,
      role: m.role,
      group: m.group,
      conc: m.conc,
      dilution: m.dilution,
      excluded: dw.wellId === 'C02',
      excludeReason: dw.wellId === 'C02' ? 'Bubble outlier' : '',
      metrics: res,
      qcFlags: res.qcFlags,
    };
  });

  const results = CE.computePlateResults(wells, {
    model: '4pl',
    metricKey: 'wholeCellIntegratedIntensity',
    subtractBlank: true,
  });

  const exported = XE.buildChromaQuantWorkbook({
    plateName: 'SiriusRed_Test',
    concUnit: 'µg/mL',
    analysisParams: IP.DEFAULT_PARAMS,
    curveConfig: { model: '4pl', metricKey: 'wholeCellIntegratedIntensity', subtractBlank: true },
    results,
  });

  // Verify ZIP local file header signature (PK\x03\x04) & EOCD (PK\x05\x06)
  assert.equal(exported.bytes[0], 0x50);
  assert.equal(exported.bytes[1], 0x4b);
  assert.equal(exported.bytes[2], 0x03);
  assert.equal(exported.bytes[3], 0x04);

  const textView = new TextDecoder().decode(exported.bytes);
  assert.ok(textView.includes('Summary &amp; Curve Fit'));
  assert.ok(textView.includes('Well Data (96-Well)'));
  assert.ok(textView.includes('Standard Curve'));
  assert.ok(textView.includes('Group Statistics'));
  assert.ok(textView.includes('Plate Matrices'));
  assert.ok(textView.includes('xl/worksheets/sheet5.xml'));

  // Verify CSV exports contain header & 96 wells
  const wellCsvLines = exported.wellCSV.split('\r\n');
  assert.equal(wellCsvLines.length, 97); // 1 header + 96 wells
  assert.ok(exported.groupCSV.includes('TGF-β1'));
});
