/* Label-free organoid and colony detection in transmitted-light images, and tracking over time. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision;

  /** Transmission relative to the local background: 0 = empty gel, negative = darker. */
  function flatten(img, w, h, big) {
    let bg = V().gauss(img, w, h, big);
    for (let k = 0; k < 2; k++) { // pull dark objects out of the background estimate
      const c = new Float32Array(img.length); for (let i = 0; i < c.length; i++) c[i] = Math.max(img[i], bg[i] * 0.99); bg = V().gauss(c, w, h, big);
    }
    const out = new Float32Array(img.length); for (let i = 0; i < out.length; i++) out[i] = img[i] / Math.max(bg[i], 1e-6) - 1;
    return out;
  }

  const K = 64, COS = Float32Array.from({ length: K }, (_, k) => Math.cos((2 * Math.PI * k) / K)), SIN = Float32Array.from({ length: K }, (_, k) => Math.sin((2 * Math.PI * k) / K));

  /**
   * p: {minD, maxD: diameter range in full-resolution px, sens: edge threshold multiplier, cover: share of the outline that must be crisp}
   * 1. Edges vote for circle centres at every plausible radius.  2. Around each centre the best closed outline is traced.
   * 3. Outlines without crisp support most of the way round (out of focus, debris, gel edge) are rejected.  Overlapping organoids stay separate.
   */
  function segment(img, W, H, p) {
    const b = Math.max(1, Math.round(Math.max(W, H) / 1000)), B = V().bin(img, W, H, b), w = B.w, h = B.h, n = w * h;
    const r0 = Math.max(4, p.minD / b / 2), r1 = Math.max(r0 * 1.5, Math.min((p.maxD || Math.max(W, H) * 0.35) / b / 2, Math.min(w, h) * 0.3));
    const rel = flatten(B.img, w, h, Math.max(w, h) / 14), s = V().gauss(rel, w, h, 1.2), gx = new Float32Array(n), gy = new Float32Array(n), mag = new Float32Array(n);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; gx[i] = (s[i + 1] - s[i - 1]) / 2; gy[i] = (s[i + w] - s[i - w]) / 2; mag[i] = Math.hypot(gx[i], gy[i]); }
    const q = V().percentiles(mag, [50, 98.5], 200000), T = Math.max(3.5 * q[0], TUNE.edge * q[1]) * (p.sens || 1);
    // --- votes, on a half-size grid
    const hw = w >> 1, hh = h >> 1, radii = []; for (let r = r0; r <= r1 * 1.01; r *= 1.18) radii.push(r);
    const acc = radii.map(() => new Float32Array(hw * hh));
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, m = mag[i]; if (m < T * 0.7) continue;
      const ux = gx[i] / m, uy = gy[i] / m, f = Math.min(1.5, m / T);
      // keep only the crest of each edge
      const j = i + Math.round(ux) + w * Math.round(uy), k = i - Math.round(ux) - w * Math.round(uy); if (mag[j] > m || mag[k] > m) continue;
      for (let c = 0; c < radii.length; c++) for (const sg of [-1]) { const X = (x + sg * ux * radii[c]) >> 1, Y = (y + sg * uy * radii[c]) >> 1; if (X >= 0 && Y >= 0 && X < hw && Y < hh) acc[c][Y * hw + X] += f; }
    }
    const cand = [], all = new Uint8Array(hw * hh).fill(1);
    acc.forEach((a, c) => { const r = radii[c], sg = Math.max(1, r * 0.09), g = V().gauss(a, hw, hh, sg), unit = (2 * Math.PI * sg * sg) / (2 * Math.PI * r); for (const i of V().peaks(g, all, hw, hh, Math.max(2, r * 0.25), TUNE.vote / unit)) cand.push({ x: (i % hw) * 2 + 1, y: ((i / hw) | 0) * 2 + 1, r, v: g[i] * unit }); });
    cand.sort((u, v) => v.v - u.v);
    // --- trace
    const at = (a, x, y) => a[Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))];
    const traceSigned = (c, sign) => {
      const lo = Math.max(2, Math.floor(c.r * 0.6)), hi = Math.ceil(c.r * 1.45), R = hi - lo + 1, step = Math.max(1, Math.round(c.r / 18)), pen = TUNE.stiff / (step * step), res = new Float32Array(K * R);
      for (let k = 0; k < K; k++) for (let j = 0; j < R; j++) { const x = c.x + (lo + j) * COS[k], y = c.y + (lo + j) * SIN[k]; if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) { res[k * R + j] = 0; continue; } const e = (sign * (at(gx, x, y) * COS[k] + at(gy, x, y) * SIN[k])) / T; res[k * R + j] = Math.max(-0.5, Math.min(1.6, e)) + (0.12 * j) / R; }
      let S = new Float64Array(R), Q = new Float64Array(R); const back = new Int8Array(3 * K * R);
      for (let l = 0; l < 3 * K; l++) { for (let j = 0; j < R; j++) { let bv = -1e9, bj = 0; for (let d = -step; d <= step; d++) { const t = j + d; if (t < 0 || t >= R) continue; const v = S[t] - pen * d * d; if (v > bv) { bv = v; bj = d; } } Q[j] = bv + res[(l % K) * R + j]; back[l * R + j] = bj; } [S, Q] = [Q, S]; }
      let j = 0; for (let t = 1; t < R; t++) if (S[t] > S[j]) j = t;
      const rr = new Float32Array(K), ev = new Float32Array(K); for (let l = 3 * K - 1; l >= K; l--) { if (l < 2 * K) { rr[l - K] = lo + j; ev[l - K] = res[(l - K) * R + j] - (0.12 * j) / R; } j += back[l * R + j]; }
      let ar = 0, cx = 0, cy = 0, inside = 0; for (let k = 0; k < K; k++) { const m = (k + 1) % K, x = rr[k] * COS[k], y = rr[k] * SIN[k], X = rr[m] * COS[m], Y = rr[m] * SIN[m], z = x * Y - X * y; ar += z / 2; cx += ((x + X) * z) / 6; cy += ((y + Y) * z) / 6; const px = c.x + x, py = c.y + y; if (px >= 1 && py >= 1 && px < w - 1 && py < h - 1) inside++; }
      // Support is checked at every pixel along the outline, so a path that hops between neighbours fails
      const sec = new Float32Array(16), cnt = new Float32Array(16); let turn = 0;
      for (let k = 0; k < K; k++) { const m = (k + 1) % K, st = Math.max(1, Math.ceil((2 * Math.PI * rr[k]) / K)); turn += Math.abs(rr[m] - rr[k]);
        for (let q3 = 0; q3 < st; q3++) { const f = q3 / st, rad = rr[k] * (1 - f) + rr[m] * f, an = (2 * Math.PI * (k + f)) / K, cs = Math.cos(an), sn = Math.sin(an), x = c.x + rad * cs, y = c.y + rad * sn; let e = 0; for (const d of [-1, 0, 1]) { const X = x + d * cs, Y = y + d * sn; if (X >= 1 && Y >= 1 && X < w - 1 && Y < h - 1) e = Math.max(e, (sign * (at(gx, X, Y) * cs + at(gy, X, Y) * sn)) / T); } const g = k >> 2; sec[g] += e > 0.5 ? 1 : 0; cnt[g]++; } }
      let hit = 0; for (let g = 0; g < 16; g++) hit += Math.min(1, sec[g] / cnt[g] / 0.85);
      return { x: c.x, y: c.y, r: rr, area: ar, cx: c.x + cx / ar, cy: c.y + cy / ar, cover: hit / 16, rough: turn / (ar > 0 ? Math.sqrt(ar / Math.PI) : 1), edge: ev.reduce((u, v) => u + v, 0) / K, cut: inside < K, eq: Math.sqrt(ar / Math.PI) };
    };
    const trace = (c) => traceSigned(c, 1); // organoids have a rim darker than the gel; bright out-of-focus blobs do not
    let keep = [];
    const inLoop = (L, x, y) => { const dx = x - L.x, dy = y - L.y, k = Math.round(((Math.atan2(dy, dx) / (2 * Math.PI)) * K + K) % K) % K; return Math.hypot(dx, dy) <= L.r[k]; };
    const overlap = (A, C) => { let a = 0; for (let k = 0; k < K; k += 4) for (const f of [0.35, 0.7, 0.95]) if (inLoop(C, A.x + f * A.r[k] * COS[k], A.y + f * A.r[k] * SIN[k])) a++; return a / 48; };
    const loops = [];
    for (const c of cand.slice(0, 3000)) {
      if (loops.some((L) => Math.hypot(L.cx - c.x, L.cy - c.y) < 0.3 * Math.min(L.eq, c.r) && Math.abs(Math.log(L.eq / c.r)) < 0.25)) continue;
      let L = trace(c); const L2 = trace({ x: L.cx, y: L.cy, r: L.eq }); if (L2.cover >= L.cover) L = L2; // re-centre once
      L.score = L.cover * (0.5 + Math.min(1, L.edge)) * (0.8 + 0.12 * Math.log2(L.eq / r0 + 1)); if (L.eq >= r0 * 0.95 && L.cover >= 0.5) loops.push(L);
    }
    loops.sort((u, v) => v.score - u.score);
    for (const L of loops) {
      if (L.cover < (p.cover || TUNE.cover) || L.rough > TUNE.rough) continue;
      let ok = true; const drop = [];
      for (const M of keep) {
        const o = overlap(L, M), q2 = overlap(M, L);
        if (Math.min(o, q2) > 0.45) { ok = false; break; } // same organoid
        if (o > 0.6 && L.eq < M.eq) { ok = false; break; } // texture inside a larger organoid
        if (q2 > 0.6 && M.eq < L.eq) { if (L.cover >= TUNE.swallow && L.rough < TUNE.calm) drop.push(M); else { ok = false; break; } }
      }
      if (ok) { keep = keep.filter((M) => !drop.includes(M)); keep.push(L); }
    }
    const lab = new Int32Array(n);
    keep.sort((u, v) => v.area - u.area).forEach((L, i) => { const m = Math.ceil(Math.max(...L.r)) + 1; for (let y = Math.max(0, Math.floor(L.y - m)); y <= Math.min(h - 1, L.y + m); y++) for (let x = Math.max(0, Math.floor(L.x - m)); x <= Math.min(w - 1, L.x + m); x++) if (inLoop(L, x, y)) lab[y * w + x] = i + 1; });
    return { lab, n: keep.length, w, h, b, rel, loops: keep, T };
  }
  const TUNE = { edge: 0.45, vote: 0.3, cover: 0.75, swallow: 0.8, stiff: 0.35, rough: 2.2, calm: 1.3 };

  /** Per-organoid table. extra: fluorescence channels measured inside each outline. */
  function analyse(F, R, over) {
    const p = Object.assign({}, R.bf, over || {}), S = segment(F.images[R.segChannel], F.w, F.h, p), { w, h, b, n } = S, sh = V().shapes(S.lab, w, h, n);
    const cols = ['x', 'y', 'nuc_area', 'nuc_solidity', 'nuc_ecc', 'nuc_form', 'edge'], A = (f) => { const a = new Float32Array(n); for (let l = 1; l <= n; l++) a[l - 1] = f(l); return a; };
    const dark = new Float64Array(n + 1), d2 = new Float64Array(n + 1);
    for (let i = 0; i < S.lab.length; i++) { const l = S.lab[i]; if (l) { dark[l] -= S.rel[i]; d2[l] += S.rel[i] ** 2; } }
    const data = [A((l) => (S.loops[l - 1].cx + 0.5) * b), A((l) => (S.loops[l - 1].cy + 0.5) * b), A((l) => S.loops[l - 1].area * b * b), A((l) => sh.solidity[l]), A((l) => sh.ecc[l]), A((l) => Math.min(1, (4 * Math.PI * sh.area[l]) / (sh.perim[l] ** 2 || 1))), A((l) => (S.loops[l - 1].cut ? 1 : 0))];
    cols.push('dark', 'bf_texture'); data.push(A((l) => (100 * dark[l]) / sh.area[l]), A((l) => 100 * Math.sqrt(Math.max(0, d2[l] / sh.area[l] - (dark[l] / sh.area[l]) ** 2))));
    const sat = {};
    for (const c in F.images) {
      sat[c] = 0; if (c === R.segChannel || R.gray[c]) continue;
      const im = V().bin(F.images[c], F.w, F.h, b).img, s = new Float64Array(n + 1), off = R.offsets[c] || 0;
      for (let i = 0; i < im.length; i++) if (S.lab[i]) s[S.lab[i]] += im[i] - off;
      cols.push(c + '|cell_mean', c + '|cell_total'); data.push(A((l) => s[l] / sh.area[l]), A((l) => s[l] * b * b));
    }
    const sol = V().median(Array.from(data[3])), q = { total: n ? Math.max(0, Math.min(1, ((sol || 0) - 0.6) / 0.35)) : 0, n };
    // Focus: share of outlines with crisp edges is unreliable in gels, so report contrast only
    return { cols, data, n, q, sp: p, sharp: null, sat, S, P: { w, h, b } };
  }

  /** Link organoids between consecutive time points by overlap of their equivalent circles. Mutual best match only. */
  function link(a, b) {
    const get = (r, k) => r.data[r.cols.indexOf(k)], ax = get(a, 'x'), ay = get(a, 'y'), aa = get(a, 'nuc_area'), bx = get(b, 'x'), by = get(b, 'y'), ba = get(b, 'nuc_area'), out = new Int32Array(b.n).fill(-1);
    if (!a.n || !b.n) return out;
    // Remove a common stage shift first
    const near = []; for (let j = 0; j < b.n; j++) { let m = Infinity, k = 0; for (let i = 0; i < a.n; i++) { const d = Math.hypot(ax[i] - bx[j], ay[i] - by[j]); if (d < m) { m = d; k = i; } } near.push([bx[j] - ax[k], by[j] - ay[k]]); }
    const sx = V().median(near.map((v) => v[0])), sy = V().median(near.map((v) => v[1]));
    const cost = (i, j) => { const ra = Math.sqrt(aa[i] / Math.PI), rb = Math.sqrt(ba[j] / Math.PI), d = Math.hypot(ax[i] + sx - bx[j], ay[i] + sy - by[j]) / Math.max(ra, rb), g = Math.abs(Math.log(rb / ra)); return d < 0.9 && g < 0.7 ? d + g : Infinity; };
    const bestA = new Int32Array(a.n).fill(-1), bestB = new Int32Array(b.n).fill(-1), ca = new Float64Array(a.n).fill(Infinity), cb = new Float64Array(b.n).fill(Infinity);
    for (let i = 0; i < a.n; i++) for (let j = 0; j < b.n; j++) { const c = cost(i, j); if (c < ca[i]) { ca[i] = c; bestA[i] = j; } if (c < cb[j]) { cb[j] = c; bestB[j] = i; } }
    for (let j = 0; j < b.n; j++) if (bestB[j] >= 0 && bestA[bestB[j]] === j) out[j] = bestB[j];
    return out;
  }
  /** results in time order -> growth of each organoid relative to its own size at the first time point. A track may miss up to two frames. */
  function track(res) {
    const get = (r, k) => r.data[r.cols.indexOf(k)], a0 = get(res[0], 'nuc_area'), live = Array.from({ length: res[0].n }, (_, i) => ({ id: i, seen: 0, x: get(res[0], 'x')[i], y: get(res[0], 'y')[i], a: a0[i] }));
    return res.map((r, t) => {
      const id = new Int32Array(r.n).fill(-1), a = get(r, 'nuc_area'), x = get(r, 'x'), y = get(r, 'y');
      if (!t) id.forEach((_, i) => (id[i] = i));
      else { const L = live.filter((v) => t - v.seen <= 3), prev = { n: L.length, cols: ['x', 'y', 'nuc_area'], data: [L.map((v) => v.x), L.map((v) => v.y), L.map((v) => v.a)] }; link(prev, r).forEach((k, j) => { if (k >= 0) { id[j] = L[k].id; Object.assign(L[k], { seen: t, x: x[j], y: y[j], a: a[j] }); } }); }
      return { id, growth: Float32Array.from(id, (k, j) => (k < 0 ? NaN : a[j] / a0[k])) };
    });
  }
  HCI.brightfield = { TUNE, segment, analyse, link, track, flatten };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
