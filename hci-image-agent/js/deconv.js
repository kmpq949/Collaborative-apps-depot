/* Deconvolution: puts blurred light back where it came from, using the blur the objective is known to cause.
   Richardson-Lucy with a blur computed from aperture, immersion, wavelength and voxel size. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const INDEX = { air: 1, water: 1.333, silicone: 1.406, oil: 1.515 }, TILE = 256, STRENGTH = { light: 8, standard: 15, strong: 30 };

  /** Bessel J0 (Abramowitz & Stegun 9.4.1 and 9.4.3). */
  function j0(x) {
    x = Math.abs(x);
    if (x < 3) { const t = (x / 3) ** 2; return 1 + t * (-2.2499997 + t * (1.2656208 + t * (-0.3163866 + t * (0.0444479 + t * (-0.0039444 + t * 0.00021))))); }
    const t = 3 / x, f = 0.79788456 + t * (-0.00000077 + t * (-0.0055274 + t * (-0.00009512 + t * (0.00137237 + t * (-0.00054125 + t * 0.00013558))))), a = x - 0.78539816 + t * (-0.04166397 + t * (-0.00003954 + t * (0.00262573 + t * (-0.00054125 + t * (-0.00029333 + t * 0.00013558)))));
    return (f * Math.cos(a)) / Math.sqrt(x);
  }
  /** Light intensity at r, z (µm) from a point source, scalar diffraction theory. */
  function point(r, z, na, ni, lam) {
    const k = (2 * Math.PI) / lam, N = Math.max(60, Math.ceil(12 + k * na * r + k * Math.abs(z) * (ni - Math.sqrt(ni * ni - na * na)))); let re = 0, im = 0;
    for (let i = 0; i < N; i++) { const p = (i + 0.5) / N, a = j0(k * na * r * p) * p, ph = k * z * Math.sqrt(ni * ni - na * na * p * p); re += a * Math.cos(ph); im += a * Math.sin(ph); }
    return (re * re + im * im) / (N * N) * 4;
  }

  /** Best Gaussian width for a profile sampled from zero outwards. */
  function width(x, y) {
    let best = [1, Infinity]; const top = y[0];
    for (let s = x[1]; s < x[x.length - 1]; s *= 1.02) { let e = 0; for (let i = 0; i < x.length; i++) e += (y[i] / top - Math.exp(-(x[i] ** 2) / (2 * s * s))) ** 2; if (e < best[1]) best = [s, e]; }
    return best[0];
  }

  /**
   * The blur for one channel. Confocal: one Gaussian across and one in depth, the usual close fit to a pinholed spot.
   * Widefield stack: the full diffraction pattern at every depth offset, because out-of-focus light spreads but is never lost.
   * o: na, ni, em, ex (µm), px, dz (µm), confocal, planes
   */
  function blur(o) {
    const lat = (0.51 * o.em) / o.na, ax = o.em / (o.ni - Math.sqrt(o.ni ** 2 - o.na ** 2)), R = [], Z = []; for (let i = 0; i < 26; i++) { R.push((i * 1.2 * lat) / 25); Z.push((i * 0.9 * ax) / 25); }
    const spot = (r, z) => {
      if (!o.confocal) return point(r, z, o.na, o.ni, o.em);
      let s = 0; const rp = (0.61 * o.em) / o.na; // detection averaged over a pinhole one Airy disk wide
      for (const [f, n] of [[0, 1], [0.5, 6], [0.9, 6]]) for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; s += (f === 0 ? 1 : f === 0.5 ? 0.6 : 0.6) * point(Math.hypot(r + f * rp * Math.cos(a), f * rp * Math.sin(a)), z, o.na, o.ni, o.em); }
      return s * point(r, z, o.na, o.ni, o.ex);
    };
    const sr = width(R, R.map((r) => spot(r, 0))), sz = width(Z, Z.map((z) => spot(0, z))), out = { confocal: !!o.confocal, sx: sr / o.px, sz: o.planes > 1 && o.dz ? sz / o.dz : 0, fwhm: 2.355 * sr, fwhmZ: 2.355 * sz, px: o.px, dz: o.dz || 0 };
    if (!o.confocal && o.planes > 1 && o.dz) { // out-of-focus rings are not Gaussian, so keep the exact shape
      const step = Math.min(o.px, lat) / 4, nr = Math.ceil((TILE / 2 * 1.42 * o.px) / step) + 2; out.table = []; out.step = step;
      for (let k = 0; k < o.planes; k++) { const t = new Float32Array(nr); for (let i = 0; i < nr; i++) t[i] = point(i * step, k * o.dz, o.na, o.ni, o.em); out.table.push(t); }
    }
    return out;
  }
  /** Is there anything to restore? Blur narrower than one voxel was never recorded. */
  function worth(b) { return { across: 2.355 * b.sx >= 1, depth: b.sz > 0 && 2.355 * b.sz >= 1 }; }

  function taps(s) { if (s < 0.2) return Float32Array.of(1); const r = Math.max(1, Math.ceil(3.2 * s)), k = new Float32Array(r + 1); let t = 0; for (let i = 0; i <= r; i++) { k[i] = Math.exp(-(i * i) / (2 * s * s)); t += i ? 2 * k[i] : k[i]; } return k.map((v) => v / t); }
  const mirror = (i, n) => { if (n === 1) return 0; const p = 2 * n; i = ((i % p) + p) % p; return i < n ? i : p - 1 - i; };
  /** Convolve lines `step` apart with a symmetric kernel, reflecting at the ends. */
  function across(a, o, w, h, k) { // along x
    const r = k.length - 1, k0 = k[0]; if (!r) { if (o !== a) o.set(a); return; } const row = new Float32Array(w + 2 * r);
    for (let y = 0; y < h; y++) { const p = y * w; row.set(a.subarray(p, p + w), r); for (let i = 1; i <= r; i++) { row[r - i] = a[p + mirror(-i, w)]; row[r + w - 1 + i] = a[p + mirror(w - 1 + i, w)]; } for (let x = 0; x < w; x++) { let v = k0 * row[x + r]; for (let i = 1; i <= r; i++) v += k[i] * (row[x + r - i] + row[x + r + i]); o[p + x] = v; } }
  }
  function lines(a, o, len, n, k) { // along the slow axis: n lines of `len` values each
    const r = k.length - 1; for (let y = 0; y < n; y++) { const p = y * len, k0 = k[0]; for (let x = 0; x < len; x++) o[p + x] = k0 * a[p + x]; for (let i = 1; i <= r; i++) { const u = mirror(y - i, n) * len, d = mirror(y + i, n) * len, c = k[i]; for (let x = 0; x < len; x++) o[p + x] += c * (a[u + x] + a[d + x]); } }
  }
  function maker(b, w, h, d) {
    const wh = w * h, t1 = new Float32Array(wh * d), kx = taps(b.sx);
    const kz = d > 1 ? taps(b.sz) : null;
    return (a, o) => { across(a, t1, w, h * d, kx); for (let z = 0; z < d; z++) lines(t1.subarray(z * wh, (z + 1) * wh), o.subarray(z * wh, (z + 1) * wh), w, h, kx); if (kz && kz.length > 1) { t1.set(o); lines(t1, o, wh, d, kz); } };
  }

  // ---- widefield stacks: exact blur by Fourier transform, in WebAssembly (native/rl.c)
  let engine = null;
  function wasm() {
    if (engine) return engine; const B = atob(HCI.rlWasm), u = new Uint8Array(B.length); for (let i = 0; i < B.length; i++) u[i] = B.charCodeAt(i);
    try { engine = new WebAssembly.Instance(new WebAssembly.Module(u)).exports; } catch (e) { throw new Error('This browser view does not allow the fast code that widefield deconvolution needs. Use the live site or the workstation version.'); } return engine;
  }
  const pow2 = (n) => 1 << Math.ceil(Math.log2(n));

  /** Widefield stack, in overlapping tiles, two at a time. */
  function wide(img, w, h, d, b, iters, base) {
    const E = wasm(), T = TILE, D = pow2(2 * d - 1), TT = T * T, N = TT * D, M = TT * d, pad = Math.min(56, Math.max(24, Math.ceil((d * b.dz * 0.9) / b.px))), core = T - 2 * pad;
    const heap = (E.__heap_base.value + 15) & ~15, words = 3 * N + 5 * M + 2 * (T + D) + 64, need = heap + 4 * words; if (E.memory.buffer.byteLength < need) E.memory.grow(Math.ceil((need - E.memory.buffer.byteLength) / 65536));
    const F = new Float32Array(E.memory.buffer), U = new Uint32Array(E.memory.buffer); let at = heap / 4; const take = (n) => { const p = at; at += (n + 3) & ~3; return p; };
    const tw = take(T + D), rv = take(T + D), ot = take(N), A = take(N), B = take(N), y1 = take(M), y2 = take(M), x1 = take(M), x2 = take(M), nr = take(M), q4 = (p) => p * 4;
    let o = 0; for (const n of [T, D]) { const L = Math.log2(n); for (let i = 0; i < n / 2; i++) { F[tw + o + i] = Math.cos((2 * Math.PI * i) / n); F[tw + o + n / 2 + i] = -Math.sin((2 * Math.PI * i) / n); } for (let i = 0; i < n; i++) { let v = 0; for (let k = 0; k < L; k++) if (i & (1 << k)) v |= 1 << (L - 1 - k); U[rv + o + i] = v; } o += n; }
    F.fill(0, ot, ot + N); F.fill(0, A, A + N);
    for (let k = 0; k < d; k++) { // each depth offset carries the same light, only more spread out
      const t = b.table[k], pl = new Float32Array(TT); let sum = 0; for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const Y = y < T / 2 ? y : y - T, X = x < T / 2 ? x : x - T; let v = 0; for (const u of [-0.25, 0.25]) for (const q of [-0.25, 0.25]) { const r = (Math.hypot(X + u, Y + q) * b.px) / b.step, i = Math.min(t.length - 2, r | 0); v += t[i] + (t[i + 1] - t[i]) * Math.min(1, r - i); } pl[y * T + x] = v; sum += v; }
      for (let i = 0; i < TT; i++) pl[i] /= sum * (2 * d - 1); F.set(pl, ot + k * TT); if (k) F.set(pl, ot + (D - k) * TT);
    }
    E.fft(q4(ot), q4(A), T, D, 0, q4(tw), q4(rv));
    F.fill(0, A, A + N); F.fill(0, B, B + N); F.fill(1, A, A + M); E.conv(q4(A), q4(B), q4(ot), T, D, q4(tw), q4(rv)); F.copyWithin(nr, A, A + M); // light that leaves the stack above or below
    const out = new Float32Array(img.length), tiles = []; for (let y = 0; y < h; y += core) for (let x = 0; x < w; x += core) tiles.push([x, y]);
    let mean = 0; for (let i = 0; i < img.length; i++) mean += Math.max(0, img[i] - base); const e = (1e-3 * mean) / img.length || 1e-3;
    const put = ([x0, y0], y, x) => { for (let z = 0; z < d; z++) for (let r = 0; r < T; r++) { const Y = (z * h + mirror(y0 - pad + r, h)) * w; for (let c = 0; c < T; c++) { const v = Math.max(0, img[Y + mirror(x0 - pad + c, w)] - base), i = z * TT + r * T + c; F[y + i] = v; F[x + i] = v + e; } } };
    for (let q = 0; q < tiles.length; q += 2) {
      put(tiles[q], y1, x1); if (tiles[q + 1]) put(tiles[q + 1], y2, x2); else { F.fill(0, y2, y2 + M); F.fill(e, x2, x2 + M); }
      E.run(q4(y1), q4(y2), q4(x1), q4(x2), q4(nr), q4(A), q4(B), q4(ot), T, d, D, iters, e, q4(tw), q4(rv));
      [x1, x2].forEach((x, u) => { const t = tiles[q + u]; if (!t) return; for (let z = 0; z < d; z++) for (let y = 0; y < core && t[1] + y < h; y++) for (let i = 0; i < core && t[0] + i < w; i++) out[(z * h + t[1] + y) * w + t[0] + i] = F[x + z * TT + (y + pad) * T + i + pad] + base; });
    }
    return out;
  }

  /** Richardson-Lucy. img: planes one after another. Returns a new array on the same brightness scale, background added back. */
  function restore(img, w, h, d, b, iters, base, level) {
    const n = img.length, y = new Float32Array(n), x = new Float32Array(n), f = new Float32Array(n), g = new Float32Array(n), H = maker(b, w, h, d), eps = 1e-3; let mean = 0;
    for (let i = 0; i < n; i++) { y[i] = Math.max(0, img[i] - base); mean += y[i]; } mean = level || mean / n || 1; const e = eps * mean;
    for (let i = 0; i < n; i++) x[i] = y[i] + e;
    for (let k = 0; k < iters; k++) { H(x, f); for (let i = 0; i < n; i++) f[i] = y[i] / (f[i] + e); H(f, g); for (let i = 0; i < n; i++) x[i] *= g[i]; }
    for (let i = 0; i < n; i++) x[i] += base; return x;
  }

  /** Same result for any size: large confocal stacks go through in overlapping tiles so memory stays small. */
  function run(img, w, h, d, b, iters, base) {
    if (b.table && d > 1) return wide(img, w, h, d, b, iters, base);
    const C = 480, pad = Math.min(48, Math.ceil(8 * b.sx) + 8); if (w * h * d < 6e6 || (w <= C + 2 * pad && h <= C + 2 * pad)) return restore(img, w, h, d, b, iters, base);
    let mean = 0; for (let i = 0; i < img.length; i++) mean += Math.max(0, img[i] - base); mean /= img.length; const out = new Float32Array(img.length);
    for (let y0 = 0; y0 < h; y0 += C) for (let x0 = 0; x0 < w; x0 += C) {
      const l = Math.max(0, x0 - pad), t = Math.max(0, y0 - pad), r = Math.min(w, x0 + C + pad), u = Math.min(h, y0 + C + pad), W = r - l, H = u - t, a = new Float32Array(W * H * d);
      for (let z = 0; z < d; z++) for (let y = 0; y < H; y++) { const p = (z * h + t + y) * w + l; a.set(img.subarray(p, p + W), (z * H + y) * W); }
      const q = restore(a, W, H, d, b, iters, base, mean), x1 = Math.min(w, x0 + C), y1 = Math.min(h, y0 + C);
      for (let z = 0; z < d; z++) for (let y = y0; y < y1; y++) { const p = (z * H + y - t) * W + x0 - l; out.set(q.subarray(p, p + x1 - x0), (z * h + y) * w + x0); }
    }
    return out;
  }
  /** Deconvolve one channel using the settings the agent agreed for this run. */
  function channel(img, w, h, d, c, D) {
    const v = D.waves[c], b = blur({ na: D.na, ni: D.ni, em: v.em / 1000, ex: v.ex / 1000, px: D.px, dz: D.dz, confocal: D.confocal, planes: d }), g = worth(b); return g.across || g.depth ? run(img, w, h, d, b, D.iters, D.base[c] || 0) : null;
  }
  /** Channels whose deconvolved image is measured. Networks gain from it; spots do not in tests, so they need an explicit choice. */
  function uses(R) { if (!R.deconv) return []; const s = new Set(); if (R.organelle) { s.add(R.organelle.channel); if (R.organelle.partner) s.add(R.organelle.partner); } if (R.deconv.spots) { for (const x of R.spots || []) s.add(x.channel); if (R.traffic) { s.add(R.traffic.channel); if (R.traffic.partner) s.add(R.traffic.partner); } } return [...s]; }
  /** Channels to show deconvolved in the viewer: the measured ones, plus the marker of interest. */
  function shows(R) { return R.deconv ? [...new Set([...uses(R), ...(R.spots || []).map((x) => x.channel), R.target].filter(Boolean))] : []; }

  /** Emission and excitation (nm) guessed from a stain or dye name. */
  const DYES = [[/hoechst|dapi|405|bfp/i, 365, 460], [/ultra.?violet/i, 365, 460], [/488|gfp|fitc|cellbrite.?(green|488)|edu|calcein|alexa.?fluor.?488|green/i, 488, 520], [/546|555|561|568|cy3|tritc|rfp|mcherry|tmrm|tmre|mitotracker.?(red|orange)|orange|594|phalloidin/i, 561, 595], [/647|640|cy5|far.?red|deep.?red|draq|sir/i, 640, 670]];
  function dye(name) { for (const [re, ex, em] of DYES) if (re.test(name || '')) return { ex, em }; return null; }

  HCI.deconv = { INDEX, STRENGTH, point, blur, worth, restore, run, channel, uses, shows, dye };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
