/* PhenoPilot HCI — Pure-JS TIFF / OME-TIFF / BigTIFF Decoder
 * Supports 8/16/32-bit int & float, strips or tiles, multi-page stacks,
 * uncompressed / LZW / Deflate / PackBits, horizontal & floating-point predictors,
 * and OME-XML metadata parsing (channel names, fluorophores, pixelSize, zStep, NA, Z/C/T order).
 * Preserves native raw pixel values without silent rescaling.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

  function readTag(dv, at, le, big) {
    const type = dv.getUint16(at + 2, le);
    const count = big ? Number(dv.getBigUint64(at + 4, le)) : dv.getUint32(at + 4, le);
    const size = (TYPE_SIZE[type] || 1) * count;
    const inline = big ? 8 : 4;
    const field = at + (big ? 12 : 8);
    const p = size <= inline ? field : big ? Number(dv.getBigUint64(field, le)) : dv.getUint32(field, le);
    if (p + size > dv.byteLength) throw new Error('TIFF tag points past end of file (possibly truncated).');
    if (type === 2) {
      let s = '';
      for (let i = 0; i < count; i++) {
        const c = dv.getUint8(p + i);
        if (c) s += String.fromCharCode(c);
      }
      return s;
    }
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      switch (type) {
        case 1: case 6: case 7: out[i] = dv.getUint8(p + i); break;
        case 3: out[i] = dv.getUint16(p + 2 * i, le); break;
        case 8: out[i] = dv.getInt16(p + 2 * i, le); break;
        case 4: case 13: out[i] = dv.getUint32(p + 4 * i, le); break;
        case 9: out[i] = dv.getInt32(p + 4 * i, le); break;
        case 5: out[i] = dv.getUint32(p + 8 * i, le) / (dv.getUint32(p + 8 * i + 4, le) || 1); break;
        case 10: out[i] = dv.getInt32(p + 8 * i, le) / (dv.getInt32(p + 8 * i + 4, le) || 1); break;
        case 11: out[i] = dv.getFloat32(p + 4 * i, le); break;
        case 12: out[i] = dv.getFloat64(p + 8 * i, le); break;
        case 16: case 18: out[i] = Number(dv.getBigUint64(p + 8 * i, le)); break;
        case 17: out[i] = Number(dv.getBigInt64(p + 8 * i, le)); break;
        default: out[i] = dv.getUint8(p + i);
      }
    }
    return count === 1 ? out[0] : out;
  }

  function parseIFDs(buf) {
    const dv = new DataView(buf);
    if (buf.byteLength < 8) throw new Error('File is too small to be a valid TIFF.');
    const m = dv.getUint16(0, false);
    if (m !== 0x4949 && m !== 0x4d4d) throw new Error('Not a TIFF file (invalid byte-order marker).');
    const le = m === 0x4949;
    const magic = dv.getUint16(2, le);
    const big = magic === 43;
    if (magic !== 42 && !big) throw new Error('Not a TIFF file (invalid version magic).');
    let next = big ? Number(dv.getBigUint64(8, le)) : dv.getUint32(4, le);
    const ifds = [];
    const seen = new Set();
    while (next && !seen.has(next) && next < buf.byteLength && ifds.length < 4096) {
      seen.add(next);
      const n = big ? Number(dv.getBigUint64(next, le)) : dv.getUint16(next, le);
      const base = next + (big ? 8 : 2);
      const step = big ? 20 : 12;
      const tags = {};
      for (let i = 0; i < n; i++) {
        const at = base + i * step;
        if (at + step > buf.byteLength) break;
        const code = dv.getUint16(at, le);
        try { tags[code] = readTag(dv, at, le, big); } catch (_) {}
      }
      ifds.push(tags);
      const np = base + n * step;
      if (np + (big ? 8 : 4) > buf.byteLength) break;
      next = big ? Number(dv.getBigUint64(np, le)) : dv.getUint32(np, le);
    }
    return { ifds, le, big };
  }

  function decodePackBits(src, expected) {
    const out = new Uint8Array(expected);
    let i = 0, o = 0;
    while (i < src.length && o < expected) {
      let n = src[i++];
      if (n > 127) n -= 256;
      if (n >= 0) {
        for (let k = 0; k <= n && o < expected && i < src.length; k++) out[o++] = src[i++];
      } else if (n > -128) {
        const v = src[i++];
        for (let k = 0; k < 1 - n && o < expected; k++) out[o++] = v;
      }
    }
    return out;
  }

  function decodeLZW(src, expected) {
    let pos = 0, bitBuf = 0, bitLen = 0;
    const readCode = (width) => {
      while (bitLen < width && pos < src.length) { bitBuf = (bitBuf << 8) | src[pos++]; bitLen += 8; }
      if (bitLen < width) return 257;
      bitLen -= width;
      return (bitBuf >>> bitLen) & ((1 << width) - 1);
    };
    const out = new Uint8Array(expected);
    let o = 0;
    let table = [], width = 9, old = -1;
    const reset = () => {
      table = new Array(258);
      for (let i = 0; i < 256; i++) table[i] = [i];
      table[256] = null; table[257] = null;
      width = 9;
    };
    const emit = (arr) => { for (let i = 0; i < arr.length && o < expected; i++) out[o++] = arr[i]; };
    reset();
    for (;;) {
      const code = readCode(width);
      if (code === 257) break;
      if (code === 256) {
        reset();
        const next = readCode(width);
        if (next === 257) break;
        if (table[next]) { emit(table[next]); old = next; }
        continue;
      }
      if (old === -1) {
        if (table[code]) { emit(table[code]); old = code; }
        continue;
      }
      let entry;
      if (code < table.length && table[code]) {
        entry = table[code];
        emit(entry);
        table.push(table[old].concat(entry[0]));
      } else {
        entry = table[old].concat(table[old][0]);
        emit(entry);
        table.push(entry);
      }
      old = code;
      if (table.length === 511) width = 10;
      else if (table.length === 1023) width = 11;
      else if (table.length === 2047) width = 12;
    }
    return out;
  }

  async function inflateDeflate(src) {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate');
      const w = ds.writable.getWriter();
      w.write(src);
      w.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(buf);
    }
    if (typeof require === 'function') {
      const zlib = require('zlib');
      return new Uint8Array(zlib.inflateSync(src));
    }
    throw new Error('Deflate-compressed TIFF requires DecompressionStream or Node zlib.');
  }

  function applyPredictor(bytes, w, h, spp, bps, predictor) {
    if (predictor === 1 || !predictor) return bytes;
    const bpp = Math.max(1, bps >> 3);
    const rowBytes = w * spp * bpp;
    if (predictor === 2) {
      for (let y = 0; y < h; y++) {
        const off = y * rowBytes;
        if (bpp === 1) {
          for (let x = spp; x < rowBytes; x++) bytes[off + x] = (bytes[off + x] + bytes[off + x - spp]) & 0xff;
        } else if (bpp === 2) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + off, rowBytes);
          for (let i = spp; i < w * spp; i++) {
            dv.setUint16(i * 2, (dv.getUint16(i * 2, false) + dv.getUint16((i - spp) * 2, false)) & 0xffff, false);
          }
        }
      }
      return bytes;
    }
    if (predictor === 3) {
      const out = new Uint8Array(bytes.length);
      for (let y = 0; y < h; y++) {
        const off = y * rowBytes;
        const row = bytes.subarray(off, off + rowBytes);
        for (let i = spp; i < rowBytes; i++) row[i] = (row[i] + row[i - spp]) & 0xff;
        const count = w * spp;
        for (let i = 0; i < count; i++) {
          for (let b = 0; b < bpp; b++) out[off + i * bpp + (bpp - 1 - b)] = row[b * count + i];
        }
      }
      return out;
    }
    return bytes;
  }

  function toMicrons(val, unit) {
    if (!Number.isFinite(val) || val <= 0) return null;
    const u = String(unit || 'µm').toLowerCase();
    if (u === 'nm') return val / 1000;
    if (u === 'mm') return val * 1000;
    if (u === 'm') return val * 1e6;
    return val;
  }

  function parseOMEXML(desc) {
    const out = { names: {}, fluorophores: {}, pixelSize: null, zStep: null, na: null, scope: null, sizeC: 1, sizeZ: 1, sizeT: 1, order: 'XYZCT' };
    if (!desc) return null;
    // Also support ImageJ spacing= metadata in ImageDescription
    if (!/ome|DimensionOrder|Pixels/i.test(desc)) {
      const sp = /spacing\s*=\s*([0-9.eE+-]+)/i.exec(desc);
      if (sp) { out.zStep = parseFloat(sp[1]); return out; }
      return null;
    }
    const pix = /<Pixels\b([^>]+)>/i.exec(desc);
    if (pix) {
      const a = pix[1];
      const num = (k) => { const m = new RegExp(k + '\\s*=\\s*"([^"]+)"', 'i').exec(a); return m ? parseFloat(m[1]) : null; };
      const str = (k) => { const m = new RegExp(k + '\\s*=\\s*"([^"]+)"', 'i').exec(a); return m ? m[1] : null; };
      out.sizeC = Math.max(1, num('SizeC') || 1);
      out.sizeZ = Math.max(1, num('SizeZ') || 1);
      out.sizeT = Math.max(1, num('SizeT') || 1);
      const ord = str('DimensionOrder');
      if (ord) out.order = ord.toUpperCase();
      out.pixelSize = toMicrons(num('PhysicalSizeX'), str('PhysicalSizeXUnit'));
      out.zStep = toMicrons(num('PhysicalSizeZ'), str('PhysicalSizeZUnit'));
    }
    const obj = /<Objective\b([^>]+)>/i.exec(desc);
    if (obj) {
      const naM = /LensNA\s*=\s*"([^"]+)"/i.exec(obj[1]);
      if (naM && Number.isFinite(parseFloat(naM[1]))) out.na = parseFloat(naM[1]);
    }
    if (/confocal|spinning\s*disk/i.test(desc)) out.scope = 'confocal';
    else if (/widefield/i.test(desc)) out.scope = 'widefield';
    const chRe = /<Channel\b([^>]*?)\/?>/gi;
    let cm, ci = 0;
    while ((cm = chRe.exec(desc))) {
      const a = cm[1];
      const name = /\bName\s*=\s*"([^"]+)"/i.exec(a);
      const fluor = /\bFluor\s*=\s*"([^"]+)"/i.exec(a);
      if (name && name[1]) out.names[ci] = name[1];
      if (fluor && fluor[1]) out.fluorophores[ci] = fluor[1];
      ci++;
    }
    return out;
  }

  function extractPixelSizeFromTags(tags) {
    const xRes = tags[282];
    const unit = tags[296] || 2;
    if (typeof xRes === 'number' && xRes > 0) {
      if (unit === 3) return 10000 / xRes;
      if (unit === 2 && xRes > 1000) return 25400 / xRes;
    }
    return null;
  }

  function inspect(buf) {
    const { ifds } = parseIFDs(buf);
    if (!ifds.length) throw new Error('TIFF contains no image pages.');
    const t = ifds[0];
    const desc = typeof t[270] === 'string' ? t[270] : '';
    const ome = parseOMEXML(desc);
    const bps = Array.isArray(t[258]) ? t[258][0] : (t[258] || 8);
    const spp = t[277] || 1;
    let order = 'CZT';
    if (ome && ome.order) order = ome.order.replace(/[^CZT]/g, '') || 'CZT';
    return {
      width: t[256],
      height: t[257],
      bits: bps,
      bands: spp,
      pages: ifds.length,
      sizeC: ome ? ome.sizeC : 1,
      sizeZ: ome ? ome.sizeZ : 1,
      sizeT: ome ? ome.sizeT : 1,
      order: order.length === 3 ? order : 'CZT',
      names: ome ? ome.names : null,
      fluorophores: ome ? ome.fluorophores : null,
      pixelSize: (ome && ome.pixelSize) || extractPixelSizeFromTags(t) || null,
      zStep: (ome && ome.zStep) || null,
      na: (ome && ome.na) || null,
      scope: (ome && ome.scope) || null,
      isOME: !!(ome && /ome|Pixels/i.test(desc))
    };
  }

  async function readPage(buf, page = 0, band = 0) {
    const { ifds, le } = parseIFDs(buf);
    const idx = Math.min(Math.max(0, page), ifds.length - 1);
    const t = ifds[idx];
    const w = t[256], h = t[257];
    if (!w || !h) throw new Error('TIFF page missing dimensions.');
    const bps = Array.isArray(t[258]) ? t[258][0] : (t[258] || 8);
    const spp = t[277] || 1;
    const comp = t[259] || 1;
    const sf = Array.isArray(t[339]) ? t[339][0] : (t[339] || 1);
    const pred = t[317] || 1;
    const photo = t[262];
    const planar = t[284] || 1;
    const bpp = Math.max(1, bps >> 3);

    const out = new Float32Array(w * h);
    const toArray = (x) => (Array.isArray(x) ? x : x !== undefined ? [x] : []);
    const readVal = (dv, pos, bigEndianFile) => {
      if (sf === 3 && bps === 32) return dv.getFloat32(pos, !bigEndianFile);
      if (sf === 2 && bps === 16) return dv.getInt16(pos, !bigEndianFile);
      if (sf === 2 && bps === 32) return dv.getInt32(pos, !bigEndianFile);
      if (bps === 8) return dv.getUint8(pos);
      if (bps === 16) return dv.getUint16(pos, !bigEndianFile);
      if (bps === 32) return dv.getUint32(pos, !bigEndianFile);
      return dv.getUint8(pos);
    };

    const decodeChunk = async (raw, cw, ch) => {
      const expected = cw * ch * (planar === 2 ? 1 : spp) * bpp;
      let bytes;
      if (comp === 1) bytes = raw.slice(0, expected);
      else if (comp === 32773) bytes = decodePackBits(raw, expected);
      else if (comp === 5) bytes = decodeLZW(raw, expected);
      else if (comp === 8 || comp === 32946) bytes = await inflateDeflate(raw);
      else throw new Error('Unsupported TIFF compression code: ' + comp);
      const useLE = pred === 2 || pred === 3 ? false : le;
      if (pred === 2 || pred === 3) {
        bytes = applyPredictor(new Uint8Array(bytes), cw, ch, planar === 2 ? 1 : spp, bps, pred);
      }
      return { bytes, bigEndianFile: !useLE };
    };

    const tiled = t[322] && t[324];
    if (tiled) {
      const tw = t[322], th = t[323];
      const offs = toArray(t[324]), cnts = toArray(t[325]);
      const tilesX = Math.ceil(w / tw), tilesY = Math.ceil(h / th);
      const stride = planar === 2 ? 1 : spp;
      for (let ty = 0; ty < tilesY; ty++) {
        for (let tx = 0; tx < tilesX; tx++) {
          const ti = ty * tilesX + tx + (planar === 2 ? band * tilesX * tilesY : 0);
          if (ti >= offs.length) continue;
          const raw = new Uint8Array(buf, offs[ti], cnts[ti]);
          const { bytes, bigEndianFile } = await decodeChunk(raw, tw, th);
          const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          for (let yy = 0; yy < th; yy++) {
            const gy = ty * th + yy;
            if (gy >= h) break;
            for (let xx = 0; xx < tw; xx++) {
              const gx = tx * tw + xx;
              if (gx >= w) break;
              const p = (yy * tw + xx) * stride + (planar === 2 ? 0 : Math.min(band, spp - 1));
              const bp = p * bpp;
              if (bp + bpp <= bytes.byteLength) out[gy * w + gx] = readVal(dv, bp, bigEndianFile);
            }
          }
        }
      }
    } else {
      const offs = toArray(t[273]), cnts = toArray(t[279]);
      const rps = t[278] || h;
      const stripsPerPlane = Math.ceil(h / rps);
      const stride = planar === 2 ? 1 : spp;
      for (let si = 0; si < stripsPerPlane; si++) {
        const idxS = si + (planar === 2 ? band * stripsPerPlane : 0);
        if (idxS >= offs.length) break;
        const sh = Math.min(rps, h - si * rps);
        const raw = new Uint8Array(buf, offs[idxS], cnts[idxS]);
        const { bytes, bigEndianFile } = await decodeChunk(raw, w, sh);
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const y0 = si * rps;
        for (let yy = 0; yy < sh; yy++) {
          for (let xx = 0; xx < w; xx++) {
            const p = (yy * w + xx) * stride + (planar === 2 ? 0 : Math.min(band, spp - 1));
            const bp = p * bpp;
            if (bp + bpp <= bytes.byteLength) out[(y0 + yy) * w + xx] = readVal(dv, bp, bigEndianFile);
          }
        }
      }
    }

    if (photo === 0) {
      let mx = 0;
      for (let i = 0; i < out.length; i++) if (out[i] > mx) mx = out[i];
      const top = bps === 8 ? 255 : bps === 16 ? Math.max(65535, mx) : mx;
      for (let i = 0; i < out.length; i++) out[i] = Math.max(0, top - out[i]);
    }

    return { width: w, height: h, data: out, bits: bps, bands: spp, pixelSize: extractPixelSizeFromTags(t) };
  }

  /** Encode a Float32Array as an uncompressed 16-bit little-endian TIFF with optional description tag. */
  function encode16(data, w, h, desc = '') {
    const pxBytes = w * h * 2;
    const descBytes = desc ? new Uint8Array([...desc].map((c) => c.charCodeAt(0)).concat(0)) : null;
    const nTags = descBytes ? 10 : 9;
    const headerSize = 8 + 2 + nTags * 12 + 4;
    const descOff = headerSize;
    const dataOff = descBytes ? headerSize + descBytes.length + (descBytes.length % 2) : headerSize;
    const buf = new ArrayBuffer(dataOff + pxBytes);
    const dv = new DataView(buf);
    dv.setUint16(0, 0x4949, false);
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);
    dv.setUint16(8, nTags, true);
    let at = 10;
    const tag = (code, type, count, val) => {
      dv.setUint16(at, code, true);
      dv.setUint16(at + 2, type, true);
      dv.setUint32(at + 4, count, true);
      dv.setUint32(at + 8, val, true);
      at += 12;
    };
    tag(256, 4, 1, w);
    tag(257, 4, 1, h);
    tag(258, 3, 1, 16);
    tag(259, 3, 1, 1);
    tag(262, 3, 1, 1);
    if (descBytes) tag(270, 2, descBytes.length, descOff);
    tag(273, 4, 1, dataOff);
    tag(277, 3, 1, 1);
    tag(278, 4, 1, h);
    tag(279, 4, 1, pxBytes);
    dv.setUint32(at, 0, true);
    if (descBytes) new Uint8Array(buf, descOff, descBytes.length).set(descBytes);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      dv.setUint16(dataOff + i * 2, v <= 0 ? 0 : v >= 65535 ? 65535 : Math.round(v), true);
    }
    return new Uint8Array(buf);
  }

  PP.tiff = { inspect, readPage, encode16, parseOMEXML, parseIFDs };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
