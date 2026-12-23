/* Field-level work done inside a worker: load planes, characterise channels, tune, segment, measure. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision;

  async function bytes(src) {
    if (src.data) return src.data;
    if (src.file) return src.file.arrayBuffer();
    const r = await fetch(src.url);
    if (!r.ok) throw new Error('HTTP ' + r.status + ' reading ' + src.path);
    return r.arrayBuffer();
  }
  async function decodeRaster(buf) {
    if (typeof createImageBitmap !== 'function') throw new Error('PNG and JPEG images can only be read in the browser. Convert them to TIFF for the workstation version.');
    const bmp = await createImageBitmap(new Blob([buf]));
    const cv = new OffscreenCanvas(bmp.width, bmp.height), g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data, n = bmp.width * bmp.height, bands = [0, 1, 2].map(() => new Float32Array(n));
    let gray = true;
    for (let i = 0; i < n; i++) { const a = d[4 * i], b = d[4 * i + 1], c = d[4 * i + 2]; bands[0][i] = a; bands[1][i] = b; bands[2][i] = c; if (a !== b || b !== c) gray = false; }
    return { width: bmp.width, height: bmp.height, bands: gray ? [bands[0]] : bands, bits: 8, float: false, max: 255 };
  }
  async function openImage(src) {
    const buf = await bytes(src);
    if (/\.tiff?$/i.test(src.path)) return { tif: HCI.tiff.open(buf) };
    return { raster: await decodeRaster(buf) };
  }
  /** What is inside the first file: pages, bands, and what the pages mean. */
  async function inspect(src) {
    const o = await openImage(src);
    if (o.raster) return { pages: 1, bands: o.raster.bands.length, width: o.raster.width, height: o.raster.height, bits: 8, order: 'C' };
    const p = await HCI.tiff.readPage(o.tif, 0), d = o.tif.description, n = o.tif.pages.length;
    const g = (re) => { const m = re.exec(d); return m ? +m[1] : 0; };
    const ome = /<OME/.test(d);
    const c = ome ? g(/SizeC="(\d+)"/) : g(/channels=(\d+)/), z = ome ? g(/SizeZ="(\d+)"/) : g(/slices=(\d+)/), t = ome ? g(/SizeT="(\d+)"/) : g(/frames=(\d+)/);
    const names = ome ? [...d.matchAll(/<Channel[^>]*\sName="([^"]+)"/g)].map((m) => m[1]) : [];
    const um = (v) => (Number.isFinite(v) && v > 0 ? v : null), ij = /unit=(\u00B5m|micron|um|µm)/i.test(d), sc = /spatial-calibration-x"[^>]*value="([\d.]+)"/.exec(d), zp = /id="z-position"[^>]*value="(-?[\d.]+)"/.exec(d);
    const px = ome ? +((/PhysicalSizeX="([\d.eE+-]+)"/.exec(d) || [])[1] || 0) : 0;
    return { pages: n, bands: p.bands.length, width: p.width, height: p.height, bits: p.bits, float: p.float, sizeC: c, sizeZ: z, sizeT: t,
      order: ome ? (/DimensionOrder="XY(\w+)"/.exec(d) || [])[1] || 'CZT' : 'CZT', names, pixelSize: um(px) || (ij && o.tif.xres ? um(1 / o.tif.xres) : null) || (sc ? um(+sc[1]) : null), zStep: um(ome ? +((/PhysicalSizeZ="([\d.eE+-]+)"/.exec(d) || [])[1]) : ij ? +((/spacing=([\d.]+)/.exec(d) || [])[1]) : NaN), zPos: zp ? +zp[1] : null };
  }

  /** Load every channel of a field as a max projection over z. */
  async function loadVolume(field, channels) {
    const cache = new Map(), out = { v: {}, w: 0, h: 0, d: 0, b: 1, W: 0, H: 0 }, d = Math.max(...channels.map((c) => field.channels[c].length));
    for (const c of channels) {
      const pls = field.channels[c]; if (pls.length !== d) throw new Error('Channels have different numbers of z planes in ' + field.key);
      for (let k = 0; k < d; k++) {
        const pl = pls[k], key = pl.src.path; if (!cache.has(key)) { if (cache.size > 2) cache.clear(); cache.set(key, await openImage(pl.src)); }
        const o = cache.get(key), im = o.raster || (await HCI.tiff.readPage(o.tif, pl.page || 0)), a = im.bands[pl.band || 0];
        if (!out.w) { out.W = im.width; out.H = im.height; out.b = Math.max(1, Math.ceil(Math.max(Math.max(im.width, im.height) / 540, Math.sqrt((im.width * im.height * d) / 9e6)))); out.w = Math.floor(im.width / out.b); out.h = Math.floor(im.height / out.b); out.d = d; }
        if (!out.v[c]) out.v[c] = new Float32Array(out.w * out.h * d);
        out.v[c].set(V().bin(a, im.width, im.height, out.b).img, k * out.w * out.h);
      }
    }
    return out;
  }
  function view3(vol, R) {
    const r = HCI.volume.analyse(vol, R), { w, h, d } = vol, wh = w * h, out = { images: {}, range: {}, w, h, k: vol.b, fullW: vol.W, fullH: vol.H, spots: new Float32Array(0), result: strip(r) }, nuc = new Int32Array(wh * d), rad = Math.max(1, (R.vol.nuc * 0.35) / r.a);
    r.C.forEach((c, i) => { const s = Math.ceil((R.vol.nuc * 0.35) / R.vol.dz) - 1; for (let z = Math.max(0, c[2] - s); z <= Math.min(d - 1, c[2] + s); z++) for (let y = Math.max(0, Math.floor(c[1] - rad)); y <= Math.min(h - 1, c[1] + rad); y++) for (let x = Math.max(0, Math.floor(c[0] - rad)); x <= Math.min(w - 1, c[0] + rad); x++) if (Math.hypot(x - c[0], y - c[1]) <= rad) nuc[z * wh + y * w + x] = i + 1; });
    for (const c in vol.v) out.range[c] = V().percentiles(vol.v[c], [20, 99.8], 200000);
    return Object.assign(out, { stack: { d, images: vol.v, nuc, cell: r.O.lab } });
  }
  /** Nuclear diameter in a dense stack: the blob size that responds most strongly in single planes. Packing does not confuse it. */
  async function planeDiam(field, channel, px) {
    const p = field.channels[channel], score = new Map();
    for (const f of [0.2, 0.3, 0.4]) {
      const pl = p[Math.floor(p.length * f)], o = await openImage(pl.src), im = o.raster || (await HCI.tiff.readPage(o.tif, pl.page || 0)), b = Math.max(1, Math.floor(1 / px)), B = V().bin(im.bands[pl.band || 0], im.width, im.height, b), all = new Uint8Array(B.w * B.h).fill(1), res = [];
      for (let D = 5; D <= 18; D *= 1.09) { const s = D / px / b / 3.5; if (s < 0.55) continue; const g = V().gauss(B.img, B.w, B.h, s), k = V().gauss(B.img, B.w, B.h, s * 1.6); for (let i = 0; i < g.length; i++) g[i] -= k[i]; const pk = V().peaks(g, all, B.w, B.h, Math.max(1.5, 1.2 * s), 0).map((q) => g[q]).sort((x, y) => y - x); if (pk.length < 5) continue; res.push([D, HCI.stats.median(pk.slice(0, Math.max(5, Math.floor(pk.length * 0.15))))]); }
      const top = Math.max(...res.map((r) => r[1])); for (const [D, v] of res) score.set(D, (score.get(D) || 0) + v / top);
    }
    let best = null; for (const [D, v] of score) if (!best || v > best[1]) best = [D, v]; return best ? best[0] : null;
  }
  /** Brightness of each whole nucleus in every channel, relative to its field, with its position (-1..1). */
  function lamp(F, R) {
    const { P, S } = segmentField(F, R), sh = V().shapes(S.lab, P.w, P.h, S.n), out = {};
    for (const c in F.images) { const im = V().bin(F.images[c], F.w, F.h, P.b).img, s = new Float64Array(S.n + 1); for (let i = 0; i < im.length; i++) s[S.lab[i]] += im[i] - (R.offsets[c] || 0); const v = []; for (let l = 1; l <= S.n; l++) if (!sh.edge[l]) v.push([((sh.x[l] + 0.5) / P.w) * 2 - 1, ((sh.y[l] + 0.5) / P.h) * 2 - 1, s[l] / sh.area[l]]); const m = V().median(v.map((q) => q[2])); out[c] = m > 0 ? v.map((q) => [q[0], q[1], Math.min(4, q[2] / m)]) : []; }
    return out;
  }

  /** Transmitted light through a stack: keep the sharpest plane, a projection would smear it. */
  const crisp = (im, w, h) => { let s = 0, m = 0, n = 0; for (let y = 2; y < h - 2; y += 3) for (let x = 2; x < w - 2; x += 3) { const p = y * w + x; s += (im[p + 1] - im[p - 1]) ** 2 + (im[p + w] - im[p - w]) ** 2; m += im[p]; n++; } return s / n / ((m / n) ** 2 || 1); };
  async function loadField(field, only, gray, D, want) {
    const cache = new Map(), out = { images: {}, w: 0, h: 0, max: null, bits: 0, z: 0 };
    for (const c of Object.keys(field.channels)) {
      if (only && !only.includes(c)) continue;
      let acc = null, sharp = -1, k3 = 0; const dc = D && want.includes(c) && D.waves[c], nz = field.channels[c].length; let stack = null;
      for (const pl of field.channels[c]) {
        const k = pl.src.path;
        if (!cache.has(k)) cache.set(k, await openImage(pl.src));
        const o = cache.get(k), im = o.raster || (await HCI.tiff.readPage(o.tif, pl.page || 0)), b = im.bands[pl.band || 0];
        if (!b) throw new Error('Channel ' + c + ' is missing from ' + k);
        if (!out.w) { out.w = im.width; out.h = im.height; out.max = im.max; out.bits = im.bits; }
        if (im.width !== out.w || im.height !== out.h) throw new Error('Channels have different image sizes in ' + field.key);
        if (dc) { if (!stack) { if (out.w * out.h * nz > 1.3e8) throw new Error(`This stack is too large to deconvolve (${out.w} x ${out.h} x ${nz}). Turn deconvolution off, or export with 2 x 2 binning.`); stack = new Float32Array(out.w * out.h * nz); } stack.set(b, k3++ * out.w * out.h); }
        if (gray && gray[c] && field.channels[c].length > 1) { const s = crisp(b, im.width, im.height); if (s > sharp) { sharp = s; acc = b; } continue; }
        if (!acc) acc = dc ? b.slice() : b; else for (let i = 0; i < acc.length; i++) if (b[i] > acc[i]) acc[i] = b[i];
      }
      out.z = Math.max(out.z, field.channels[c].length);
      out.images[c] = acc;
      if (stack) { // sharpen plane by plane in depth, then flatten the same way as the original
        const n = out.w * out.h, use3 = nz >= 3 && D.dz; let m = null;
        for (let z = 0; z < (use3 ? 1 : nz); z++) { const q = HCI.deconv.channel(use3 ? stack : stack.subarray(z * n, (z + 1) * n), out.w, out.h, use3 ? nz : 1, c, D); if (!q) break; if (!m) m = q.slice(0, n); for (let p = use3 ? n : 0; p < q.length; p++) { const i = p % n; if (q[p] > m[i]) m[i] = q[p]; } }
        if (m) (out.sharp = out.sharp || {})[c] = m;
      }
    }
    return out;
  }

  /** Characterise each channel of a sample field. */
  function describe(F) {
    const res = {};
    for (const c in F.images) {
      const im = F.images[c], [p01, p50, p99, p999] = V().percentiles(im, [0.5, 50, 99, 99.9], 200000);
      let sat = 0, peak = 0;
      for (let i = 0; i < im.length; i++) if (im[i] > peak) peak = im[i];
      const cap = F.max || Infinity;
      // 12- and 14-bit cameras saturate below the container maximum
      const caps = [cap, 4095, 16383].filter((v) => v <= cap);
      const at = caps.find((v) => peak === v);
      if (at) for (let i = 0; i < im.length; i++) if (im[i] >= at) sat++;
      const nz = V().noise(im, F.w, F.h), mid = (p50 - p01) / (p999 - p01 || 1);
      const d = { offset: p01, p50, p99, p999, noise: nz, snr: (p99 - p50) / (nz || 1), saturated: sat / im.length, bright: mid > 0.35 && mid < 0.75 && (p50 - p01) > 8 * nz };
      d.diams = V().diameterHypotheses(im, F.w, F.h);
      d.nucLike = 0;
      if (d.diams.length) {
        const P = V().prepare(im, F.w, F.h, d.diams[0]), S = V().segmentPrepared(P, { method: 'li', smooth: 1.2, split: 0.85, sens: 1 }), q = V().score(P, S);
        d.nucLike = q.total * (q.n >= 3 ? 1 : 0.4); d.objects = q.n;
      }
      res[c] = d;
    }
    return res;
  }

  function tune(F, channel, diams, cands) {
    const rows = [];
    for (const diam of diams) {
      const P = V().prepare(F.images[channel], F.w, F.h, diam);
      for (const c of cands) rows.push(Object.assign({ diam }, c, V().score(P, V().segmentPrepared(P, c))));
    }
    return rows;
  }

  /** Spot-enhanced image: difference of Gaussians. */
  function dog(img, w, h, s) { const a = V().gauss(img, w, h, s), b = V().gauss(img, w, h, s * 2.2); for (let i = 0; i < a.length; i++) a[i] -= b[i]; return a; }

  function segmentField(F, R, override) {
    const sp = Object.assign({}, R.seg, override || {});
    const P = V().prepare(F.images[R.segChannel], F.w, F.h, R.diam), S = V().segmentPrepared(P, sp);
    return { P, S, q: V().score(P, S), sp };
  }

  /** Cell territory around each nucleus. Returns labels on the binned grid. */
  function growCells(F, R, P, S, sh) {
    const w = P.w, h = P.h, n = w * h, fg = new Uint8Array(n);
    if (R.membrane && F.images[R.membrane.channel]) {
      const im = V().bin(F.images[R.membrane.channel], F.w, F.h, P.b).img, m = HCI.membrane.segment(im, S, w, h, P.d, V().noise(im, w, h), sh, R.membrane.reach * P.d), c = m.cell, inner = new Uint8Array(n);
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; inner[p] = c[p] && c[p - 1] === c[p] && c[p + 1] === c[p] && c[p - w] === c[p] && c[p + w] === c[p] ? 1 : 0; }
      for (let i = 0; i < n; i++) fg[i] = S.lab[i] ? 0 : 1;
      return { cell: c, dist: V().edt(fg, w, h), rim: V().edt(inner, w, h), loops: m.loops };
    }
    for (let i = 0; i < n; i++) fg[i] = S.lab[i] ? 0 : 1;
    const dist = V().edt(fg, w, h), reach = R.body.reach * P.d, mask = new Uint8Array(n), m = new Float32Array(n), cell = Int32Array.from(S.lab);
    let body = null, t = -Infinity;
    if (R.body.channel && F.images[R.body.channel]) {
      body = V().gauss(V().bin(F.images[R.body.channel], F.w, F.h, P.b).img, w, h, 1);
      t = R.body.threshold;
    }
    for (let i = 0; i < n; i++) { mask[i] = S.lab[i] || (dist[i] <= reach && (!body || body[i] > t)) ? 1 : 0; m[i] = -dist[i]; }
    V().watershed(m, mask, w, h, cell);
    return { cell, dist };
  }

  function analyse(F, R, override) {
    const { P, S, q, sp } = segmentField(F, R, override), w = P.w, h = P.h, b = P.b, n = S.n, sh = V().shapes(S.lab, w, h, n);
    const { cell, dist, rim, loops } = growCells(F, R, P, S, sh), chans = Object.keys(F.images), cols = ['x', 'y', 'nuc_area', 'nuc_solidity', 'nuc_ecc', 'nuc_form', 'cell_area', 'edge'], data = [];
    const add = (name, arr) => { cols.push(name); data.push(arr); };
    const A = (f) => { const a = new Float32Array(n); for (let l = 1; l <= n; l++) a[l - 1] = f(l); return a; };
    const ca = new Float64Array(n + 1);
    for (let i = 0; i < cell.length; i++) ca[cell[i]]++;
    data.push(A((l) => (sh.x[l] + 0.5) * b), A((l) => (sh.y[l] + 0.5) * b), A((l) => sh.area[l] * b * b), A((l) => sh.solidity[l]), A((l) => sh.ecc[l]),
      A((l) => Math.min(1, (4 * Math.PI * sh.area[l]) / (sh.perim[l] ** 2 || 1))), A((l) => ca[l] * b * b), A((l) => sh.edge[l]));
    if (loops) { add('mem_ok', A((l) => (loops[l - 1].ok ? 1 : 0))); add('mem_support', A((l) => loops[l - 1].support)); add('mem_snr', A((l) => loops[l - 1].mean)); }
    const small = {}, sat = {}, fine2 = {}, used = HCI.deconv ? HCI.deconv.uses(R) : [], structure = (c) => fine2[c] || small[c], level = (c) => { const z = (R.noise[c] || 1) / b; return Math.max(1e-6, fine2[c] ? Math.max(z, V().noise(fine2[c], w, h)) : z); };
    for (const c of used) { if (!F.sharp || !F.sharp[c]) continue; const im = V().bin(F.sharp[c], F.w, F.h, b).img; for (let i = 0; i < im.length; i++) im[i] -= R.offsets[c] || 0; fine2[c] = im; }
    for (const c of chans) {
      const off = R.offsets[c] || 0, im = V().bin(F.images[c], F.w, F.h, b).img;
      for (let i = 0; i < im.length; i++) im[i] -= off;
      small[c] = im;
      const ns = new Float64Array(n + 1), n2 = new Float64Array(n + 1), rs = new Float64Array(n + 1), rn = new Float64Array(n + 1), tx = new Float64Array(n + 1), cs = new Float64Array(n + 1), ms = new Float64Array(n + 1), mn = new Float64Array(n + 1);
      const rad = new Float64Array(n + 1), gf = new Float64Array(n + 1), gc = new Float64Array(n + 1), eq = (l) => Math.sqrt(ca[l] / Math.PI) || 1;
      const fine = V().gauss(im, w, h, 0.8), wide = V().gauss(im, w, h, 2.5), of = HCI.organelle.open(im, w, h, 2), oc2 = HCI.organelle.open(im, w, h, 5);
      for (let i = 0; i < im.length; i++) {
        const l = cell[i]; if (!l) continue;
        const v = im[i], dd = fine[i] - wide[i];
        cs[l] += v; tx[l] += dd * dd; rad[l] += v * Math.min(1, dist[i] / eq(l)); gf[l] += Math.max(0, v - (of[i] - off)); gc[l] += Math.max(0, v - (oc2[i] - off));
        if (S.lab[i]) { ns[l] += v; n2[l] += v * v; }
        if (rim && rim[i] <= 1.5) { ms[l] += v; mn[l]++; }
        else if (!S.lab[i] && dist[i] > 1.01 && (!rim || rim[i] > 2.5)) { rs[l] += v; rn[l]++; } // leave a one-pixel gap so nuclear signal does not leak into the ring
      }
      add(c + '|nuc_mean', A((l) => ns[l] / sh.area[l]));
      add(c + '|nuc_total', A((l) => (ns[l] * b * b)));
      add(c + '|nuc_cv', A((l) => { const m = ns[l] / sh.area[l]; return m > 0 ? Math.sqrt(Math.max(0, n2[l] / sh.area[l] - m * m)) / m : NaN; }));
      add(c + '|cyto_mean', A((l) => (rn[l] > 3 ? rs[l] / rn[l] : NaN)));
      add(c + '|cell_mean', A((l) => cs[l] / ca[l]));
      add(c + '|nc_ratio', A((l) => { const r = rn[l] > 3 ? rs[l] / rn[l] : NaN; return r > 2 * (R.noise[c] || 0) / b ? ns[l] / sh.area[l] / r : NaN; }));
      if (rim) { add(c + '|mem_mean', A((l) => (mn[l] ? ms[l] / mn[l] : NaN))); add(c + '|mem_excess', A((l) => (mn[l] && rn[l] > 3 ? ms[l] / mn[l] - rs[l] / rn[l] : NaN))); add(c + '|mem_ratio', A((l) => { const r = rn[l] > 3 ? rs[l] / rn[l] : NaN; return r > 2 * (R.noise[c] || 0) / b ? ms[l] / mn[l] / r : NaN; })); }
      add(c + '|texture', A((l) => { const m = cs[l] / ca[l]; return m > 0 ? Math.sqrt(tx[l] / ca[l]) / m : NaN; }));
      add(c + '|radial', A((l) => (cs[l] > 0 ? rad[l] / cs[l] : NaN))); // 0 hugs the nucleus, 1 sits at the cell edge
      add(c + '|granular_fine', A((l) => (cs[l] > 0 ? gf[l] / cs[l] : NaN))); add(c + '|granular_coarse', A((l) => (cs[l] > 0 ? gc[l] / cs[l] : NaN)));
      const cap = F.max; let k = 0;
      if (cap) for (let i = 0; i < F.images[c].length; i += 3) { const v = F.images[c][i]; if (v === cap || v === 4095 || v === 16383) k++; }
      sat[c] = k / Math.ceil(F.images[c].length / 3);
    }
    // Trafficking: where a labelled molecule sits — on the surface, in vesicles inside, or already in a second compartment
    if (R.traffic && small[R.traffic.channel]) {
      const tc = R.traffic.channel, px = R.traffic.scale / b, nz = level(tc);
      let partner = null;
      if (R.traffic.partner && small[R.traffic.partner]) partner = HCI.organelle.mask(structure(R.traffic.partner), w, h, Math.max(0.8, px), R.traffic.k || 3, level(R.traffic.partner));
      const t = HCI.traffic.compartments(small[tc], cell, S.lab, rim || dist, w, h, n, Math.max(0.9, px), 3 * nz, partner, Math.max(1.5, 2.5 / b), fine2[tc]);
      add(tc + '|at_surface', A((l) => (t.sn[l] > 3 ? t.surf[l] / t.sn[l] : NaN)));
      add(tc + '|internal', A((l) => (t.inn[l] > 10 ? t.inner[l] / t.inn[l] : NaN)));
      add(tc + '|in_out', A((l) => (t.sn[l] > 3 && t.inn[l] > 10 && t.surf[l] > 0 ? t.inner[l] / t.inn[l] / (t.surf[l] / t.sn[l]) : NaN)));
      add(tc + '|taken_in', A((l) => (t.sn[l] > 3 && t.inn[l] > 10 ? (100 * t.inner[l]) / (t.inner[l] + t.surf[l] || NaN) : NaN)));
      add(tc + '|vesicles', A((l) => t.ves[l]));
      add(tc + '|ves_bright', A((l) => (t.ves[l] ? t.amp[l] / t.ves[l] : NaN)));
      if (partner) { add(tc + '|ves_delivered', A((l) => (t.ves[l] >= 2 ? (100 * t.vesIn[l]) / t.ves[l] : NaN))); add('ves_n', A((l) => t.ves[l])); add('ves_in', A((l) => t.vesIn[l])); }
    }
    if (R.organelle && small[R.organelle.channel]) {
      const O = HCI.organelle, oc = R.organelle.channel, px = R.organelle.scale / b, mk = O.mask(structure(oc), w, h, Math.max(0.8, px), R.organelle.k || 3, level(oc));
      const net = O.network(mk, cell, w, h, n), sc = b, ar = b * b;
      add('net_area', A((l) => net.area[l] * ar)); add('net_px', A((l) => net.area[l])); add('net_objects', A((l) => net.count[l])); add('net_length', A((l) => net.len[l] * sc));
      add('net_branches', A((l) => net.br[l])); add('net_branchlen', A((l) => (net.len[l] * sc) / Math.max(1, net.br[l] + net.ends[l] / 2))); add('net_objlen', A((l) => (net.count[l] ? (net.len[l] * sc) / net.count[l] : NaN)));
      add('net_fragments', A((l) => (net.area[l] > 0 ? net.count[l] / (net.area[l] * ar) : NaN))); add('net_share', A((l) => net.area[l] / ca[l]));
      for (const c of chans) { const v = small[c], t = new Float64Array(n + 1); for (let i = 0; i < v.length; i++) if (mk[i] && cell[i]) t[cell[i]] += v[i]; add(c + '|in_net', A((l) => (net.area[l] > 3 ? t[l] / net.area[l] : NaN))); }
      if (R.organelle.partner && small[R.organelle.partner]) {
        const pm = O.mask(structure(R.organelle.partner), w, h, Math.max(0.8, px), R.organelle.k || 3, level(R.organelle.partner)), ov = O.overlap(mk, pm, cell, n), vo = O.overlap(pm, mk, cell, n);
        add('net_engulfed', A((l) => (ov.inA[l] > 3 ? ov.both[l] / ov.inA[l] : NaN))); add('net_onpartner', A((l) => (vo.inA[l] > 3 ? vo.both[l] / vo.inA[l] : NaN)));
        add('cell_px', A((l) => ca[l])); add('net_px_in', A((l) => ov.both[l])); add('net_ppx', A((l) => vo.inA[l])); add('net_ppx_in', A((l) => vo.both[l]));
      }
    }
    const spots = [];
    for (const sc of R.spots || []) {
      if (!F.images[sc.channel]) continue;
      const g = dog((used.includes(sc.channel) && F.sharp && F.sharp[sc.channel]) || F.images[sc.channel], F.w, F.h, sc.sigma), full = new Uint8Array(g.length), region = sc.where === 'cell' ? cell : S.lab;
      const at = (x, y) => region[Math.min(h - 1, (y / b) | 0) * w + Math.min(w - 1, (x / b) | 0)];
      for (let y = 0; y < F.h; y++) for (let x = 0; x < F.w; x++) full[y * F.w + x] = at(x, y) ? 1 : 0;
      const pk = V().peaks(g, full, F.w, F.h, Math.max(1.5, 1.5 * sc.sigma), sc.threshold), cnt = new Float64Array(n + 1), sum = new Float64Array(n + 1);
      for (const p of pk) { const x = p % F.w, y = (p / F.w) | 0, l = at(x, y); cnt[l]++; sum[l] += g[p]; spots.push(x, y); }
      add(sc.channel + '|spots', A((l) => cnt[l]));
      add(sc.channel + '|spot_signal', A((l) => (cnt[l] ? sum[l] / cnt[l] : NaN)));
    }
    for (let i = 0; i < chans.length; i++) for (let j = i + 1; j < chans.length; j++) {
      const [p, r] = [chans[i], chans[j]];
      if (p === R.segChannel || r === R.segChannel || !R.coloc) continue;
      const X = small[p], Y = small[r], s = [0, 1, 2, 3, 4].map(() => new Float64Array(n + 1));
      for (let k = 0; k < cell.length; k++) { const l = cell[k]; if (!l) continue; s[0][l] += X[k]; s[1][l] += Y[k]; s[2][l] += X[k] * X[k]; s[3][l] += Y[k] * Y[k]; s[4][l] += X[k] * Y[k]; }
      add(p + '~' + r + '|pearson', A((l) => { const N = ca[l]; return (N * s[4][l] - s[0][l] * s[1][l]) / Math.sqrt((N * s[2][l] - s[0][l] ** 2) * (N * s[3][l] - s[1][l] ** 2) || NaN); }));
    }
    // Focus: how steep nuclear edges are relative to nuclear brightness. Independent of cell number.
    const g = P.cache.grad; let e = 0, ne = 0, f = 0, nf = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; if (!S.lab[p]) continue; f += P.flat[p]; nf++; if (!S.lab[p - 1] || !S.lab[p + 1] || !S.lab[p - w] || !S.lab[p + w]) { e += g[p]; ne++; } }
    const sharp = ne && f > 0 ? (e / ne / (f / nf)) * P.d : null;
    return { cols, data, n, q, sp, sharp, sat, P, S, cell, spots };
  }

  const strip = (r) => ({ cols: r.cols, data: r.data, n: r.n, q: r.q, sp: r.sp, sharp: r.sharp, sat: r.sat, prof: r.prof, lambda: r.lambda });

  /** Full field job with one self-repair attempt when the result scores badly. */
  function field(F, R, override) {
    let r = analyse(F, R, override), repaired = null;
    if (!override && R.repairBelow && r.q.total < R.repairBelow && r.n) {
      const P = r.P; let best = null;
      for (const c of V().candidates(1)) { const q = V().score(P, V().segmentPrepared(P, c)); if (!best || q.total > best.q.total) best = { c, q }; }
      if (best && best.q.total > r.q.total + 0.1) { repaired = { from: r.q.total, to: best.q.total, seg: best.c }; r = analyse(F, R, best.c); }
    }
    return Object.assign(strip(r), { repaired });
  }

  /** Spot calibration on one sample field: background variation inside nuclei, and how high the peaks stand, at each spot size tried. */
  function spotNoise(F, R, channel, sigmas) {
    const { P, S } = segmentField(F, R), im = (F.sharp || {})[channel] || F.images[channel], inside = new Uint8Array(F.w * F.h);
    for (let y = 0; y < F.h; y++) for (let x = 0; x < F.w; x++) inside[y * F.w + x] = S.lab[Math.min(P.h - 1, (y / P.b) | 0) * P.w + Math.min(P.w - 1, (x / P.b) | 0)] ? 1 : 0;
    const st = Math.max(1, Math.floor(im.length / 400000));
    return sigmas.map((sigma) => {
      const g = dog(im, F.w, F.h, sigma), v = []; for (let y = 0; y < F.h; y++) for (let x = 0; x < F.w; x += st) if (inside[y * F.w + x]) v.push(g[y * F.w + x]);
      if (v.length < 50) return null; const m = V().median(v), mad = V().median(v.map((x) => Math.abs(x - m))) * 1.4826;
      return { mad, tops: Float32Array.from(V().peaks(g, inside, F.w, F.h, Math.max(1.5, 1.5 * sigma), 3 * mad), (p) => g[p]) };
    });
  }

  /** Is there usable signal around nuclei in this channel? Also returns an Otsu level for the cell body. */
  function bodySignal(F, R) {
    const { P, S } = segmentField(F, R), n = P.w * P.h, fg = new Uint8Array(n), out = {};
    for (let i = 0; i < n; i++) fg[i] = S.lab[i] ? 0 : 1;
    const dist = V().edt(fg, P.w, P.h);
    for (const c in F.images) {
      const im = V().gauss(V().bin(F.images[c], F.w, F.h, P.b).img, P.w, P.h, 1), ring = [], far = [];
      for (let i = 0; i < n; i += 2) if (dist[i] > 1 && dist[i] < 0.4 * P.d) ring.push(im[i]); else if (dist[i] > 1.5 * P.d) far.push(im[i]);
      const lo = V().percentiles(im, [1])[0], base = far.length > 200 ? V().median(far) : lo;
      out[c] = { contrast: ring.length ? (V().median(ring) - base) / (Math.abs(base - (R.offsets[c] || 0)) * 0.1 + V().noise(im, P.w, P.h) * 2 + 1e-6) : 0, threshold: V().THRESH.li(V().histogram(im, 256)) };
    }
    return out;
  }

  /** How well does each channel support closed membrane loops? */
  function membraneProbe(F, R, channels) {
    const { P, S } = segmentField(F, R), sh = V().shapes(S.lab, P.w, P.h, S.n), out = {};
    for (const c of channels) { const im = V().bin(F.images[c], F.w, F.h, P.b).img, m = HCI.membrane.segment(im, S, P.w, P.h, P.d, V().noise(im, P.w, P.h), sh, 3 * P.d); out[c] = { traced: S.n ? m.loops.filter((l) => l.ok).length / S.n : 0, snr: V().median(m.loops.map((l) => l.mean)) }; }
    return out;
  }

  function view(F, R, override, size) {
    const r = analyse(F, R, override), k = Math.max(1, Math.ceil(Math.max(F.w, F.h) / size)), out = { images: {}, range: {} };
    for (const c in F.images) { const B = V().bin(F.images[c], F.w, F.h, k); out.images[c] = B.img; out.range[c] = V().percentiles(F.images[c], [20, 99.8]); out.w = B.w; out.h = B.h; }
    for (const c in F.sharp || {}) { (out.sharp = out.sharp || {})[c] = V().bin(F.sharp[c], F.w, F.h, k).img; }
    const up = (lab) => { const a = new Int32Array(out.w * out.h); for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) a[y * out.w + x] = lab[Math.min(r.P.h - 1, ((y * k + k / 2) / r.P.b) | 0) * r.P.w + Math.min(r.P.w - 1, ((x * k + k / 2) / r.P.b) | 0)]; return a; };
    return Object.assign(out, { k, nuc: up(r.S.lab), cell: up(r.cell), spots: Float32Array.from(r.spots), fullW: F.w, fullH: F.h, result: strip(r) });
  }

  async function handle(job) {
    if (job.type === 'inspect') return inspect(job.src);
    const R = job.recipe, mode = R && R.mode;
    if (job.type === 'planeDiam') return planeDiam(job.field, job.channel, job.px);
    if (mode === '3d') { const vol = await loadVolume(job.field, R.channels); return job.type === 'view' ? view3(vol, R) : Object.assign(strip(HCI.volume.analyse(vol, R)), {}); }
    const D = R && R.deconv, F = await loadField(job.field, job.only, job.gray || (R && R.gray), D, D && (job.type === 'spotNoise' ? (D.spots ? [job.channel] : []) : job.type === 'field' ? HCI.deconv.uses(R) : job.type === 'view' ? HCI.deconv.shows(R) : []));
    if (job.type === 'lamp') return lamp(F, R);
    const flat = job.flat || (R && R.flat);
    if (flat) for (const c in F.images) if (flat[c]) { HCI.illum.apply(F.images[c], F.w, F.h, flat[c].coef, flat[c].off); if (F.sharp && F.sharp[c]) HCI.illum.apply(F.sharp[c], F.w, F.h, flat[c].coef, flat[c].off); }
    if (mode === 'bf') {
      const r = HCI.brightfield.analyse(F, R, job.override); if (job.type === 'field') return strip(r);
      const o = { images: {}, range: {}, spots: new Float32Array(0), k: r.S.b, w: r.S.w, h: r.S.h, fullW: F.w, fullH: F.h, nuc: r.S.lab, cell: Int32Array.from(r.S.lab), result: strip(r) };
      for (const c in F.images) { o.images[c] = V().bin(F.images[c], F.w, F.h, r.S.b).img; o.range[c] = V().percentiles(F.images[c], R.gray[c] ? [0.3, 99.7] : [20, 99.8]); } return o;
    }
    if (job.type === 'describe') return { stats: describe(F), w: F.w, h: F.h, bits: F.bits, z: F.z };
    if (job.type === 'tune') return tune(F, job.channel, job.diams, job.candidates);
    if (job.type === 'body') return bodySignal(F, job.recipe);
    if (job.type === 'spotNoise') return spotNoise(F, job.recipe, job.channel, job.sigmas);
    if (job.type === 'field') return field(F, job.recipe, job.override);
    if (job.type === 'membrane') return membraneProbe(F, job.recipe, job.channels);
    if (job.type === 'view') return view(F, job.recipe, job.override, job.size || 1000);
    throw new Error('Unknown job ' + job.type);
  }

  HCI.measure = { handle, inspect, loadField, describe, tune, analyse, field, view, bodySignal, spotNoise };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
