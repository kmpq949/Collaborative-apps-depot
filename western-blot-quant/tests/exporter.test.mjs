import test from 'node:test';
import assert from 'node:assert/strict';

import BlotEngine from '../js/blot-engine.js';
import DemoGenerator from '../js/demo-generator.js';
import Exporter from '../js/exporter.js';

function makeSampleExportState() {
  const demo = DemoGenerator.generateLicorFluorescentKnockdown();
  const res = BlotEngine.runFullAnalysis(demo.rawGray, demo.width, demo.height, {
    polarity: 'bright-on-dark',
    maxPossible: demo.maxPossible,
    roi: demo.suggestedRoi,
    bgRoi: demo.suggestedBgRoi,
  });
  return {
    imageMeta: {
      fileName: demo.fileName,
      width: demo.width,
      height: demo.height,
      bitsPerSample: 16,
      maxPossible: 65535,
    },
    demoId: demo.demoId,
    channel: 'gray',
    polarityMode: 'auto',
    polarity: 'bright-on-dark',
    transform: { rotate90: 0, flipH: false, flipV: false, fineAngleDeg: 0 },
    roi: demo.suggestedRoi,
    bgRoi: demo.suggestedBgRoi,
    params: BlotEngine.DEFAULT_PARAMS,
    normConfig: { mode: 'row', loadingRowId: res.rows[1].id, loadingRowName: 'β-Actin' },
    lanes: res.lanes,
    rows: res.rows,
    bands: res.bands,
    perRowResults: res.perRowResults,
    groupStats: res.groupStats,
  };
}

test('CSV export contains header and one row per quantified band', () => {
  const st = makeSampleExportState();
  const csv = Exporter.generateCSV(st);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, st.bands.length + 1);
  assert.match(lines[0], /Net Volume \(Bg-Sub\)/);
  assert.match(lines[0], /Saturation QC/);
});

test('Multi-sheet XLSX export produces valid ZIP/OOXML workbook with all 4 worksheets', () => {
  const st = makeSampleExportState();
  const bytes = Exporter.generateXLSX(st);
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 2500);
  // ZIP magic PK\x03\x04
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);

  const text = new TextDecoder().decode(bytes);
  assert.match(text, /Band Quantification/);
  assert.match(text, /Normalized &amp; Fold Change/);
  assert.match(text, /Group Summary Stats/);
  assert.match(text, /Analysis Audit/);
  assert.match(text, /xl\/worksheets\/sheet4\.xml/);
});

test('JSON session serialize/parse roundtrip preserves geometry and settings', () => {
  const st = makeSampleExportState();
  const json = Exporter.serializeSession(st);
  const parsed = Exporter.parseSession(json);
  assert.equal(parsed.schema, 'blotquant-session-v1');
  assert.equal(parsed.lanes.length, st.lanes.length);
  assert.equal(parsed.bands.length, st.bands.length);
  assert.equal(parsed.polarity, 'bright-on-dark');
});
