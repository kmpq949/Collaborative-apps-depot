/* Image processing primitives and self-scoring segmentation. Pure functions on Float32Array. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});

  function bin(img, w, h, b) {
    if (b <= 1) return { img, w, h };
    const W = Math.floor(w / b), H = Math.floor(h / b), out = new Float32Array(W * H), k = 1 / (b * b);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < b; j++) { let p = (y * b + j) * w + x * b; for (let i = 0; i < b; i++) s += img[p++]; }
      out[y * W + x] = s * k;
    }
    return { img: out, w: W, h: H };
  }

  function transpose(src, dst, w, h) {
    for (let y0 = 0; y0 < h; y0 += 32) for (let x0 = 0; x0 < w; x0 += 32) {
      const y1 = Math.min(h, y0 + 32), x1 = Math.min(w, x0 + 32);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) dst[x * h + y] = src[y * w + x];
    }
  }
  function boxPass(src, dst, w, h, r) { // horizontal running mean, output transposed
    const n = 1 / (2 * r + 1), row = new Float32Array(w), tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const o = y * w, a = src[o], z = src[o + w - 1];
      let s = a * (r + 1);
      for (let i = 0; i < r; i++) s += src[o + Math.min(i, w - 1)];
      for (let x = 0; x < w; x++) {
        s += (x + r < w ? src[o + x + r] : z) - (x - r - 1 >= 0 ? src[o + x - r - 1] : a);
        row[x] = s * n;
      }
      tmp.set(row, y * w);
    }
    transpose(tmp, dst, w, h);
  }
  function gauss(img, w, h, sigma) {
    if (sigma < 0.3) return Float32Array.from(img);
    let a = img, b = new Float32Array(w * h);
    if (sigma > 3) { // three box passes approximate a wide Gaussian in linear time
      const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
      let t = new Float32Array(w * h), u = new Float32Array(w * h);
      t.set(img);
      for (let i = 0; i < 3; i++) { boxPass(t, u, w, h, r); boxPass(u, t, h, w, r); }
      return t;
    }
    const r = Math.ceil(3 * sigma), k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
    for (let i = 0; i < k.length; i++) k[i] /= s;
    const tmp = new Float32Array(w * h), line = new Float32Array(Math.max(w, h) + 2 * r), kc = k[r];
    const pass = (src, dst, W, H) => {
      for (let y = 0; y < H; y++) {
        const o = y * W;
        for (let i = 0; i < r; i++) { line[i] = src[o]; line[W + r + i] = src[o + W - 1]; }
        for (let x = 0; x < W; x++) line[x + r] = src[o + x];
        for (let x = 0; x < W; x++) { const q = x + r; let v = line[q] * kc; for (let i = 1; i <= r; i++) v += (line[q - i] + line[q + i]) * k[r + i]; tmp[o + x] = v; }
      }
      transpose(tmp, dst, W, H);
    };
    const c = new Float32Array(w * h);
    pass(a, b, w, h); pass(b, c, h, w);
    return c;
  }

  function percentiles(img, ps, cap) {
    const step = Math.max(1, Math.floor(img.length / (cap || 25000)));
    const s = new Float32Array(Math.ceil(img.length / step));
    for (let i = 0, j = 0; i < img.length; i += step) s[j++] = img[i];
    s.sort();
    return ps.map((p) => s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))]);
  }

  /** Smooth background surface from low percentiles of coarse tiles. */
  function background(img, w, h, tile) {
    const nx = Math.max(1, Math.round(w / tile)), ny = Math.max(1, Math.round(h / tile));
    const g = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x0 = Math.floor((i * w) / nx), x1 = Math.floor(((i + 1) * w) / nx), y0 = Math.floor((j * h) / ny), y1 = Math.floor(((j + 1) * h) / ny);
      const st = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 1500))), v = [];
      for (let y = y0; y < y1; y += st) for (let x = x0; x < x1; x += st) v.push(img[y * w + x]);
      v.sort((a, b) => a - b);
      g[j * nx + i] = v[Math.floor(v.length * 0.1)] || 0;
    }
    const med = new Float32Array(g.length);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = [];
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = i + a, y = j + b; if (x >= 0 && y >= 0 && x < nx && y < ny) v.push(g[y * nx + x]); }
      v.sort((a, b) => a - b); // lower-middle: a tile filled with cells must not become background
      med[j * nx + i] = v[Math.floor((v.length - 1) * 0.35)];
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(ny - 1, Math.max(0, ((y + 0.5) * ny) / h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(ny - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(nx - 1, Math.max(0, ((x + 0.5) * nx) / w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(nx - 1, x0 + 1), tx = fx - x0;
        out[y * w + x] = (med[y0 * nx + x0] * (1 - tx) + med[y0 * nx + x1] * tx) * (1 - ty) + (med[y1 * nx + x0] * (1 - tx) + med[y1 * nx + x1] * tx) * ty;
      }
    }
    return out;
  }

  /** Immerkaer noise estimate: robust to image structure. */
  function noise(img, w, h) {
    const v = [], st = Math.max(1, Math.floor(Math.sqrt((w * h) / 16000)));
    for (let y = 1; y < h - 1; y += st) for (let x = 1; x < w - 1; x += st) {
      const p = y * w + x;
      v.push(Math.abs(img[p - w - 1] + img[p - w + 1] + img[p + w - 1] + img[p + w + 1] - 2 * (img[p - 1] + img[p + 1] + img[p - w] + img[p + w]) + 4 * img[p]));
    }
    v.sort((a, b) => a - b);
    return v.length ? v[v.length >> 1] / 0.6745 / 6 : 0;
  }

  function histogram(img, n) {
    const [lo, hi] = percentiles(img, [0, 99.8]);
    const c = new Float64Array(n), k = (n - 1) / (hi - lo || 1);
    for (let i = 0; i < img.length; i++) { const b = ((img[i] - lo) * k) | 0; c[b < 0 ? 0 : b >= n ? n - 1 : b]++; }
    return { c, lo, hi, val: (i) => lo + (i + 0.5) / k };
  }
  const THRESH = {
    otsu(H) {
      let sum = 0, tot = 0, wb = 0, sb = 0, best = -1, at = 0;
      H.c.forEach((n, i) => { sum += i * n; tot += n; });
      for (let i = 0; i < H.c.length; i++) {
        wb += H.c[i]; if (!wb) continue;
        const wf = tot - wb; if (!wf) break;
        sb += i * H.c[i];
        const d = sb / wb - (sum - sb) / wf, v = wb * wf * d * d;
        if (v > best) { best = v; at = i; }
      }
      return H.val(at);
    },
    li(H) {
      const n = H.c.length;
      let t = 0, tot = 0;
      for (let i = 0; i < n; i++) { t += (i + 1) * H.c[i]; tot += H.c[i]; }
      t /= tot || 1;
      for (let k = 0; k < 60; k++) {
        let a = 0, an = 0, b = 0, bn = 0;
        for (let i = 0; i < n; i++) if (i + 1 > t) { b += (i + 1) * H.c[i]; bn += H.c[i]; } else { a += (i + 1) * H.c[i]; an += H.c[i]; }
        const ma = a / (an || 1), mb = b / (bn || 1), nt = (mb - ma) / (Math.log(mb) - Math.log(ma || 1e-6)) || t;
        if (Math.abs(nt - t) < 0.3) { t = nt; break; }
        t = nt;
      }
      return H.val(Math.max(0, Math.min(n - 1, Math.round(t - 1))));
    },
    triangle(H) {
      const c = H.c;
      let pk = 0, end = c.length - 1;
      for (let i = 0; i < c.length; i++) if (c[i] > c[pk]) pk = i;
      while (end > pk && !c[end]) end--;
      const dx = end - pk, dy = -c[pk];
      let best = -1, at = pk;
      for (let i = pk; i <= end; i++) { const d = Math.abs(dy * (i - pk) - dx * (c[i] - c[pk])); if (d > best) { best = d; at = i; } }
      return H.val(at);
    }
  };

  function label(mask, w, h) {
    const lab = new Int32Array(w * h), st = new Int32Array(w * h);
    let n = 0;
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || lab[i]) continue;
      let sp = 0; st[sp++] = i; lab[i] = ++n;
      while (sp) {
        const p = st[--sp], x = p % w;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = n; st[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = n; st[sp++] = p + 1; }
        if (p >= w && mask[p - w] && !lab[p - w]) { lab[p - w] = n; st[sp++] = p - w; }
        if (p < w * (h - 1) && mask[p + w] && !lab[p + w]) { lab[p + w] = n; st[sp++] = p + w; }
      }
    }
    return { lab, n };
  }

  function fillHoles(mask, w, h, maxArea) {
    const inv = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
    const { lab, n } = label(inv, w, h), area = new Int32Array(n + 1), edge = new Uint8Array(n + 1);
    for (let i = 0; i < lab.length; i++) if (lab[i]) { area[lab[i]]++; const x = i % w; if (!x || x === w - 1 || i < w || i >= w * (h - 1)) edge[lab[i]] = 1; }
    for (let i = 0; i < lab.length; i++) if (lab[i] && !edge[lab[i]] && area[lab[i]] <= maxArea) mask[i] = 1;
    return mask;
  }

  /** Exact Euclidean distance to background (Felzenszwalb & Huttenlocher). The image border is not background. */
  function edt(mask, w, h) {
    const INF = 1e12, f = new Float64Array(w * h), n = Math.max(w, h), v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(n), d = new Float64Array(n);
    for (let i = 0; i < mask.length; i++) f[i] = mask[i] ? INF : 0;
    const run = (len) => {
      let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
      for (let q = 1; q < len; q++) {
        let s;
        do { const p = v[k]; s = (g[q] + q * q - (g[p] + p * p)) / (2 * q - 2 * p); } while (s <= z[k] && --k > -1);
        k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
      }
      k = 0;
      for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + g[v[k]]; }
    };
    for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) g[y] = f[y * w + x]; run(h); for (let y = 0; y < h; y++) f[y * w + x] = d[y]; }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) g[x] = f[y * w + x]; run(w); for (let x = 0; x < w; x++) out[y * w + x] = Math.min(1e4, Math.sqrt(d[x])); }
    return out;
  }

  /** Local maxima with greedy suppression inside radius r. */
  function peaks(m, mask, w, h, r, min) {
    const c = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x, v = m[p];
      if (!mask[p] || v < min) continue;
      let ok = true;
      for (let j = -1; j <= 1 && ok; j++) for (let i = -1; i <= 1; i++) {
        const X = x + i, Y = y + j;
        if ((i || j) && X >= 0 && Y >= 0 && X < w && Y < h) { const q = Y * w + X; if (m[q] > v || (m[q] === v && q < p)) { ok = false; break; } }
      }
      if (ok) c.push(p);
    }
    c.sort((a, b) => m[b] - m[a]);
    const cell = Math.max(1, r), gw = Math.ceil(w / cell), grid = new Map(), keep = [];
    for (const p of c) {
      const x = p % w, y = (p / w) | 0, gx = Math.floor(x / cell), gy = Math.floor(y / cell);
      let ok = true;
      for (let j = -1; j <= 1 && ok; j++) for (let i = -1; i <= 1 && ok; i++)
        for (const q of grid.get((gy + j) * (gw + 2) + gx + i) || []) { const a = (q % w) - x, b = ((q / w) | 0) - y; if (a * a + b * b < r * r) { ok = false; break; } }
      if (!ok) continue;
      keep.push(p);
      const k = gy * (gw + 2) + gx;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(p);
    }
    return keep;
  }

  /** Priority flood from markers through `mask`, visiting high `m` first. */
  function watershed(m, mask, w, h, lab) {
    const L = 1024;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < m.length; i++) if (mask[i]) { if (m[i] < lo) lo = m[i]; if (m[i] > hi) hi = m[i]; }
    const k = (L - 1) / (hi - lo || 1), head = new Int32Array(L).fill(-1), tail = new Int32Array(L).fill(-1), next = new Int32Array(m.length).fill(-1);
    const queued = new Uint8Array(m.length);
    let cur = 0;
    const push = (p, cap) => {
      let b = Math.min(((m[p] - lo) * k) | 0, cap); if (b < 0) b = 0;
      queued[p] = 1; next[p] = -1;
      if (tail[b] < 0) head[b] = p; else next[tail[b]] = p;
      tail[b] = p; if (b > cur) cur = b;
    };
    for (let i = 0; i < lab.length; i++) if (lab[i] && mask[i]) push(i, L - 1);
    while (cur >= 0) {
      const p = head[cur];
      if (p < 0) { cur--; continue; }
      head[cur] = next[p]; if (head[cur] < 0) tail[cur] = -1;
      const x = p % w, l = lab[p], lev = cur;
      const go = (q) => { if (mask[q] && !lab[q] && !queued[q]) { lab[q] = l; push(q, lev); } };
      if (x > 0) go(p - 1);
      if (x < w - 1) go(p + 1);
      if (p >= w) go(p - w);
      if (p < w * (h - 1)) go(p + w);
    }
    return lab;
  }

  /** Object diameter hypotheses in pixels: linear and log intensity, each refined by a trial segmentation. */
  function diameterHypotheses(img, w, h) {
    const b = Math.max(1, Math.round(Math.max(w, h) / 700)), B = bin(img, w, h, b), out = [];
    const s = gauss(B.img, B.w, B.h, 1.2), bg = background(s, B.w, B.h, Math.max(B.w, B.h) / 4), nz = Math.max(noise(B.img, B.w, B.h), 1e-6);
    for (let i = 0; i < s.length; i++) s[i] -= bg[i];
    for (const log of [false, true]) {
      const v = log ? s.map((x) => Math.log(1 + Math.max(0, x) / (4 * nz))) : s;
      const t = THRESH.otsu(histogram(v, 256)), mask = new Uint8Array(v.length);
      for (let i = 0; i < v.length; i++) mask[i] = v[i] > t ? 1 : 0;
      fillHoles(mask, B.w, B.h, v.length / 200);
      const d = gauss(edt(mask, B.w, B.h), B.w, B.h, 1), r = [];
      for (const p of peaks(d, mask, B.w, B.h, 4, 1.8)) r.push(d[p]);
      if (!r.length) continue;
      r.sort((x, y) => x - y);
      // Weight by area so that debris does not drag the estimate down
      let tot = 0, acc = 0, d0 = 0;
      for (const x of r) tot += x * x;
      for (const x of r) { acc += x * x; if (acc >= tot / 2) { d0 = Math.max(5, 2 * (x + 0.6) * b); break; } }
      const P = prepare(img, w, h, d0), S = segmentPrepared(P, { method: 'local', smooth: 1.2, split: 0.85, sens: 1.4 });
      if (S.n >= 3) {
        const area = new Float64Array(S.n + 1);
        for (let i = 0; i < S.lab.length; i++) area[S.lab[i]]++;
        const eq = Array.from(area.subarray(1)).sort((x, y) => x - y), sum = eq.reduce((x, y) => x + y, 0);
        let c = 0, big = eq[eq.length - 1];
        for (const x of eq) { c += x; if (c >= sum / 2) { big = x; break; } }
        const typical = median(eq.filter((x) => x > 0.3 * big)); // ignore debris, then take the median object
        d0 = Math.min(1.7 * d0, Math.max(0.6 * d0, 0.95 * 2 * Math.sqrt(typical / Math.PI) * P.b));
      }
      if (!out.some((x) => Math.abs(Math.log(x / d0)) < 0.12)) out.push(d0);
    }
    const sane = out.filter((x) => x < 0.4 * Math.min(w, h));
    return sane.length ? sane : out;
  }

  /**
   * Segment roundish bright objects.
   * p: {diam, method: otsu|li|triangle|local, smooth, split, sens}
   */
  function prepare(img, w, h, diam) {
    const b = Math.max(1, Math.floor(diam / 18)), B = bin(img, w, h, b), d = diam / b;
    const raw = B.img, bg = background(raw, B.w, B.h, Math.max(d * 5, Math.min(B.w, B.h) / 6)), flat = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) flat[i] = raw[i] - bg[i];
    return { flat, w: B.w, h: B.h, b, d, noise: noise(raw, B.w, B.h), cache: {} };
  }
  function segmentPrepared(P, p) {
    const { w, h, d } = P;
    const key = 's' + p.smooth, C = P.cache[key] || (P.cache[key] = {});
    if (!C.s) { C.s = gauss(P.flat, w, h, Math.max(0.6, (p.smooth * d) / 20)); C.H = histogram(C.s, 512); C.t = {}; }
    const s = C.s, sens = p.sens || 1, mask = new Uint8Array(s.length);
    const base = C.t[p.method === 'local' ? 'otsu' : p.method] || (C.t[p.method === 'local' ? 'otsu' : p.method] = THRESH[p.method === 'local' ? 'otsu' : p.method](C.H));
    const floor = 3 * P.noise * 0.6;
    if (p.method === 'local') {
      if (!C.loc) C.loc = gauss(s, w, h, d * 0.9);
      const lo = Math.max(floor, base * 0.3 * sens);
      for (let i = 0; i < s.length; i++) mask[i] = s[i] > lo && s[i] > C.loc[i] * (0.92 + 0.08 * sens) ? 1 : 0;
    } else {
      const t = Math.max(floor, base * sens);
      for (let i = 0; i < s.length; i++) mask[i] = s[i] > t ? 1 : 0;
    }
    const full = (Math.PI / 4) * d * d;
    fillHoles(mask, w, h, full * 0.5);
    const D = edt(mask, w, h), I = gauss(P.flat, w, h, d / 7), hi = percentiles(I, [99])[0] || 1;
    const m = gauss(D, w, h, Math.max(0.7, d / 14)), r = d / 2;
    for (let i = 0; i < m.length; i++) m[i] = m[i] / r + 0.35 * Math.min(1.5, Math.max(0, I[i] / hi));
    const mk = peaks(m, mask, w, h, Math.max(2, r * p.split), 0.12), lab = new Int32Array(w * h);
    mk.forEach((q, i) => (lab[q] = i + 1));
    watershed(m, mask, w, h, lab);
    return relabel(lab, w, h, mk.length, full * 0.12);
  }
  function relabel(lab, w, h, n, minArea) {
    const area = new Int32Array(n + 1), map = new Int32Array(n + 1);
    for (let i = 0; i < lab.length; i++) area[lab[i]]++;
    let k = 0;
    for (let i = 1; i <= n; i++) if (area[i] >= minArea) map[i] = ++k;
    for (let i = 0; i < lab.length; i++) lab[i] = lab[i] ? map[lab[i]] : 0;
    return { lab, n: k, w, h };
  }
  function upscale(S, w, h, b) {
    if (b === 1) return S.lab;
    const out = new Int32Array(w * h);
    for (let y = 0; y < h; y++) { const o = Math.min(S.h - 1, (y / b) | 0) * S.w; for (let x = 0; x < w; x++) out[y * w + x] = S.lab[o + Math.min(S.w - 1, (x / b) | 0)]; }
    return out;
  }

  /** Shape statistics per label. Perimeter uses the 4-direction Crofton estimate; solidity uses the convex hull. */
  function shapes(lab, w, h, n) {
    const S = { area: new Float64Array(n + 1), x: new Float64Array(n + 1), y: new Float64Array(n + 1), edge: new Uint8Array(n + 1), perim: new Float64Array(n + 1), solidity: new Float64Array(n + 1), ecc: new Float64Array(n + 1) };
    const xx = new Float64Array(n + 1), yy = new Float64Array(n + 1), xy = new Float64Array(n + 1), pts = Array.from({ length: n + 1 }, () => []);
    const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : lab[y * w + x]);
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let x = 0; x < w; x++) {
        const l = lab[y * w + x];
        if (!l) { run = 0; continue; }
        S.area[l]++; S.x[l] += x; S.y[l] += y; xx[l] += x * x; yy[l] += y * y; xy[l] += x * y;
        if (!x || !y || x === w - 1 || y === h - 1) S.edge[l] = 1;
        const sq = (at(x - 1, y) !== l) + (at(x + 1, y) !== l) + (at(x, y - 1) !== l) + (at(x, y + 1) !== l);
        const dg = (at(x - 1, y - 1) !== l) + (at(x + 1, y + 1) !== l) + (at(x + 1, y - 1) !== l) + (at(x - 1, y + 1) !== l);
        S.perim[l] += (Math.PI / 8) * (sq + dg / Math.SQRT2);
        if (run !== l) { pts[l].push([x - 0.5, y - 0.5], [x - 0.5, y + 0.5]); run = l; }
        if (at(x + 1, y) !== l) pts[l].push([x + 0.5, y - 0.5], [x + 0.5, y + 0.5]);
      }
    }
    for (let l = 1; l <= n; l++) {
      const a = S.area[l]; if (!a) continue;
      S.x[l] /= a; S.y[l] /= a;
      const u = xx[l] / a - S.x[l] ** 2 + 1 / 12, v = yy[l] / a - S.y[l] ** 2 + 1 / 12, c = xy[l] / a - S.x[l] * S.y[l], q = Math.sqrt(((u - v) / 2) ** 2 + c * c), e1 = (u + v) / 2 + q, e2 = (u + v) / 2 - q;
      S.ecc[l] = Math.sqrt(Math.max(0, 1 - e2 / e1));
      const P = pts[l].sort((A, B) => A[0] - B[0] || A[1] - B[1]), hull = [];
      const turn = (o, A, B) => (A[0] - o[0]) * (B[1] - o[1]) - (A[1] - o[1]) * (B[0] - o[0]);
      for (const seq of [P, P.slice().reverse()]) { const s = hull.length; for (const p of seq) { while (hull.length >= s + 2 && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop(); hull.push(p); } hull.pop(); }
      let A = 0;
      for (let i = 0; i < hull.length; i++) { const p = hull[i], q2 = hull[(i + 1) % hull.length]; A += p[0] * q2[1] - q2[0] * p[1]; }
      S.solidity[l] = Math.min(1, a / (Math.abs(A) / 2 || 1));
    }
    return S;
  }

  const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  const WEIGHTS = [0.25, 0.2, 0.15, 0.1, 0.3]; // solidity, sizes, edges, contrast, coverage

  /** Score a segmentation without ground truth, 0..1. Components are returned so the agent can explain itself. */
  function score(P, S) {
    const { flat, w, h } = P;
    if (!S.n) return { total: 0, solidity: 0, sizes: 0, edges: 0, contrast: 0, n: 0 };
    const sh = shapes(S.lab, w, h, S.n), area = [], sol = [];
    for (let l = 1; l <= S.n; l++) if (!sh.edge[l]) { area.push(sh.area[l]); sol.push(sh.solidity[l]); }
    if (area.length < 3) for (let l = 1; l <= S.n; l++) if (sh.edge[l]) { area.push(sh.area[l]); sol.push(sh.solidity[l]); }
    const med = median(area), ideal = (Math.PI / 4) * P.d * P.d;
    const good = area.filter((a) => a > 0.35 * med && a < 2.3 * med).length / area.length;
    const plaus = Math.exp(-(Math.log(med / ideal) ** 2) / (2 * 0.6 * 0.6));
    const sm = P.cache.g1 || (P.cache.g1 = gauss(flat, w, h, 1));
    const G = P.cache.grad || (P.cache.grad = (() => { const g = new Float32Array(sm.length); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; g[p] = Math.hypot(sm[p + 1] - sm[p - 1], sm[p + w] - sm[p - w]); } return g; })());
    // Boundary pixels should sit on the steepest part of the edge: compare with rings just inside and outside.
    let eb = 0, nb = 0, fg = 0, nf = 0, bg = 0, nB = 0;
    const L = S.lab, near = new Uint8Array(L.length);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x, l = L[p];
      if (l) { fg += flat[p]; nf++; if (!L[p - 1] || !L[p + 1] || !L[p - w] || !L[p + w]) { near[p] = 1; eb += G[p]; nb++; } }
      else { bg += flat[p]; nB++; }
    }
    let eo = 0, no = 0;
    for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
      const p = y * w + x; if (!near[p]) continue;
      for (const [i, j] of [[3, 0], [-3, 0], [0, 3], [0, -3]]) { eo += G[p + j * w + i]; no++; }
    }
    const ratio = eb / (nb || 1) / (eo / (no || 1) || 1);
    const edges = Math.max(0, Math.min(1, (ratio - 0.7) / 0.9));
    const cnr = (fg / (nf || 1) - bg / (nB || 1)) / (P.noise || 1e-6);
    const contrast = 1 - Math.exp(-Math.max(0, cnr) / 6);
    const solidity = Math.max(0, Math.min(1, (median(sol) - 0.7) / 0.25)) * 0.6 + 0.4 * (sol.filter((v) => v > 0.88).length / sol.length);
    const sizes = good * plaus;
    // Coverage: how many object-like regions of the permissive local-contrast mask were left unlabelled?
    const R = P.cache.ref || (P.cache.ref = segmentPrepared(P, { method: 'local', smooth: 1.2, split: 0.85, sens: 1 }));
    const hit = new Int32Array(R.n + 1), all = new Int32Array(R.n + 1);
    for (let i = 0; i < L.length; i++) if (R.lab[i]) { all[R.lab[i]]++; if (L[i]) hit[R.lab[i]]++; }
    let cov = 0, tot = 0;
    for (let l = 1; l <= R.n; l++) if (all[l] > 0.3 * ideal) { tot++; if (hit[l] > 0.4 * all[l]) cov++; }
    const coverage = tot ? cov / tot : 1;
    const parts = [[solidity, WEIGHTS[0]], [sizes, WEIGHTS[1]], [edges, WEIGHTS[2]], [contrast, WEIGHTS[3]], [coverage, WEIGHTS[4]]];
    let total = 1;
    for (const [v, k] of parts) total *= Math.pow(Math.max(0.01, v), k);
    return { total, coverage, solidity, sizes, edges, contrast, n: S.n, medianArea: med * P.b * P.b, cnr };
  }

  function candidates(level) {
    const out = [];
    for (const method of ['otsu', 'li', 'triangle', 'local']) for (const split of [0.7, 1.0]) out.push({ method, smooth: 1.2, split, sens: 1 });
    if (level > 0) for (const method of ['otsu', 'li', 'local']) for (const sens of [0.65, 1.4]) out.push({ method, smooth: 1.2, split: 0.85, sens });
    if (level > 0) for (const method of ['otsu', 'local']) out.push({ method, smooth: 2.4, split: 0.85, sens: 1 });
    return out;
  }

  HCI.vision = { bin, gauss, percentiles, background, noise, histogram, THRESH, label, fillHoles, edt, peaks, watershed, diameterHypotheses, WEIGHTS, prepare, segmentPrepared, relabel, upscale, shapes, score, candidates, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
