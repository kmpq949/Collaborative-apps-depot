import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const TiffDecoder = require('../js/tiff-decoder.js');

/**
 * Helper to build custom synthetic TIFF buffers (16-bit, PackBits, Deflate, Big-Endian, etc.)
 */
function buildCustomTiff({ width, height, bps = 8, spp = 1, photometric = 1, compression = 1, littleEndian = true, payload }) {
  const numEntries = 10;
  const headerSize = 8;
  const ifdSize = 2 + numEntries * 12 + 4;
  const extraBpsBytes = spp > 1 ? spp * 2 : 0;
  const pixelOffset = headerSize + ifdSize + extraBpsBytes;
  const totalSize = pixelOffset + payload.length;

  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const out = new Uint8Array(buf);

  if (littleEndian) {
    out[0] = 0x49;
    out[1] = 0x49;
  } else {
    out[0] = 0x4d;
    out[1] = 0x4d;
  }
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, 8, littleEndian);

  let pos = 8;
  view.setUint16(pos, numEntries, littleEndian);
  pos += 2;

  const bpsOffset = headerSize + ifdSize;

  function writeEntry(tag, type, count, value) {
    view.setUint16(pos, tag, littleEndian);
    view.setUint16(pos + 2, type, littleEndian);
    view.setUint32(pos + 4, count, littleEndian);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, value, littleEndian);
    } else {
      view.setUint32(pos + 8, value, littleEndian);
    }
    pos += 12;
  }

  writeEntry(256, 4, 1, width);
  writeEntry(257, 4, 1, height);
  writeEntry(258, 3, spp, spp > 1 ? bpsOffset : bps);
  writeEntry(259, 3, 1, compression);
  writeEntry(262, 3, 1, photometric);
  writeEntry(273, 4, 1, pixelOffset);
  writeEntry(277, 3, 1, spp);
  writeEntry(278, 4, 1, height);
  writeEntry(279, 4, 1, payload.length);
  writeEntry(284, 3, 1, 1);

  view.setUint32(pos, 0, littleEndian);

  if (spp > 1) {
    for (let i = 0; i < spp; i++) {
      view.setUint16(bpsOffset + i * 2, bps, littleEndian);
    }
  }

  out.set(payload, pixelOffset);
  return buf;
}

test('encodes and decodes 8-bit RGB uncompressed TIFF losslessly', async () => {
  const width = 16;
  const height = 12;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = (i * 7) % 256;
    rgba[i * 4 + 1] = (i * 13) % 256;
    rgba[i * 4 + 2] = (i * 29) % 256;
    rgba[i * 4 + 3] = 255;
  }

  const tiffBuf = TiffDecoder.encodeTiffRGB(width, height, rgba);
  assert.equal(TiffDecoder.isTiffBuffer(tiffBuf), true);

  const decoded = await TiffDecoder.decodeTiff(tiffBuf);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.bitsPerSample, 8);
  assert.deepEqual(decoded.rgba, rgba);
});

test('decodes 12-bit-in-16-bit EVOS grayscale TIFF with proper dynamic range scaling', async () => {
  const width = 8;
  const height = 4;
  const payload = new Uint8Array(width * height * 2);
  const dv = new DataView(payload.buffer);
  for (let i = 0; i < width * height; i++) {
    // Values in 12-bit EVOS range 0..4095
    dv.setUint16(i * 2, i === 0 ? 0 : i === 1 ? 4095 : 2048, true);
  }

  const tiffBuf = buildCustomTiff({ width, height, bps: 16, spp: 1, photometric: 1, compression: 1, payload });
  const decoded = await TiffDecoder.decodeTiff(tiffBuf);
  assert.equal(decoded.rgba[0], 0);
  assert.equal(decoded.rgba[4], 255);
  assert.ok(decoded.rgba[8] >= 126 && decoded.rgba[8] <= 129);
});

test('decodes Big-Endian WhiteIsZero TIFF correctly', async () => {
  const payload = new Uint8Array([0, 255, 100, 200]);
  const tiffBuf = buildCustomTiff({
    width: 2,
    height: 2,
    bps: 8,
    spp: 1,
    photometric: 0, // WhiteIsZero -> invert
    compression: 1,
    littleEndian: false,
    payload,
  });

  const decoded = await TiffDecoder.decodeTiff(tiffBuf);
  assert.equal(decoded.rgba[0], 255);
  assert.equal(decoded.rgba[4], 0);
  assert.equal(decoded.rgba[8], 155);
  assert.equal(decoded.rgba[12], 55);
});

test('decodes PackBits compressed TIFF', async () => {
  // 4x1 grayscale: [50, 50, 50, 200] -> PackBits: -2 (repeat 3x) 50, 0 (literal 1) 200
  const payload = new Uint8Array([254, 50, 0, 200]);
  const tiffBuf = buildCustomTiff({
    width: 4,
    height: 1,
    bps: 8,
    spp: 1,
    photometric: 1,
    compression: 32773,
    payload,
  });

  const decoded = await TiffDecoder.decodeTiff(tiffBuf);
  assert.deepEqual([decoded.rgba[0], decoded.rgba[4], decoded.rgba[8], decoded.rgba[12]], [50, 50, 50, 200]);
});

test('decodes Deflate (zlib) compressed TIFF', async () => {
  const raw = new Uint8Array([10, 40, 90, 140, 190, 240]);
  const compressed = new Uint8Array(zlib.deflateSync(raw));
  const tiffBuf = buildCustomTiff({
    width: 3,
    height: 2,
    bps: 8,
    spp: 1,
    photometric: 1,
    compression: 8,
    payload: compressed,
  });

  const decoded = await TiffDecoder.decodeTiff(tiffBuf);
  const vals = Array.from({ length: 6 }, (_, i) => decoded.rgba[i * 4]);
  assert.deepEqual(vals, [10, 40, 90, 140, 190, 240]);
});

test('decodes standard TIFF MSB-first LZW stream', () => {
  // Hand-encoded MSB-first 9-bit LZW for [65, 66, 65, 66]:
  // Codes: CLEAR(256), 65, 66, 258(AB), EOI(257)
  const codes = [256, 65, 66, 258, 257];
  const bits = codes.map((c) => c.toString(2).padStart(9, '0')).join('');
  const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const bytes = new Uint8Array(padded.length / 8);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 8, i * 8 + 8), 2);
  }
  const decoded = TiffDecoder.decodeLZW(bytes, 4);
  assert.deepEqual(Array.from(decoded), [65, 66, 65, 66]);
});
