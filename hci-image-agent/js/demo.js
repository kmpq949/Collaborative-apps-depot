/* Synthetic plate with known ground truth, written as real 16-bit TIFFs with Harmony file names,
   so the demo exercises exactly the same code path as a real dataset. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  function rng(seed) { let s = seed >>> 0; const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; u.n = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()); return u; }
  function encode(img, w, h) {
    const buf = new ArrayBuffer(8 + w * h * 2 + 2 + 10 * 12 + 4), d = new DataView(buf), px = new Uint16Array(buf, 8, w * h), at = 8 + w * h * 2;
    d.setUint16(0, 0x4949); d.setUint16(2, 42, true); d.setUint32(4, at, true);
    for (let i = 0; i < px.length; i++) px[i] = Math.max(0, Math.min(65535, img[i]));
    const T = [[256, 4, w], [257, 4, h], [258, 3, 16], [259, 3, 1], [262, 3, 1], [273, 4, 8], [277, 3, 1], [278, 4, h], [279, 4, w * h * 2], [339, 3, 1]];
    d.setUint16(at, T.length, true);
    T.forEach(([t, ty, v], i) => { const p = at + 2 + i * 12; d.setUint16(p, t, true); d.setUint16(p + 2, ty, true); d.setUint32(p + 4, 1, true); if (ty === 3) d.setUint16(p + 8, v, true); else d.setUint32(p + 8, v, true); });
    return buf;
  }
  const DOSES = [0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10], EC50 = 0.25, W = 480;

  function design() {
    const out = [];
    for (let r = 2; r <= 7; r++) for (let c = 2; c <= 11; c++) {
      const w = HCI.layout.well(r, c);
      if (c === 2) out.push({ well: w, r, c, role: 'neg', compound: 'DMSO', conc: null, foci: 1.2, n: 1 });
      else if (c === 11) out.push({ well: w, r, c, role: 'pos', compound: 'Etoposide', conc: null, foci: 9, n: 0.75 });
      else { const x = DOSES[c - 3], A = r <= 4, e = x / (x + EC50); out.push({ well: w, r, c, role: 'sample', compound: A ? 'Compound A' : 'Compound B', conc: x, foci: A ? 1.2 + 8 * e : 1.2, n: A ? 1 - 0.62 * (x / (x + 4)) : 1 }); }
    }
    return out;
  }

  let NOISE = null; // table of Gaussian deviates: drawing 40 million of them one by one is slow
  function field(o, seed) {
    if (!NOISE) { const g = rng(99); NOISE = Float32Array.from({ length: 1 << 17 }, () => g.n()); }
    const R = rng(seed), n = W * W, dna = new Float32Array(n), mark = new Float32Array(n), body = new Float32Array(n), want = Math.round((52 + 6 * R.n()) * o.n), cells = [];
    for (let k = 0; k < 6000 && cells.length < want; k++) {
      const x = 12 + R() * (W - 24), y = 12 + R() * (W - 24), a = 11.5 * (1 + 0.1 * R.n()), b = a * (0.78 + 0.18 * R());
      if (cells.every((c) => (c.x - x) ** 2 + (c.y - y) ** 2 > (0.88 * (c.a + a)) ** 2)) cells.push({ x, y, a, b, t: R() * Math.PI, dna: R() < 0.62 ? 1 : R() < 0.5 ? 1.1 + 0.8 * R() : 2 });
    }
    let foci = 0;
    for (const c of cells) {
      const ca = Math.cos(c.t), sa = Math.sin(c.t), amp = 2600 * Math.sqrt(c.dna) * (1 + 0.08 * R.n()), ph = R() * 6;
      const grow = Math.pow(c.dna, 0.25); c.a *= grow; c.b *= grow;
      for (let y = Math.max(0, (c.y - 46) | 0); y < Math.min(W, c.y + 46); y++) for (let x = Math.max(0, (c.x - 46) | 0); x < Math.min(W, c.x + 46); x++) {
        const dx = x - c.x, dy = y - c.y, u = (dx * ca + dy * sa) / c.a, v = (-dx * sa + dy * ca) / c.b, r = Math.hypot(u, v), p = y * W + x;
        if (r > 3.6) continue;
        const e = 1 / (1 + Math.exp((r - 1) * 11));
        dna[p] = Math.max(dna[p], amp * e * (1 + 0.1 * Math.sin(dx * 0.7 + ph) * Math.cos(dy * 0.6)));
        mark[p] = Math.max(mark[p], 160 * e);
        body[p] = Math.max(body[p], (1100 / (1 + Math.exp((r - 2.1) * 4))) * (1 - 0.55 * e) * (1 + 0.22 * Math.sin(3 * Math.atan2(dy, dx) + r * 3 + ph)));
      }
      let k = 0; const L = Math.exp(-o.foci); let q = R(); while (q > L && k < 60) { k++; q *= R(); }
      c.foci = 0;
      const put = [];
      for (let i = 0; i < k * 12 && put.length < k; i++) {
        const r = 0.78 * Math.sqrt(R()), th = R() * 2 * Math.PI, fx = c.x + r * c.a * Math.cos(th) * ca - r * c.b * Math.sin(th) * sa, fy = c.y + r * c.a * Math.cos(th) * sa + r * c.b * Math.sin(th) * ca;
        if (put.some((p) => (p[0] - fx) ** 2 + (p[1] - fy) ** 2 < 16)) continue; // resolvable foci only
        put.push([fx, fy]); const A = 900 * (0.75 + 0.5 * R());
        for (let y = Math.max(0, (fy - 4) | 0); y <= Math.min(W - 1, fy + 4); y++) for (let x = Math.max(0, (fx - 4) | 0); x <= Math.min(W - 1, fx + 4); x++) mark[y * W + x] += A * Math.exp(-((x - fx) ** 2 + (y - fy) ** 2) / 2);
      }
      c.foci = put.length; foci += put.length;
    }
    const finish = (im, gain, blur) => { const s = HCI.vision.gauss(im, W, W, blur), out = new Float32Array(n); let q = (R() * 1e6) | 0; for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { const p = y * W + x, sh = 1 - 0.14 * (((x - W / 2) ** 2 + (y - W / 2) ** 2) / (W * W / 2)), v = (s[p] + 45) * sh; out[p] = Math.round(110 + v + NOISE[(q++ + y * 7919) & 131071] * Math.sqrt(v * gain + 30)); } return out; };
    const b = o.blur || 0.8;
    return { images: [finish(dna, 1.4, b), finish(mark, 1.1, b), finish(body, 1.2, b)], truth: { cells: cells.length, foci: foci / (cells.length || 1) } };
  }

  /** Lazily rendered dataset: images are generated only when the agent asks for them. */
  async function dataset(onProgress) {
    const D = design(), entries = [], truth = {}, plateMap = {};
    for (let i = 0; i < D.length; i++) {
      const o = D[i]; if (o.well === 'F06') o.blur = 5;
      const f = field(o, 1000 + i * 17); truth[o.well] = f.truth;
      f.images.forEach((im, k) => entries.push({ path: `Synthetic demo plate/Images/r${String(o.r).padStart(2, '0')}c${String(o.c).padStart(2, '0')}f01p01-ch${k + 1}sk1fk1fl1.tiff`, data: encode(im, W, W) }));
      plateMap[o.well] = { role: o.role, compound: o.compound, conc: o.conc };
      if (i % 4 === 3) { if (onProgress) onProgress((i + 1) / D.length); await new Promise((r) => setTimeout(r)); }
    }
    return { entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst', ch2: 'γH2AX', ch3: 'Tubulin' }, goal: 'Which wells show DNA damage (γH2AX foci), and at what dose?', ec50: EC50, note: `Planted truth: Compound A EC50 ${EC50} µM, Compound B inactive, well F06 blurred on purpose.` };
  }
  /** Dim, broken membrane stain (signal about twice the noise) plus a receptor that leaves the membrane with dose. */
  function membraneField(o, seed) {
    const R = rng(seed), n = W * W, cells = [], lab = new Int32Array(n), dna = new Float32Array(n), line = new Float32Array(n), rec = new Float32Array(n), full = new Float32Array(n);
    if (!NOISE) { const g = rng(99); NOISE = Float32Array.from({ length: 1 << 17 }, () => g.n()); }
    for (let k = 0; k < 9000 && cells.length < 44; k++) { const x = 30 + R() * (W - 60), y = 30 + R() * (W - 60); if (cells.every((c) => Math.hypot(c.x - x, c.y - y) > 46)) cells.push({ x, y, R: 25 * (1 + 0.1 * R.n()), h: [2, 3, 4].map((m) => [(0.24 / m) * R.n(), R() * 6.28, m]), nx: 3 * R.n(), ny: 3 * R.n(), gap: R() * 6.28 }); }
    const best = new Float32Array(n).fill(1);
    cells.forEach((c, i) => { for (let y = Math.max(0, (c.y - 60) | 0); y < Math.min(W, c.y + 60); y++) for (let x = Math.max(0, (c.x - 60) | 0); x < Math.min(W, c.x + 60); x++) { const dx = x - c.x, dy = y - c.y, t = Math.atan2(dy, dx), q = Math.hypot(dx, dy) / (c.R * (1 + c.h.reduce((s, [a, p, m]) => s + a * Math.cos(m * t + p), 0))), p = y * W + x; if (q < best[p]) { best[p] = q; lab[p] = i + 1; } const r = Math.hypot(dx - c.nx, (dy - c.ny) * 1.15); if (r < 20) dna[p] = Math.max(dna[p], 2000 / (1 + Math.exp((r - 11) * 1.6))); } });
    for (let y = 1; y < W - 1; y++) for (let x = 1; x < W - 1; x++) { const p = y * W + x, l = lab[p]; if (l && (lab[p - 1] !== l || lab[p + 1] !== l || lab[p - W] !== l || lab[p + W] !== l)) { full[p] = 1; const c = cells[l - 1]; if ((Math.atan2(y - c.y, x - c.x) - c.gap + 12.57) % 6.283 > 0.9) line[p] = 1; } }
    const g = (a, s) => HCI.vision.gauss(a, W, W, s), m = g(line, 1.1), f = g(full, 1.1), hz = g(Float32Array.from(lab, (v) => (v ? 1 : 0)), 4), top = HCI.vision.percentiles(f, [99.5])[0] || 1;
    let q = (R() * 1e6) | 0; const out = [dna, line, rec];
    for (let i = 0; i < n; i++) { const e = () => NOISE[(q++ + ((i / W) | 0) * 7919) & 131071]; dna[i] = Math.round(100 + dna[i] + 25 * e()); line[i] = Math.round(120 + (o.stain === false ? 0 : 50 * Math.min(1.2, m[i] / top)) + 14 * hz[i] + 25 * e()); rec[i] = Math.round(120 + 600 * (1 - 0.8 * o.inside) * Math.min(1.2, f[i] / top) + (60 + 260 * o.inside) * hz[i] + 25 * e()); }
    return { images: out, lab, truth: { cells: cells.length } };
  }
  async function membraneDataset(onProgress) {
    const entries = [], plateMap = {}, truth = {}, ec50 = 0.2, D = [];
    for (let r = 2; r <= 4; r++) for (let c = 2; c <= 11; c++) { const x = DOSES[c - 3]; D.push({ r, c, role: c === 2 ? 'neg' : c === 11 ? 'pos' : 'sample', compound: c === 2 ? 'DMSO' : c === 11 ? 'Reference antibody' : 'Antibody X', conc: c > 2 && c < 11 ? x : null, inside: c === 2 ? 0 : c === 11 ? 1 : x / (x + ec50) }); }
    for (const c of [2, 3]) D.push({ r: 6, c, role: 'sample', compound: 'No membrane stain', conc: null, inside: 0, stain: false });
    for (let i = 0; i < D.length; i++) {
      const o = D[i], w = HCI.layout.well(o.r, o.c), f = membraneField(o, 5000 + i * 13); truth[w] = f.truth; plateMap[w] = { role: o.role, compound: o.compound, conc: o.conc };
      f.images.forEach((im, k) => entries.push({ path: `Synthetic membrane plate/Images/r${String(o.r).padStart(2, '0')}c${String(o.c).padStart(2, '0')}f01p01-ch${k + 1}sk1fk1fl1.tiff`, data: encode(im, W, W) }));
      if (i % 3 === 2) { if (onProgress) onProgress((i + 1) / D.length); await new Promise((r) => setTimeout(r)); }
    }
    return { entries, truth, plateMap, concUnit: 'nM', channelNames: { ch1: 'Hoechst', ch2: 'CellBrite', ch3: 'HER2' }, goal: 'Does the antibody move HER2 off the membrane, and at what dose?', ec50, note: `Planted truth: EC50 ${ec50} nM; wells F02 and F03 have no membrane stain, to show that the tool refuses to trust them.` };
  }

  HCI.demo = { dataset, membraneDataset, membraneField, field, design, encode, rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
