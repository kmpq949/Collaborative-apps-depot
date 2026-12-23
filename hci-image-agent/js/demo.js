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

  /** Spheroid stack: packed nuclei, a drug that fades with depth, and light lost on the way through. */
  function spheroidStack(o, seed) {
    const R = rng(seed), w = o.w || 150, px = o.px || 1.6, dz = o.dz || 6, rad = o.rad * (1 + 0.05 * R.n()), d = o.planes || Math.ceil((2 * rad + 30) / dz), wh = w * w, dna = new Float32Array(wh * d), drug = new Float32Array(wh * d), cx = (w * px) / 2 + 6 * R.n(), cy = (w * px) / 2 + 6 * R.n(), cz = rad + 14, nuc = [];
    if (!NOISE) { const g = rng(99); NOISE = Float32Array.from({ length: 1 << 17 }, () => g.n()); }
    const S = 11.5; for (let k = 0; k * S * 0.82 < 2 * rad; k++) for (let j = 0; j * S * 0.87 < 2 * rad; j++) for (let i = 0; i * S < 2 * rad; i++) { const x = -rad + (i + (j % 2) / 2 + (k % 2) / 3) * S + 1.1 * R.n(), y = -rad + j * S * 0.87 + 1.1 * R.n(), z = -rad + k * S * 0.82 + 1.1 * R.n(); if (Math.hypot(x, y, z) < rad - 5) nuc.push([cx + x, cy + y, cz + z]); }
    for (const [x, y, z] of nuc) { const r = 4.6, m = 2200 * (1 + 0.1 * R.n()); for (let k = Math.max(0, Math.floor((z - 9) / dz)); k <= Math.min(d - 1, (z + 9) / dz); k++) for (let j = Math.max(0, Math.floor((y - 8) / px)); j <= Math.min(w - 1, (y + 8) / px); j++) for (let i = Math.max(0, Math.floor((x - 8) / px)); i <= Math.min(w - 1, (x + 8) / px); i++) { const q = Math.hypot(i * px - x, j * px - y, (k * dz - z) * 0.8) / r; const v = m / (1 + Math.exp((q - 1) * 7)), p = k * wh + j * w + i; if (v > dna[p]) dna[p] = v; } }
    let q = (R() * 1e6) | 0;
    for (let k = 0; k < d; k++) for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
      const p = k * wh + j * w + i, x = i * px - cx, y = j * px - cy, z = k * dz - cz, r = Math.hypot(x, y, z), lat = Math.hypot(x, y), path = lat < rad ? Math.max(0, Math.min(z + Math.sqrt(rad * rad - lat * lat), 2 * Math.sqrt(rad * rad - lat * lat))) : 0, loss = Math.exp(-path / o.lambda), dep = rad - r;
      const v = 120 * (r < rad ? 1 : 0) + dna[p], u = dep > 0 ? 1500 * Math.exp(-dep / o.L) : 0; dna[p] = Math.round(100 + v * loss + 12 * NOISE[(q++ + j * 7919) & 131071]); drug[p] = Math.round(100 + u * loss + 12 * NOISE[(q++ + j * 7919) & 131071]);
    }
    return { images: [dna, drug], w, d, px, dz, truth: { nuclei: nuc.length, volume: (4 / 3) * Math.PI * rad ** 3, rad, L: o.L, lambda: o.lambda } };
  }
  async function spheroidDataset(onProgress) {
    const entries = [], plateMap = {}, truth = {}, G = [['neg', 'ADC alone', 18, 2], ['sample', 'ADC + enhancer', 36, 3], ['sample', 'ADC + inactive', 18, 4], ['pos', 'Small molecule', 90, 5]], D = []; let zx = '';
    for (const [role, compound, L, c] of G) for (let r = 2; r <= 6; r++) D.push({ role, compound, L, r, c });
    for (let i = 0; i < D.length; i++) {
      const o = D[i], s = spheroidStack({ rad: 78, L: o.L, lambda: 130, planes: 31 }, 900 + i * 7), w = HCI.layout.well(o.r, o.c), wh = s.w * s.w; truth[w] = s.truth; plateMap[w] = { role: o.role, compound: o.compound, conc: null };
      for (let k = 0; k < s.d; k++) s.images.forEach((im, c) => entries.push({ path: `Synthetic spheroid plate/Images/r${String(o.r).padStart(2, '0')}c${String(o.c).padStart(2, '0')}f01p${String(k + 1).padStart(2, '0')}-ch${c + 1}sk1fk1fl1.tiff`, data: encode(im.subarray(k * wh, (k + 1) * wh), s.w, s.w) }));
      if (onProgress) onProgress((i + 1) / D.length); await new Promise((r) => setTimeout(r));
    }
    for (let k = 0; k < 31; k++) zx += `<Image><PlaneID>${k + 1}</PlaneID><ImageResolutionX Unit="m">1.6E-06</ImageResolutionX><PositionZ Unit="m">${(k * 6e-6).toExponential()}</PositionZ></Image>`;
    return { entries, truth, plateMap, xml: zx, concUnit: '', channelNames: { ch1: 'Hoechst', ch2: 'ADC' }, goal: 'How deep does the ADC penetrate the spheroids?', note: 'Planted truth: the signal falls to 37% every 18 µm for ADC alone and ADC + inactive, 36 µm with enhancer, 90 µm for the small molecule. Light loss with depth is also planted, to show that it is corrected.' };
  }

  /** Cystic organoids growing in gel, seen in brightfield over four days: dark rims, overlaps, blurred ones, uneven light, debris. */
  function organoidSeries(o, seed) {
    const R = rng(seed), w = 640, n = w * w, T = o.times, list = [], out = [];
    if (!NOISE) { const g = rng(99); NOISE = Float32Array.from({ length: 1 << 17 }, () => g.n()); }
    for (let k = 0; k < 4000 && list.length < 26; k++) { const x = 45 + R() * (w - 90), y = 45 + R() * (w - 90), r = 11 + 7 * R(); if (list.every((c) => Math.hypot(c.x - x, c.y - y) > 1.5 * (c.r + r) + 14)) list.push({ x, y, r, e: 0.92 + 0.16 * R(), g: o.growth * (1 + 0.12 * R.n()), blur: false }); }
    const ghosts = Array.from({ length: 8 }, () => ({ x: R() * w, y: R() * w, r: 14 + 14 * R(), blur: true })), bits = Array.from({ length: 60 }, () => [R() * w, R() * w, 1 + 1.6 * R()]);
    for (let t = 0; t < T; t++) {
      const im = new Float32Array(n).fill(1), hazy = new Float32Array(n), sx = 3 * R.n(), sy = 3 * R.n();
      const ring = (a, c, r, thick, dark, fill) => { for (let y = Math.max(0, Math.floor(c.y + sy - r - 8)); y <= Math.min(w - 1, c.y + sy + r + 8); y++) for (let x = Math.max(0, Math.floor(c.x + sx - r - 8)); x <= Math.min(w - 1, c.x + sx + r + 8); x++) { const q = Math.hypot((x - c.x - sx) * (c.e || 1), (y - c.y - sy) / (c.e || 1)) - r; a[y * w + x] += -dark * Math.exp(-(q * q) / (2 * thick * thick)) - (q < 0 ? fill : 0); } };
      for (const c of list) { c.x += 0.8 * R.n(); c.y += 0.8 * R.n(); ring(im, c, c.r * Math.sqrt(1 + (c.g - 1) * (T > 1 ? t / (T - 1) : 0)), 1.7, 0.38, 0.05); }
      for (const c of ghosts) ring(hazy, c, c.r, 5, 0.16, 0.04);
      for (const [x, y, r] of bits) ring(im, { x, y }, 0, r, 0.4, 0);
      const hz = HCI.vision.gauss(hazy, w, w, 5), s = HCI.vision.gauss(im, w, w, 0.7); let q = (R() * 1e6) | 0;
      out.push(Float32Array.from(s, (v, i) => { const x = i % w, y = (i / w) | 0, lamp = 1 - 0.25 * (((x - w * 0.45) ** 2 + (y - w * 0.55) ** 2) / (w * w * 0.5)); return Math.round(100 + 9000 * lamp * Math.max(0.05, v + hz[i]) + 70 * NOISE[(q++ + y * 7919) & 131071]); }));
    }
    const lastR = list.map((c) => c.r * Math.sqrt(c.g)); return { images: out, w, truth: { count: list.length, growth: list.map((c) => c.g).sort((a, b) => a - b)[list.length >> 1], area: list.map((c, i) => Math.PI * lastR[i] ** 2).sort((a, b) => a - b)[list.length >> 1] } };
  }
  async function organoidDataset(onProgress) {
    const entries = [], plateMap = {}, truth = {}, ic50 = 0.1, D = [];
    for (let r = 2; r <= 3; r++) for (let c = 2; c <= 10; c++) { const x = DOSES[c - 3]; D.push({ r, c, role: c === 2 ? 'neg' : 'sample', compound: c === 2 ? 'DMSO' : 'Compound C', conc: c > 2 ? x : null, growth: 1 + 2.4 * (c === 2 ? 1 : ic50 / (x + ic50)) }); }
    D.push({ r: 4, c: 2, role: 'neg', compound: 'DMSO', conc: null, growth: 3.4 });
    for (let i = 0; i < D.length; i++) {
      const o = D[i], s = organoidSeries({ growth: o.growth, times: 4 }, 300 + i * 11), w = HCI.layout.well(o.r, o.c); truth[w] = s.truth; plateMap[w] = { role: o.role, compound: o.compound, conc: o.conc };
      s.images.forEach((im, t) => entries.push({ path: `Synthetic organoid plate/Organoids_${String.fromCharCode(64 + o.r)}${o.c}_1_2026y12m${String(1 + t).padStart(2, '0')}d_10h00m.tif`, data: encode(im, s.w, s.w) }));
      if (onProgress) onProgress((i + 1) / D.length); await new Promise((r) => setTimeout(r));
    }
    return { entries, truth, plateMap, concUnit: 'µM', channelNames: {}, goal: 'Do the organoids grow more slowly with treatment, and at what dose?', ec50: ic50, note: `Planted truth: DMSO organoids grow 3.4-fold in area over 72 h; Compound C halves that growth at ${ic50} µM.` };
  }

  HCI.demo = { organoidSeries, organoidDataset, spheroidStack, spheroidDataset, dataset, membraneDataset, membraneField, field, design, encode, rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
