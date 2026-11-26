import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TD = require('../js/tiff-decoder.js');
const DG = require('../js/demo-generator.js');

test('encodes and decodes an 8-bit RGB Sirius Red EVOS TIFF losslessly', async () => {
  const img = DG.generateSiriusRedWellImage({ conc: 100, size: 64, seed: 123 });
  const tiffBuf = TD.encodeTiffRGB(img.width, img.height, img.rgba);

  assert.equal(TD.isTiffBuffer(tiffBuf), true);
  const decoded = await TD.decodeTiff(tiffBuf);
  assert.equal(decoded.width, img.width);
  assert.equal(decoded.height, img.height);
  assert.equal(decoded.rgba.length, img.width * img.height * 4);

  for (let i = 0; i < img.rgba.length; i++) {
    assert.equal(decoded.rgba[i], img.rgba[i]);
  }
});

test('decodes PackBits RLE payload accurately', () => {
  // 0xFE (-2 -> repeat 3x 0xAA), 0x01 (copy 2 literal bytes: 0x11, 0x22)
  const input = new Uint8Array([0xfe, 0xaa, 0x01, 0x11, 0x22]);
  const out = TD.decodePackBits(input, 5);
  assert.deepEqual([...out], [0xaa, 0xaa, 0xaa, 0x11, 0x22]);
});

test('rejects non-TIFF buffers safely', () => {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
  assert.equal(TD.isTiffBuffer(pngHeader), false);
});
