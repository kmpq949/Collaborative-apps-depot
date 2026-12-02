/**
 * PathwayForge — Raster export helpers (pure, testable).
 *
 *  - setPngDpi: inserts/replaces the PNG pHYs chunk so the file reports its
 *    true resolution (journals check 300/600 dpi).
 *  - encodeTiff: baseline uncompressed RGB TIFF with X/YResolution tags.
 *  - pixelWidthFor: physical width (mm) × dpi → pixel width.
 */
(function (root) {
  'use strict';

  let CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function pixelWidthFor(widthMm, dpi) {
    return Math.round((widthMm / 25.4) * dpi);
  }

  function setPngDpi(pngBytes, dpi) {
    const src = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) if (src[i] !== sig[i]) throw new Error('Not a PNG file');
    const ppm = Math.round(dpi / 0.0254);
    const chunk = new Uint8Array(21);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
    dv.setUint32(8, ppm);
    dv.setUint32(12, ppm);
    chunk[16] = 1; // unit: metre
    dv.setUint32(17, crc32(chunk.subarray(4, 17)));
    // Walk chunks: drop existing pHYs, insert ours right after IHDR.
    const parts = [src.subarray(0, 8)];
    let off = 8;
    const sv = new DataView(src.buffer, src.byteOffset, src.byteLength);
    while (off < src.length) {
      const len = sv.getUint32(off);
      const type = String.fromCharCode(src[off + 4], src[off + 5], src[off + 6], src[off + 7]);
      const total = 12 + len;
      if (type !== 'pHYs') parts.push(src.subarray(off, off + total));
      if (type === 'IHDR') parts.push(chunk);
      off += total;
    }
    const outLen = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(outLen);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  function encodeTiff(rgba, width, height, dpi) {
    const nTags = 12;
    const ifdOffset = 8;
    const ifdSize = 2 + nTags * 12 + 4;
    const bpsOffset = ifdOffset + ifdSize;
    const xresOffset = bpsOffset + 6;
    const yresOffset = xresOffset + 8;
    const dataOffset = yresOffset + 8;
    const dataLen = width * height * 3;
    const buf = new ArrayBuffer(dataOffset + dataLen);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    u8[0] = 0x49;
    u8[1] = 0x49; // little-endian 'II'
    dv.setUint16(2, 42, true);
    dv.setUint32(4, ifdOffset, true);
    let p = ifdOffset;
    dv.setUint16(p, nTags, true);
    p += 2;
    function tag(id, type, count, value) {
      dv.setUint16(p, id, true);
      dv.setUint16(p + 2, type, true);
      dv.setUint32(p + 4, count, true);
      if (type === 3 && count === 1) dv.setUint16(p + 8, value, true);
      else dv.setUint32(p + 8, value, true);
      p += 12;
    }
    tag(256, 4, 1, width); // ImageWidth
    tag(257, 4, 1, height); // ImageLength
    tag(258, 3, 3, bpsOffset); // BitsPerSample -> 8,8,8
    tag(259, 3, 1, 1); // Compression none
    tag(262, 3, 1, 2); // Photometric RGB
    tag(273, 4, 1, dataOffset); // StripOffsets
    tag(277, 3, 1, 3); // SamplesPerPixel
    tag(278, 4, 1, height); // RowsPerStrip
    tag(279, 4, 1, dataLen); // StripByteCounts
    tag(282, 5, 1, xresOffset); // XResolution
    tag(283, 5, 1, yresOffset); // YResolution
    tag(296, 3, 1, 2); // ResolutionUnit inch
    dv.setUint32(p, 0, true); // next IFD
    dv.setUint16(bpsOffset, 8, true);
    dv.setUint16(bpsOffset + 2, 8, true);
    dv.setUint16(bpsOffset + 4, 8, true);
    dv.setUint32(xresOffset, Math.round(dpi), true);
    dv.setUint32(xresOffset + 4, 1, true);
    dv.setUint32(yresOffset, Math.round(dpi), true);
    dv.setUint32(yresOffset + 4, 1, true);
    let d = dataOffset;
    for (let i = 0; i < width * height; i++) {
      // composite on white so transparent pixels don't turn black
      const a = rgba[i * 4 + 3] / 255;
      u8[d++] = Math.round(rgba[i * 4] * a + 255 * (1 - a));
      u8[d++] = Math.round(rgba[i * 4 + 1] * a + 255 * (1 - a));
      u8[d++] = Math.round(rgba[i * 4 + 2] * a + 255 * (1 - a));
    }
    return u8;
  }

  const api = { crc32, setPngDpi, encodeTiff, pixelWidthFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
