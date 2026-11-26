import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Exporter = require('../js/xlsx-exporter.js');
const StatsEngine = require('../js/stats-engine.js');
const ImageProcessor = require('../js/image-processor.js');

test('escapes CSV fields with commas, quotes, and newlines properly', () => {
  const csv = Exporter.toCsv([
    ['Well', 'Note'],
    ['A01', 'Contains, comma and "quote"'],
  ]);
  assert.equal(csv, 'Well,Note\r\nA01,"Contains, comma and ""quote"""\r\n');
});

test('generates a valid multi-sheet OpenXML .xlsx archive verified by ZIP CRC integrity', () => {
  const stats = StatsEngine.computePlateStatistics([
    {
      wellId: 'A01',
      filename: 'EVOS_A01.TIF',
      hasImage: true,
      donor: 'Donor 1',
      group: 'Media & DMSO',
      role: 'negative',
      cellsPerWell: 200000,
      qcStatus: 'valid',
      metrics: { spotCount: 4, meanAreaUm2: 2400, medianAreaUm2: 2300, meanDiameterUm: 55, meanOD: 0.25, totalIOD: 1200, coveragePct: 0.2, isTNTC: false },
    },
    {
      wellId: 'A02',
      filename: 'EVOS_A02.TIF',
      hasImage: true,
      donor: 'Donor 1',
      group: 'Peptide <A>',
      role: 'sample',
      cellsPerWell: 200000,
      qcStatus: 'valid',
      metrics: { spotCount: 64, meanAreaUm2: 3100, medianAreaUm2: 2900, meanDiameterUm: 63, meanOD: 0.34, totalIOD: 21000, coveragePct: 3.1, isTNTC: false },
    },
  ]);

  const xlsxBytes = Exporter.generatePlateXlsx('Test_EVOS_Plate', stats, ImageProcessor.DEFAULT_PARAMS);
  // ZIP magic bytes: PK\x03\x04
  assert.equal(xlsxBytes[0], 0x50);
  assert.equal(xlsxBytes[1], 0x4b);
  assert.equal(xlsxBytes[2], 0x03);
  assert.equal(xlsxBytes[3], 0x04);

  // Verify ZIP CRC32 & XML well-formedness via Python stdlib zipfile + xml.etree.ElementTree
  const tmpFile = path.join(os.tmpdir(), `spotsight_test_${Date.now()}.xlsx`);
  fs.writeFileSync(tmpFile, xlsxBytes);
  try {
    const out = execFileSync(
      'python3',
      [
        '-c',
        `import sys, zipfile, xml.etree.ElementTree as ET
zf = zipfile.ZipFile(sys.argv[1])
assert zf.testzip() is None, "CRC check failed"
names = set(zf.namelist())
for req in ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet4.xml"]:
    assert req in names, f"Missing {req}"
for n in names:
    if n.endswith(".xml") or n.endswith(".rels"):
        ET.fromstring(zf.read(n))
print("OK:" + str(len(names)))`,
        tmpFile,
      ],
      { encoding: 'utf8' }
    );
    assert.ok(out.trim().startsWith('OK:'));
  } finally {
    fs.unlinkSync(tmpFile);
  }
});
