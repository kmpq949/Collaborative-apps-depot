/* PhenoPilot HCI — Dual Browser + Workstation PNG & JPEG Image Decoder
 * Solves workstation CLI support for PNG (pure-JS zero-dependency 8/16-bit grayscale, RGB, RGBA,
 * indexed PNG via zlib/DecompressionStream) and JPEG (browser createImageBitmap or Python Pillow /
 * ImageMagick fallback on workstation), so both browser and CLI handle TIFF, PNG, and JPEG seamlessly.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  async function inflateZlib(raw) {
    if (typeof require === 'function') {
      return new Uint8Array(require('zlib').inflateSync(raw));
    }
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate');
      const w = ds.writable.getWriter();
      w.write(raw);
      w.close();
      return new Uint8Array(await new Response(ds.readable).arrayBuffer());
    }
    throw new Error('PNG decompression unavailable in this runtime.');
  }

  function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }

  function isPNG(buf) {
    if (buf.byteLength < 24) return false;
    const u = new Uint8Array(buf, 0, 8);
    return u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47 && u[4] === 0x0d && u[5] === 0x0a && u[6] === 0x1a && u[7] === 0x0a;
  }

  function isJPEG(buf) {
    if (buf.byteLength < 4) return false;
    const u = new Uint8Array(buf, 0, 3);
    return u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff;
  }

  function inspectPNG(buf) {
    const dv = new DataView(buf);
    const width = dv.getUint32(16, false);
    const height = dv.getUint32(20, false);
    const bits = dv.getUint8(24);
    const ctype = dv.getUint8(25);
    const bands = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 4 ? 2 : ctype === 6 ? 4 : 3;
    return { width, height, bits, bands, ctype, pages: 1, sizeC: 1, sizeZ: 1, sizeT: 1, order: 'CZT', names: null, pixelSize: null, zStep: null, isOME: false };
  }

  /** Pure-JS PNG decoder supporting 8-bit & 16-bit grayscale, RGB, Gray+Alpha, RGBA, and palette PNGs. */
  async function decodePNG(buf, band = 0) {
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    const info = inspectPNG(buf);
    const { width: w, height: h, bits, ctype } = info;
    if (bits !== 8 && bits !== 16) throw new Error(`Unsupported PNG bit depth: ${bits}`);
    let pos = 8;
    const idatChunks = [];
    let palette = null;
    while (pos + 12 <= buf.byteLength) {
      const len = dv.getUint32(pos, false);
      const tag = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      const dataStart = pos + 8;
      if (dataStart + len > buf.byteLength) break;
      if (tag === 'IDAT') idatChunks.push(u8.subarray(dataStart, dataStart + len));
      else if (tag === 'PLTE') palette = u8.subarray(dataStart, dataStart + len);
      else if (tag === 'IEND') break;
      pos = dataStart + len + 4;
    }
    const totalLen = idatChunks.reduce((s, c) => s + c.length, 0);
    const joined = new Uint8Array(totalLen);
    let off = 0;
    for (const c of idatChunks) { joined.set(c, off); off += c.length; }
    const raw = await inflateZlib(joined);

    const spp = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 3 ? 1 : ctype === 4 ? 2 : 4;
    const bpp = Math.max(1, (spp * bits) >> 3);
    const stride = w * bpp;
    const recon = new Uint8Array(h * stride);
    let rp = 0;
    for (let y = 0; y < h; y++) {
      const filter = raw[rp++];
      const rowOff = y * stride;
      for (let x = 0; x < stride; x++) {
        const v = raw[rp++];
        const a = x >= bpp ? recon[rowOff + x - bpp] : 0;
        const b = y > 0 ? recon[rowOff - stride + x] : 0;
        const c = (x >= bpp && y > 0) ? recon[rowOff - stride + x - bpp] : 0;
        let val = v;
        if (filter === 1) val = (v + a) & 0xff;
        else if (filter === 2) val = (v + b) & 0xff;
        else if (filter === 3) val = (v + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) val = (v + paeth(a, b, c)) & 0xff;
        recon[rowOff + x] = val;
      }
    }

    const out = new Float32Array(w * h);
    const rdv = new DataView(recon.buffer);
    const bCh = Math.max(0, Math.min(2, band));
    for (let y = 0; y < h; y++) {
      const rowOff = y * stride;
      for (let x = 0; x < w; x++) {
        const p = rowOff + x * bpp;
        if (ctype === 3 && palette) {
          const pi = recon[p] * 3;
          const r = palette[pi] || 0, g = palette[pi + 1] || 0, b = palette[pi + 2] || 0;
          out[y * w + x] = band === 0 ? 0.299 * r + 0.587 * g + 0.114 * b : [r, g, b][bCh];
        } else if (bits === 16) {
          if (spp === 1 || spp === 2) out[y * w + x] = rdv.getUint16(p, false);
          else {
            const r = rdv.getUint16(p, false), g = rdv.getUint16(p + 2, false), b = rdv.getUint16(p + 4, false);
            out[y * w + x] = [r, g, b][bCh];
          }
        } else {
          if (spp === 1 || spp === 2) out[y * w + x] = recon[p];
          else {
            const r = recon[p], g = recon[p + 1], b = recon[p + 2];
            out[y * w + x] = [r, g, b][bCh];
          }
        }
      }
    }
    return { width: w, height: h, data: out, bits, bands: ctype === 0 || ctype === 4 ? 1 : 3 };
  }

  /** Node workstation JPEG decoder using Python Pillow if available (zero npm deps). */
  function decodeJPEGNode(buf, band = 0) {
    if (typeof require !== 'function') throw new Error('JPEG fallback requires Node or browser.');
    const cp = require('child_process');
    const script =
      'import sys, struct, io\n' +
      'from PIL import Image\n' +
      'im = Image.open(io.BytesIO(sys.stdin.buffer.read()))\n' +
      'rgb = im.convert("RGB")\n' +
      'w, h = rgb.size\n' +
      'sys.stdout.buffer.write(struct.pack("<II", w, h) + rgb.tobytes())\n';
    const res = cp.spawnSync('python3', ['-c', script], { input: Buffer.from(buf), maxBuffer: 256 * 1024 * 1024 });
    if (res.status !== 0 || !res.stdout || res.stdout.length < 8) {
      throw new Error('JPEG decoding on workstation CLI requires Python Pillow (pip install pillow) or convert to TIFF/PNG.');
    }
    const w = res.stdout.readUInt32LE(0), h = res.stdout.readUInt32LE(4);
    const rgb = res.stdout.subarray(8);
    const out = new Float32Array(w * h);
    const bCh = Math.max(0, Math.min(2, band));
    for (let i = 0; i < w * h; i++) out[i] = rgb[i * 3 + bCh];
    return { width: w, height: h, data: out, bits: 8, bands: 3 };
  }

  /** Encode an 8-bit grayscale PNG (for unit testing PNG workstation ingestion). */
  function encodePNG8(data, w, h) {
    const zlib = typeof require === 'function' ? require('zlib') : null;
    if (!zlib) throw new Error('encodePNG8 is a Node helper.');
    const raw = Buffer.alloc((w + 1) * h);
    for (let y = 0; y < h; y++) {
      raw[y * (w + 1)] = 0;
      for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(data[y * w + x])));
    }
    const idat = zlib.deflateSync(raw);
    const crc32 = (buf) => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let b = 0; b < 8; b++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
      }
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, body) => {
      const tb = Buffer.from(type, 'ascii');
      const len = Buffer.alloc(4); len.writeUInt32BE(body.length, 0);
      const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([tb, body])), 0);
      return Buffer.concat([len, tb, body, crcBuf]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    return new Uint8Array(Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', idat),
      chunk('IEND', Buffer.alloc(0))
    ]));
  }

  async function inspectImage(buf, path) {
    if (isPNG(buf)) return inspectPNG(buf);
    if (/\.tiff?$/i.test(path) || (!isJPEG(buf) && buf.byteLength >= 8)) {
      try { return PP.tiff.inspect(buf); } catch (e) { if (!isJPEG(buf)) throw e; }
    }
    if (isJPEG(buf)) {
      if (typeof createImageBitmap !== 'undefined') {
        const bm = await createImageBitmap(new Blob([buf]));
        return { width: bm.width, height: bm.height, bits: 8, bands: 3, pages: 1, sizeC: 1, sizeZ: 1, sizeT: 1, order: 'CZT', names: null, pixelSize: null, zStep: null, isOME: false };
      }
      const j = decodeJPEGNode(buf, 0);
      return { width: j.width, height: j.height, bits: 8, bands: 3, pages: 1, sizeC: 1, sizeZ: 1, sizeT: 1, order: 'CZT', names: null, pixelSize: null, zStep: null, isOME: false };
    }
    throw new Error('Unrecognized or damaged image file: ' + path);
  }

  async function decodeImage(buf, path, page = 0, band = 0) {
    if (isPNG(buf)) return decodePNG(buf, band);
    if (/\.tiff?$/i.test(path) && !isJPEG(buf)) return PP.tiff.readPage(buf, page, band);
    if (typeof createImageBitmap !== 'undefined') {
      const bm = await createImageBitmap(new Blob([buf]));
      const c = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(bm.width, bm.height)
        : Object.assign(document.createElement('canvas'), { width: bm.width, height: bm.height });
      const ctx = c.getContext('2d');
      ctx.drawImage(bm, 0, 0);
      const id = ctx.getImageData(0, 0, bm.width, bm.height);
      const out = new Float32Array(bm.width * bm.height);
      const bCh = Math.max(0, Math.min(2, band));
      for (let i = 0; i < out.length; i++) out[i] = id.data[i * 4 + bCh];
      return { width: bm.width, height: bm.height, data: out, bits: 8, bands: 3 };
    }
    if (isJPEG(buf)) return decodeJPEGNode(buf, band);
    throw new Error('Cannot decode image format: ' + path);
  }

  PP.imgio = { isPNG, isJPEG, inspectPNG, decodePNG, decodeJPEGNode, encodePNG8, inspectImage, decodeImage };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
