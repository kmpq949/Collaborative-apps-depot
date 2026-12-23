/* TIFF reader: 8/16/32-bit integer and 32-bit float, strips or tiles, multi-page,
   uncompressed / LZW / Deflate / PackBits, horizontal and floating-point predictors. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

  function readTag(dv, at, le, big) {
    const type = dv.getUint16(at + 2, le);
    const count = big ? Number(dv.getBigUint64(at + 4, le)) : dv.getUint32(at + 4, le);
    const size = (SIZE[type] || 1) * count;
    const inline = big ? 8 : 4;
    const field = at + (big ? 12 : 8);
    const p = size <= inline ? field : big ? Number(dv.getBigUint64(field, le)) : dv.getUint32(field, le);
    if (p + size > dv.byteLength) throw new Error('TIFF tag points past the end of the file (truncated file?)');
    if (type === 2) {
      let s = '';
      for (let i = 0; i < count; i++) { const c = dv.getUint8(p + i); if (c) s += String.fromCharCode(c); }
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
        default: out[i] = 0;
      }
    }
    return out;
  }

  function unLZW(src, expected) {
    const out = new Uint8Array(expected);
    const prefix = new Uint16Array(4097), suffix = new Uint8Array(4097), length = new Uint16Array(4097);
    for (let i = 0; i < 256; i++) { suffix[i] = i; length[i] = 1; }
    let bits = 9, next = 258, prev = -1, acc = 0, have = 0, o = 0;
    for (let i = 0; o < expected;) {
      while (have < bits && i < src.length) { acc = ((acc << 8) | src[i++]) >>> 0; have += 8; if (have > 24) break; }
      if (have < bits) break;
      const code = (acc >>> (have - bits)) & ((1 << bits) - 1);
      have -= bits;
      acc &= (1 << have) - 1;
      if (code === 257) break;
      if (code === 256) { bits = 9; next = 258; prev = -1; continue; }
      if (prev < 0) { if (code > 255) throw new Error('Corrupt LZW data'); out[o++] = code; prev = code; continue; }
      if (code > next) throw new Error('Corrupt LZW data');
      const base = code < next ? code : prev;
      const len = length[base];
      let c = base, p = o + len - 1;
      while (c >= 256) { if (p < expected) out[p] = suffix[c]; c = prefix[c]; p--; }
      out[p] = c;
      const first = c;
      o += len;
      if (code === next && o < expected) out[o++] = first; else if (code === next) o++;
      if (next < 4096) { prefix[next] = prev; suffix[next] = first; length[next] = length[prev] + 1; next++; }
      if (next === 511) bits = 10; else if (next === 1023) bits = 11; else if (next === 2047) bits = 12;
      prev = code;
    }
    return out;
  }

  function unPackBits(src, expected) {
    const out = new Uint8Array(expected);
    let i = 0, o = 0;
    while (i < src.length && o < expected) {
      const n = (src[i++] << 24) >> 24;
      if (n >= 0) { for (let k = 0; k <= n && o < expected; k++) out[o++] = src[i++]; }
      else if (n !== -128) { const v = src[i++]; for (let k = 0; k <= -n && o < expected; k++) out[o++] = v; }
    }
    return out;
  }

  async function inflate(src) {
    const stream = new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function open(buffer) {
    const dv = new DataView(buffer);
    if (buffer.byteLength < 8) throw new Error('File is too small to be a TIFF');
    const mark = dv.getUint16(0);
    const le = mark === 0x4949;
    if (!le && mark !== 0x4d4d) throw new Error('Not a TIFF file');
    const magic = dv.getUint16(2, le);
    const big = magic === 43;
    if (!big && magic !== 42) throw new Error('Not a TIFF file');
    let at = big ? Number(dv.getBigUint64(8, le)) : dv.getUint32(4, le);
    const pages = [], seen = new Set();
    while (at && !seen.has(at) && at < buffer.byteLength) {
      seen.add(at);
      const n = big ? Number(dv.getBigUint64(at, le)) : dv.getUint16(at, le);
      const base = at + (big ? 8 : 2), step = big ? 20 : 12;
      const t = {};
      for (let i = 0; i < n; i++) {
        const id = dv.getUint16(base + i * step, le);
        if ([254, 256, 257, 258, 259, 262, 270, 273, 277, 278, 279, 282, 284, 296, 317, 322, 323, 324, 325, 339].includes(id))
          t[id] = readTag(dv, base + i * step, le, big);
      }
      // Skip reduced-resolution pages (pyramids, thumbnails)
      if (t[256] && !((t[254] || [0])[0] & 1)) pages.push(t);
      const link = base + n * step;
      at = big ? Number(dv.getBigUint64(link, le)) : dv.getUint32(link, le);
    }
    if (!pages.length) throw new Error('No image pages found in this TIFF');
    return { buffer, le, pages, xres: pages[0][282] ? pages[0][282][0] : 0, description: typeof pages[0][270] === 'string' ? pages[0][270] : '' };
  }

  async function readPage(tif, index) {
    const t = tif.pages[index];
    if (!t) throw new Error('TIFF page ' + index + ' does not exist');
    const w = t[256][0], h = t[257][0], bps = (t[258] || [1])[0], spp = (t[277] || [1])[0];
    const fmt = (t[339] || [1])[0], comp = (t[259] || [1])[0], pred = (t[317] || [1])[0], planar = (t[284] || [1])[0];
    if (![8, 16, 32].includes(bps)) throw new Error(bps + '-bit TIFF is not supported');
    if (![1, 5, 8, 32773, 32946].includes(comp)) throw new Error('TIFF compression type ' + comp + ' is not supported');
    const tiled = !!t[322];
    const bw = tiled ? t[322][0] : w, bh = tiled ? t[323][0] : Math.min((t[278] || [h])[0], h);
    const offs = tiled ? t[324] : t[273], lens = tiled ? t[325] : t[279];
    const across = Math.ceil(w / bw), down = Math.ceil(h / bh);
    const bytes = bps / 8, perPix = planar === 2 ? 1 : spp;
    const bands = [];
    for (let s = 0; s < spp; s++) bands.push(new Float32Array(w * h));
    for (let b = 0; b < offs.length; b++) {
      const plane = planar === 2 ? Math.floor(b / (across * down)) : 0;
      const bi = planar === 2 ? b % (across * down) : b;
      const bx = (bi % across) * bw, by = Math.floor(bi / across) * bh;
      if (by >= h || plane >= spp) continue;
      const rows = tiled ? bh : Math.min(bh, h - by);
      const rowBytes = bw * perPix * bytes, need = rowBytes * rows;
      if (offs[b] + (lens ? lens[b] : need) > tif.buffer.byteLength) throw new Error('TIFF image data is truncated');
      const raw = new Uint8Array(tif.buffer, offs[b], lens ? lens[b] : need);
      let data;
      if (comp === 1) data = raw.slice();
      else if (comp === 5) data = unLZW(raw, need);
      else if (comp === 32773) data = unPackBits(raw, need);
      else data = await inflate(raw);
      if (data.length < need) { const pad = new Uint8Array(need); pad.set(data); data = pad; }
      if (pred === 3) {
        const row = new Uint8Array(rowBytes), n = rowBytes / bytes;
        for (let y = 0; y < rows; y++) {
          const o = y * rowBytes;
          for (let i = perPix; i < rowBytes; i++) data[o + i] = (data[o + i] + data[o + i - perPix]) & 255;
          row.set(data.subarray(o, o + rowBytes));
          for (let i = 0; i < n; i++) for (let k = 0; k < bytes; k++)
            data[o + i * bytes + (tif.le ? bytes - 1 - k : k)] = row[k * n + i];
        }
      }
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength), le = tif.le;
      const mod = bps === 32 ? 4294967296 : 1 << bps;
      const last = new Float64Array(perPix);
      for (let y = 0; y < rows; y++) {
        const gy = by + y;
        if (gy >= h) break;
        last.fill(0);
        for (let x = 0; x < bw; x++) {
          for (let s = 0; s < perPix; s++) {
            const p = y * rowBytes + (x * perPix + s) * bytes;
            let v;
            if (bps === 8) v = data[p];
            else if (bps === 16) v = dv.getUint16(p, le);
            else v = fmt === 3 ? dv.getFloat32(p, le) : dv.getUint32(p, le);
            if (pred === 2) { v = (v + last[s]) % mod; last[s] = v; }
            if (fmt === 2 && v >= mod / 2) v -= mod;
            if (bx + x < w) bands[planar === 2 ? plane : s][gy * w + bx + x] = Number.isFinite(v) ? v : 0;
          }
        }
      }
    }
    const invert = (t[262] || [1])[0] === 0 && fmt !== 3;
    const max = fmt === 3 ? null : fmt === 2 ? Math.pow(2, bps - 1) - 1 : Math.pow(2, bps) - 1;
    if (invert) for (const band of bands) for (let i = 0; i < band.length; i++) band[i] = max - band[i];
    return { width: w, height: h, bands, bits: bps, float: fmt === 3, max };
  }

  HCI.tiff = { open, readPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
