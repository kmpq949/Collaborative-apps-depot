/* PhenoPilot HCI v4.0 — OME-Zarr / NGFF Multiscale Pyramid Reader
 * Supports OME-Zarr v0.4 directory hierarchies (local folder, HTTPS/S3, or Node CLI):
 *   - Reads .zattrs (multiscales, omero channels, physical coordinateTransformations -> pixelSize & zStep)
 *   - Reads .zarray (shape, chunks, dtype, compressor: null/zlib/gzip, dimension_separator '.' or '/')
 *   - Decodes arbitrary 2D/3D/4D/5D (T,C,Z,Y,X) chunked arrays at the optimal pyramid level
 *   - Includes createSampleZarr() helper for automated testing & offline validation
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  async function decompressChunk(bytes, compressor) {
    if (!compressor || compressor.id === 'null') return bytes;
    if (compressor.id === 'zlib' || compressor.id === 'gzip') {
      const mode = compressor.id === 'gzip' ? 'gzip' : 'deflate';
      if (typeof require === 'function') {
        const zlib = require('zlib');
        return new Uint8Array(compressor.id === 'gzip' ? zlib.gunzipSync(bytes) : zlib.inflateSync(bytes));
      }
      if (typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream(mode);
        const w = ds.writable.getWriter();
        w.write(bytes);
        w.close();
        return new Uint8Array(await new Response(ds.readable).arrayBuffer());
      }
      throw new Error(`OME-Zarr compressor "${compressor.id}" requires DecompressionStream or Node zlib.`);
    }
    throw new Error(`Unsupported OME-Zarr compressor: ${compressor.id} (supported: uncompressed, zlib, gzip).`);
  }

  function decodeTyped(bytes, dtype) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = !dtype.startsWith('>');
    const code = dtype.replace(/^[<>|]/, '');
    if (code === 'u1') return Float32Array.from(bytes);
    if (code === 'u2') {
      const n = bytes.byteLength >> 1, out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = dv.getUint16(i * 2, le);
      return out;
    }
    if (code === 'i2') {
      const n = bytes.byteLength >> 1, out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, le);
      return out;
    }
    if (code === 'u4') {
      const n = bytes.byteLength >> 2, out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = dv.getUint32(i * 4, le);
      return out;
    }
    if (code === 'f4') {
      const n = bytes.byteLength >> 2, out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = dv.getFloat32(i * 4, le);
      return out;
    }
    throw new Error('Unsupported OME-Zarr dtype: ' + dtype);
  }

  function parseMultiscales(zattrs) {
    const ms = (zattrs && zattrs.multiscales && zattrs.multiscales[0]) || null;
    const axes = (ms && ms.axes ? ms.axes : [{ name: 'c' }, { name: 'y' }, { name: 'x' }]).map((a) =>
      typeof a === 'string' ? a.toLowerCase() : String(a.name || '').toLowerCase()
    );
    const datasets = (ms && ms.datasets) || [{ path: '0' }];
    const channels = {};
    if (zattrs && zattrs.omero && Array.isArray(zattrs.omero.channels)) {
      zattrs.omero.channels.forEach((ch, i) => {
        if (ch && ch.label) channels['ch' + (i + 1)] = ch.label;
      });
    }
    const levelInfo = datasets.map((d) => {
      const scaleTr = (d.coordinateTransformations || []).find((tr) => tr.type === 'scale');
      const scales = scaleTr ? scaleTr.scale : null;
      const idxOf = (name) => axes.indexOf(name);
      const ix = idxOf('x'), iz = idxOf('z');
      return {
        path: d.path || '0',
        pixelSize: scales && ix >= 0 ? scales[ix] : null,
        zStep: scales && iz >= 0 ? scales[iz] : null
      };
    });
    return { axes, levels: levelInfo, channels };
  }

  /** Assemble 2D plane (Y, X) from chunked Zarr store given axis indices {t, c, z}. */
  async function readPlane(store, levelPath, zarray, axes, coords = {}) {
    const { shape, chunks, dtype, compressor, fill_value = 0, dimension_separator = '.' } = zarray;
    const dim = shape.length;
    const yAx = axes.indexOf('y'), xAx = axes.indexOf('x');
    if (yAx < 0 || xAx < 0) throw new Error('OME-Zarr axes missing y/x.');
    const H = shape[yAx], W = shape[xAx];
    const out = new Float32Array(W * H).fill(fill_value || 0);

    const fixedIdx = axes.map((a, i) => (i === yAx || i === xAx ? -1 : Math.max(0, Math.min(shape[i] - 1, coords[a] || 0))));
    const cyCount = Math.ceil(H / chunks[yAx]);
    const cxCount = Math.ceil(W / chunks[xAx]);

    // Precompute linear strides inside a single chunk
    const cStrides = new Array(dim).fill(1);
    for (let i = dim - 2; i >= 0; i--) cStrides[i] = cStrides[i + 1] * chunks[i + 1];

    for (let cy = 0; cy < cyCount; cy++) {
      for (let cx = 0; cx < cxCount; cx++) {
        const cIdx = fixedIdx.map((v, i) => (i === yAx ? cy : i === xAx ? cx : Math.floor(v / chunks[i])));
        const chunkKey = `${levelPath}/${cIdx.join(dimension_separator)}`;
        const rawBytes = await store.getBytes(chunkKey);
        if (!rawBytes) continue;
        const decoded = decodeTyped(await decompressChunk(rawBytes, compressor), dtype);
        let baseOff = 0;
        for (let i = 0; i < dim; i++) {
          if (i !== yAx && i !== xAx) baseOff += (fixedIdx[i] % chunks[i]) * cStrides[i];
        }
        const y0 = cy * chunks[yAx], x0 = cx * chunks[xAx];
        const yMax = Math.min(chunks[yAx], H - y0), xMax = Math.min(chunks[xAx], W - x0);
        for (let yy = 0; yy < yMax; yy++) {
          const dstRow = (y0 + yy) * W + x0;
          const srcRow = baseOff + yy * cStrides[yAx];
          for (let xx = 0; xx < xMax; xx++) {
            out[dstRow + xx] = decoded[srcRow + xx * cStrides[xAx]];
          }
        }
      }
    }
    return { width: W, height: H, data: out, bits: dtype.includes('2') ? 16 : dtype.includes('4') ? 32 : 8 };
  }

  /** Open an OME-Zarr store (from an in-memory map, FileList map, or HTTP base URL). */
  async function openZarr(store, preferredMaxDim = 1024) {
    const zattrs = await store.getJSON('.zattrs');
    if (!zattrs) throw new Error('Missing .zattrs — not a valid OME-Zarr v0.4 group.');
    const meta = parseMultiscales(zattrs);
    // Pick highest-resolution pyramid level whose width/height fits comfortably within preferredMaxDim
    let chosen = meta.levels[0], chosenArr = null;
    for (const lvl of meta.levels) {
      const arr = await store.getJSON(`${lvl.path}/.zarray`);
      if (!arr) continue;
      chosen = lvl; chosenArr = arr;
      const yAx = meta.axes.indexOf('y'), xAx = meta.axes.indexOf('x');
      if (Math.max(arr.shape[yAx], arr.shape[xAx]) <= preferredMaxDim) break;
    }
    if (!chosenArr) throw new Error('Missing .zarray in OME-Zarr multiscale dataset.');
    const sizeOf = (ax) => { const i = meta.axes.indexOf(ax); return i >= 0 ? chosenArr.shape[i] : 1; };
    const sizeT = sizeOf('t'), sizeC = sizeOf('c'), sizeZ = sizeOf('z');
    const H = sizeOf('y'), W = sizeOf('x');

    // Convert into standard PhenoPilot entry descriptors (16-bit TIFF encoded lazily or directly usable)
    const planes = [];
    for (let t = 0; t < sizeT; t++) {
      for (let z = 0; z < sizeZ; z++) {
        for (let c = 0; c < sizeC; c++) {
          const plane = await readPlane(store, chosen.path, chosenArr, meta.axes, { t, c, z });
          const path = `OME-Zarr/r01c01f01p${String(z + 1).padStart(2, '0')}-ch${c + 1}sk${t + 1}.tiff`;
          planes.push({ path, data: PP.tiff.encode16(plane.data, W, H) });
        }
      }
    }
    return {
      entries: planes,
      channelNames: meta.channels,
      pixelSize: chosen.pixelSize,
      zStep: chosen.zStep,
      levelUsed: chosen.path,
      levelsAvailable: meta.levels.length,
      shape: chosenArr.shape,
      axes: meta.axes
    };
  }

  /** Build an in-memory OME-Zarr v0.4 store from a (C, Z, Y, X) Float32Array stack (for tests & export). */
  function createMemoryZarr(planesByCZ, w, h, opts = {}) {
    const C = planesByCZ.length, Z = planesByCZ[0].length;
    const files = new Map();
    const zattrs = {
      multiscales: [{
        version: '0.4',
        axes: [{ name: 'c', type: 'channel' }, { name: 'z', type: 'space', unit: 'micrometer' }, { name: 'y', type: 'space', unit: 'micrometer' }, { name: 'x', type: 'space', unit: 'micrometer' }],
        datasets: [{
          path: '0',
          coordinateTransformations: [{ type: 'scale', scale: [1, opts.zStep || 2.5, opts.pixelSize || 0.325, opts.pixelSize || 0.325] }]
        }]
      }],
      omero: { channels: (opts.channelNames || Array.from({ length: C }, (_, i) => 'ch' + (i + 1))).map((label) => ({ label })) }
    };
    files.set('.zattrs', JSON.stringify(zattrs));
    files.set('0/.zarray', JSON.stringify({
      zarr_format: 2,
      shape: [C, Z, h, w],
      chunks: [1, 1, h, w],
      dtype: '<u2',
      compressor: null,
      fill_value: 0,
      order: 'C',
      dimension_separator: '.'
    }));
    for (let c = 0; c < C; c++) {
      for (let z = 0; z < Z; z++) {
        const src = planesByCZ[c][z];
        const buf = new ArrayBuffer(w * h * 2);
        const dv = new DataView(buf);
        for (let i = 0; i < w * h; i++) dv.setUint16(i * 2, Math.max(0, Math.min(65535, Math.round(src[i]))), true);
        files.set(`0/${c}.${z}.0.0`, new Uint8Array(buf));
      }
    }
    return {
      files,
      async getJSON(k) { const v = files.get(k); return v ? JSON.parse(v) : null; },
      async getBytes(k) { return files.get(k) || null; }
    };
  }

  /** Build a store adapter over a remote HTTPS OME-Zarr root URL. */
  function httpStore(baseUrl) {
    const base = baseUrl.replace(/\/+$/, '');
    return {
      async getJSON(k) { const r = await fetch(`${base}/${k}`); return r.ok ? r.json() : null; },
      async getBytes(k) { const r = await fetch(`${base}/${k}`); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; }
    };
  }

  PP.zarr = { parseMultiscales, readPlane, openZarr, createMemoryZarr, httpStore };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
