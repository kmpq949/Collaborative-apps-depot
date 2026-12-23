/* True 3D analysis of spheroids and organoids: volume, nuclei, and signal by distance from the surface. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision;

  /** Exact Euclidean distance (in µm) from each object voxel to the nearest background voxel. Image borders are not background. */
  function edt3(mask, w, h, d, a, dz) {
    const INF = 1e15, f = new Float32Array(mask.length), n = Math.max(w, h, d), g = new Float64Array(n), o = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let i = 0; i < f.length; i++) f[i] = mask[i] ? INF : 0;
    const run = (len, s) => { const q2 = s * s; let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity; for (let q = 1; q < len; q++) { let t; do { const p = v[k]; t = (g[q] / q2 + q * q - (g[p] / q2 + p * p)) / (2 * q - 2 * p); } while (t <= z[k] && --k > -1); k++; v[k] = q; z[k] = t; z[k + 1] = Infinity; } k = 0; for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; o[q] = q2 * (q - v[k]) ** 2 + g[v[k]]; } };
    const wh = w * h;
    for (let k = 0; k < d; k++) { for (let y = 0; y < h; y++) { const p = k * wh + y * w; for (let x = 0; x < w; x++) g[x] = f[p + x]; run(w, a); for (let x = 0; x < w; x++) f[p + x] = o[x]; } for (let x = 0; x < w; x++) { const p = k * wh + x; for (let y = 0; y < h; y++) g[y] = f[p + y * w]; run(h, a); for (let y = 0; y < h; y++) f[p + y * w] = o[y]; } }
    if (d > 1) for (let i = 0; i < wh; i++) { if (!isFinite(f[i])) continue; for (let k = 0; k < d; k++) g[k] = f[i + k * wh]; run(d, dz); for (let k = 0; k < d; k++) f[i + k * wh] = o[k]; }
    for (let i = 0; i < f.length; i++) f[i] = Math.sqrt(Math.min(f[i], 1e10));
    return f;
  }
  function smoothZ(vol, wh, d, s) {
    if (d < 3 || s < 0.3) return vol;
    const r = Math.ceil(2.5 * s), k = []; for (let i = -r; i <= r; i++) k.push(Math.exp((-i * i) / (2 * s * s)));
    const out = new Float32Array(vol.length);
    for (let z = 0; z < d; z++) { let sum = 0; for (let j = -r; j <= r; j++) if (z + j >= 0 && z + j < d) sum += k[j + r]; for (let j = -r; j <= r; j++) { if (z + j < 0 || z + j >= d) continue; const c = k[j + r] / sum, a = z * wh, b = (z + j) * wh; for (let i = 0; i < wh; i++) out[a + i] += c * vol[b + i]; } }
    return out;
  }
  const blur = (vol, w, h, d, sxy, sz) => { const wh = w * h, o = new Float32Array(vol.length); for (let z = 0; z < d; z++) o.set(V().gauss(vol.subarray(z * wh, (z + 1) * wh), w, h, sxy), z * wh); return smoothZ(o, wh, d, sz); };

  function label3(mask, w, h, d) {
    const lab = new Int32Array(mask.length), st = new Int32Array(mask.length), wh = w * h; let n = 0; const size = [0];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || lab[i]) continue; let sp = 0; st[sp++] = i; lab[i] = ++n; let c = 0;
      const go = (q) => { if (mask[q] && !lab[q]) { lab[q] = n; st[sp++] = q; } };
      while (sp) { const p = st[--sp]; c++; const x = p % w, y = ((p / w) | 0) % h, z = (p / wh) | 0; if (x) go(p - 1); if (x < w - 1) go(p + 1); if (y) go(p - w); if (y < h - 1) go(p + w); if (z) go(p - wh); if (z < d - 1) go(p + wh); }
      size.push(c);
    }
    return { lab, n, size };
  }

  /** Solid outline of each spheroid. The level adapts plane by plane, because deep planes are dimmer. */
  function outline(seg, w, h, d, a, dz, nuc, minUm) {
    const wh = w * h, s = blur(seg, w, h, d, Math.max(1, (nuc * 0.55) / a), (nuc * 0.4) / dz), bg = V().percentiles(s, [5], 100000)[0], top = [];
    for (let z = 0; z < d; z++) top.push(V().percentiles(s.subarray(z * wh, (z + 1) * wh), [98.5])[0] - bg);
    const peak = Math.max(...top), ns = V().noise(seg.subarray((d >> 1) * wh, ((d >> 1) + 1) * wh), w, h), mask = new Uint8Array(s.length);
    for (let z = 0; z < d; z++) { if (top[z] < Math.max(0.1 * peak, 1.2 * ns)) continue; const t = bg + 0.3 * top[z], p = mask.subarray(z * wh, (z + 1) * wh); for (let i = 0; i < wh; i++) p[i] = s[z * wh + i] > t ? 1 : 0; V().fillHoles(p, w, h, wh); }
    const L = label3(mask, w, h, d), minVox = ((Math.PI / 6) * minUm ** 3) / (a * a * dz), map = new Int32Array(L.n + 1); let n = 0;
    for (let l = 1; l <= L.n; l++) if (L.size[l] >= minVox) map[l] = ++n;
    for (let i = 0; i < mask.length; i++) { L.lab[i] = map[L.lab[i]]; mask[i] = L.lab[i] ? 1 : 0; }
    return { lab: L.lab, mask, n };
  }

  /** Nucleus centres: 3D blob filter, scaled by the local brightness of each plane. Centres, not outlines. */
  function centres(seg, O, w, h, d, a, dz, nuc) {
    const wh = w * h, r = nuc / 2, s1 = r / 1.9, A = blur(seg, w, h, d, Math.max(0.7, s1 / a), Math.max(0.35, (s1 * 0.8) / dz)), B = blur(seg, w, h, d, Math.max(1.4, (s1 * 1.8) / a), Math.max(0.5, (s1 * 1.5) / dz)), out = [];
    for (let i = 0; i < A.length; i++) A[i] -= B[i];
    for (let z = 0; z < d; z++) {
      const v = []; for (let i = z * wh; i < (z + 1) * wh; i += 3) if (O.mask[i] && A[i] > 0) v.push(A[i]); if (v.length < 5) continue; const ref = V().percentiles(Float32Array.from(v), [90])[0];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const p = z * wh + y * w + x, m = A[p]; if (!O.mask[p] || m < 0.3 * ref) continue; let ok = true;
        for (let k = -1; k <= 1 && ok; k++) { if (z + k < 0 || z + k >= d) continue; for (let j = -1; j <= 1 && ok; j++) for (let i = -1; i <= 1; i++) { const q = p + k * wh + j * w + i; if (q !== p && (A[q] > m || (A[q] === m && q < p))) { ok = false; break; } } }
        if (ok) out.push([x, y, z, m / ref]);
      }
    }
    out.sort((u, v) => v[3] - u[3]); const keep = [], cell = nuc * 0.7, G = new Map();
    for (const c of out) { const X = c[0] * a, Y = c[1] * a, Z = c[2] * dz, gx = Math.floor(X / cell), gy = Math.floor(Y / cell), gz = Math.floor(Z / cell); let ok = true; for (let i = -1; i <= 1 && ok; i++) for (let j = -1; j <= 1 && ok; j++) for (let k = -1; k <= 1 && ok; k++) for (const q of G.get(`${gx + i},${gy + j},${gz + k}`) || []) if (Math.hypot(q[0] - X, q[1] - Y, q[2] - Z) < cell) { ok = false; break; } if (!ok) continue; keep.push(c); const key = `${gx},${gy},${gz}`; if (!G.has(key)) G.set(key, []); G.get(key).push([X, Y, Z]); }
    return keep;
  }

  /** How fast light is lost with depth, from the nuclear stain. Tries both ends of the stack as the objective side. */
  function lightLoss(seg, O, C, w, h, d, dz, off) {
    const wh = w * h, sm = blur(seg, w, h, d, 1, 0.4), test = (up) => {
      const path = new Float32Array(seg.length); for (let i = 0; i < wh; i++) { let s = 0; for (let q = 0; q < d; q++) { const p = (up ? q : d - 1 - q) * wh + i; path[p] = s; if (O.mask[p]) s += dz; } }
      const B = new Map(); for (const c of C) { const p = c[2] * wh + c[1] * w + c[0], v = sm[p] - off; if (v > 0) { const k = Math.floor(path[p] / 12); if (!B.has(k)) B.set(k, []); B.get(k).push(Math.log(v)); } }
      const pts = [...B].filter(([, v]) => v.length >= 6).map(([k, v]) => [k * 12 + 6, V().median(v), v.length]); if (pts.length < 3) return { path, slope: 0 };
      let sw = 0, sx = 0, sy = 0; for (const [x, y, n] of pts) { sw += n; sx += n * x; sy += n * y; } const mx = sx / sw, my = sy / sw; let u = 0, l = 0; for (const [x, y, n] of pts) { u += n * (x - mx) * (y - my); l += n * (x - mx) ** 2; } return { path, slope: u / l };
    };
    const up = test(true), dn = test(false), b = up.slope <= dn.slope ? up : dn;
    return { path: b.path, lambda: b.slope < -0.0008 ? -1 / b.slope : Infinity, up: b === up };
  }

  /** vol: {v: {channel: Float32Array}, w, h, d, b, W, H}; R.vol: {px, dz, nuc, minUm} in µm */
  function analyse(vol, R) {
    const { w, h, d, b } = vol, P = R.vol, a = P.px * b, dz = P.dz, wh = w * h, seg = vol.v[R.segChannel], O = outline(seg, w, h, d, a, dz, P.nuc, P.minUm), n = O.n, chans = Object.keys(vol.v);
    const off = {}; for (const c of chans) off[c] = V().percentiles(vol.v[c], [3], 100000)[0];
    const dist = edt3(O.mask, w, h, d, a, dz), C = n ? centres(seg, O, w, h, d, a, dz, P.nuc) : [], L = n ? lightLoss(seg, O, C, w, h, d, dz, off[R.segChannel]) : { path: null, lambda: Infinity };
    const far = Math.min(2 * L.lambda, 1e9), STEP = 10, NB = 40, one = () => new Float64Array(n + 1), size = one(), sx = one(), sy = one(), edge = one(), cut = one(), deep = one(), cnt = one(), dark = one();
    for (let p = 0; p < O.lab.length; p++) { const l = O.lab[p]; if (!l) continue; const x = p % w, y = ((p / w) | 0) % h, z = (p / wh) | 0; size[l]++; sx[l] += x; sy[l] += y; if (!x || !y || x === w - 1 || y === h - 1) edge[l] = 1; if (!z || z === d - 1) cut[l]++; if (dist[p] > deep[l]) deep[l] = dist[p]; if (L.path[p] > far) dark[l]++; }
    for (const c of C) cnt[O.lab[c[2] * wh + c[1] * w + c[0]]]++;
    const cols = ['x', 'y', 'edge', 'volume', 'diam_um', 'nuclei', 'density', 'depth', 'cut', 'unlit'], A = (f) => { const o = new Float32Array(n); for (let l = 1; l <= n; l++) o[l - 1] = f(l); return o; }, vox = a * a * dz;
    const data = [A((l) => (sx[l] / size[l] + 0.5) * b), A((l) => (sy[l] / size[l] + 0.5) * b), A((l) => edge[l]), A((l) => size[l] * vox), A((l) => Math.cbrt((6 * size[l] * vox) / Math.PI)), A((l) => cnt[l]), A((l) => (1e6 * cnt[l]) / (size[l] * vox)), A((l) => deep[l]), A((l) => (cut[l] > (0.02 * size[l]) ? 1 : 0)), A((l) => dark[l] / size[l])];
    const prof = { step: STEP, c: {} };
    for (const c of chans) {
      const im = vol.v[c], sum = Array.from({ length: n + 1 }, () => new Float64Array(NB)), num = Array.from({ length: n + 1 }, () => new Float64Array(NB)), core = one(), coreN = one(), rim = one(), rimN = one(), tot = one(), totN = one();
      for (let p = 0; p < im.length; p++) { const l = O.lab[p]; if (!l || L.path[p] > far) continue; const v = (im[p] - off[c]) * (L.lambda < 1e6 ? Math.exp(L.path[p] / L.lambda) : 1), q = dist[p], k = Math.min(NB - 1, Math.floor(q / STEP)); sum[l][k] += v; num[l][k]++; tot[l] += v; totN[l]++; if (q > 0.6 * deep[l]) { core[l] += v; coreN[l]++; } else if (q > a * 1.5 && q < Math.max(15, a * 4)) { rim[l] += v; rimN[l]++; } }
      const half = (l) => { const y = []; for (let k = 0; k < NB; k++) if (num[l][k] > 20) y.push([k * STEP + STEP / 2, sum[l][k] / num[l][k]]); if (y.length < 2) return NaN; const m = Math.max(y[0][1], y[1][1]); for (let i = 1; i < y.length; i++) if (y[i][1] < m / 2) { const [x0, y0] = y[i - 1], [x1, y1] = y[i]; return x0 + ((y0 - m / 2) / (y0 - y1 || 1)) * (x1 - x0); } return NaN; };
      cols.push(c + '|cell_mean', c + '|core_rim', c + '|half_depth'); data.push(A((l) => tot[l] / (totN[l] || NaN)), A((l) => (coreN[l] > 30 && rimN[l] > 30 && rim[l] > 0 ? core[l] / coreN[l] / (rim[l] / rimN[l]) : NaN)), A(half));
      let big = 1; for (let l = 2; l <= n; l++) if (size[l] > size[big]) big = l; prof.c[c] = n ? Array.from({ length: NB }, (_, k) => (num[big][k] > 20 ? sum[big][k] / num[big][k] : NaN)) : [];
    }
    return { cols, data, n, q: { total: n ? 1 : 0, n }, sp: {}, sharp: null, sat: {}, prof, lambda: L.lambda, O, C, a };
  }
  HCI.volume = { edt3, outline, centres, lightLoss, analyse, label3, blur };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
