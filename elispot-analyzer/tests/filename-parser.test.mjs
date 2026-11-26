import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FilenameParser = require('../js/filename-parser.js');

test('parses native EVOS M7000 brightfield scan filenames', () => {
  const p1 = FilenameParser.parseWellFromFilename('Scan_Plate_R_p00_0_A01f00d4.TIF');
  assert.equal(p1.wellId, 'A01');
  assert.equal(p1.matchedPattern, 'evos-m7000');
  assert.equal(p1.channel, 'd4');

  const p2 = FilenameParser.parseWellFromFilename('IFNgamma_Plate2_p00_0_H12f00d3.tif');
  assert.equal(p2.wellId, 'H12');
  assert.equal(p2.row, 7);
  assert.equal(p2.col, 11);
});

test('parses stitched well export and generic well filenames', () => {
  assert.equal(FilenameParser.parseWellFromFilename('Plate1_B07_Stitched.tif').wellId, 'B07');
  assert.equal(FilenameParser.parseWellFromFilename('Well_C4_BF.png').wellId, 'C04');
  assert.equal(FilenameParser.parseWellFromFilename('d9.jpg').wellId, 'D09');
  assert.equal(FilenameParser.parseWellFromFilename('A1_Project_G11_color.jpeg').wellId, 'G11');
});

test('parses numeric row/col convention (r03c09)', () => {
  const p = FilenameParser.parseWellFromFilename('plate_r03c09_bf.tif');
  assert.equal(p.wellId, 'C09');
  assert.equal(p.matchedPattern, 'row-col');
});

test('returns null for unrecognized filenames and separates duplicates/unmatched', () => {
  assert.equal(FilenameParser.parseWellFromFilename('calibration_blank.tif'), null);
  assert.equal(FilenameParser.parseWellFromFilename('well_Z99.png'), null);

  const files = [
    { name: 'EVOS_p00_0_A01f00d4.TIF' },
    { name: 'EVOS_p00_0_A01f01d4.TIF' }, // duplicate A01
    { name: 'EVOS_p00_0_B02f00d4.TIF' },
    { name: 'readme_image.png' }, // unmatched
  ];
  const res = FilenameParser.mapFilesToPlate(files);
  assert.equal(res.mapped.size, 2);
  assert.equal(res.duplicates.length, 1);
  assert.equal(res.unmatched.length, 1);
  assert.equal(res.unmatched[0].name, 'readme_image.png');
});
