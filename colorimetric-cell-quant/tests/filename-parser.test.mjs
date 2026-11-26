import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FP = require('../js/filename-parser.js');

test('parses native EVOS M7000 brightfield scan filenames with field and channel', () => {
  const p = FP.parseWellFromFilename('SiriusRed_Plate1_R_p00_0_C04f02d4.TIF');
  assert.equal(p.wellId, 'C04');
  assert.equal(p.row, 2);
  assert.equal(p.col, 3);
  assert.equal(p.field, 2);
  assert.equal(p.channel, 'd4');
  assert.equal(p.matchedPattern, 'evos-m7000');
});

test('parses stitched well tokens and row-column numeric filenames', () => {
  assert.equal(FP.parseWellFromFilename('Plate1_B12_Stitched.tif').wellId, 'B12');
  assert.equal(FP.parseWellFromFilename('Well_h1_BF.png').wellId, 'H01');
  assert.equal(FP.parseWellFromFilename('r03c09_color.jpg').wellId, 'C09');
  assert.equal(FP.parseWellFromFilename('notes_readme.txt'), null);
});

test('groups multi-field EVOS M7000 files per well', () => {
  const files = [
    { name: 'Scan_p00_0_A01f00d4.TIF' },
    { name: 'Scan_p00_0_A01f01d4.TIF' },
    { name: 'Scan_p00_0_A01f02d4.TIF' },
    { name: 'Scan_p00_0_B02f00d4.TIF' },
    { name: 'PlateMetadata.xml' },
  ];
  const res = FP.mapFilesToPlate(files);
  assert.equal(res.mapped.size, 2);
  assert.equal(res.fieldsByWell.get('A01').length, 3);
  assert.equal(res.fieldsByWell.get('B02').length, 1);
  assert.equal(res.multiFieldWells, 1);
  assert.equal(res.unmatched.length, 1);
});
