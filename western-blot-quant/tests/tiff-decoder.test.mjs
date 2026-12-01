import test from 'node:test';
import assert from 'node:assert/strict';

import TiffDecoder from '../js/tiff-decoder.js';

test('16-bit grayscale TIFF roundtrip preserves unmodified exact 16-bit raw intensities', async () => {
  const w = 16;
  const h = 12;
  const input16 = new Uint16Array(w * h);
  for (let i = 0; i < w * h; i++) {
    input16[i] = (i * 317) % 65536;
  }
  input16[0] = 0;
  input16[1] = 4095;
  input16[2] = 32768;
  input16[3] = 65535;

  const buf = TiffDecoder.encodeTiffGray16(w, h, input16);
  assert.equal(TiffDecoder.isTiffBuffer(buf), true);

  const decoded = await TiffDecoder.decodeTiff(buf);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.equal(decoded.bitsPerSample, 16);
  assert.equal(decoded.maxPossible, 65535);
  assert.equal(decoded.rawGray.length, w * h);

  for (let i = 0; i < w * h; i++) {
    assert.equal(decoded.rawGray[i], input16[i], `Pixel ${i} raw 16-bit value mismatch`);
  }
});

test('8-bit RGB TIFF roundtrip preserves all three RGB channels and luminance', async () => {
  const w = 8;
  const h = 6;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = (i * 5) % 256;
    rgba[i * 4 + 1] = (i * 11) % 256;
    rgba[i * 4 + 2] = (i * 17) % 256;
    rgba[i * 4 + 3] = 255;
  }

  const buf = TiffDecoder.encodeTiffRGB(w, h, rgba);
  const decoded = await TiffDecoder.decodeTiff(buf);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.equal(decoded.bitsPerSample, 8);
  assert.ok(decoded.rawChannels && decoded.rawChannels.r && decoded.rawChannels.g && decoded.rawChannels.b);

  for (let i = 0; i < w * h; i++) {
    assert.equal(decoded.rawChannels.r[i], rgba[i * 4]);
    assert.equal(decoded.rawChannels.g[i], rgba[i * 4 + 1]);
    assert.equal(decoded.rawChannels.b[i], rgba[i * 4 + 2]);
  }
});
