/* Closed-loop membrane tracing for thin, dim, broken outlines (CellBrite, WGA, Na/K-ATPase ...).
   Same principle as MembraneColoc Studio: unwrap the image around each nucleus and find the best closed
   path r(angle) by dynamic programming. Here the membrane response is kept in units of image noise,
   so the tool can also say when a loop has no real signal under it. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision;
  const K = 96, OPT = { along: 4, sigma: 2, cap: 6, prior: 0.02, stiff: 0.025, blur: 1.2 };

  /** Membrane image flattened and expressed in noise units; `line` responds to thin bright lines only. */
  function prepareMembrane(img, w, h, d, noise) {
    const bg = V().gauss(img, w, h, d * 0.6), s = V().gauss(img, w, h, OPT.blur), flat = new Float32Array(img.length), nz = Math.max(noise, 1e-6);
    for (let i = 0; i < img.length; i++) flat[i] = (s[i] - bg[i]) / nz;
    return { s, flat, noise: nz };
  }
  const at = (a, w, h, x, y) => {
    x = x < 0 ? 0 : x > w - 1.001 ? w - 1.001 : x; y = y < 0 ? 0 : y > h - 1.001 ? h - 1.001 : y;
    const i = x | 0, j = y | 0, u = x - i, v = y - j, p = j * w + i;
    return (a[p] * (1 - u) + a[p + 1] * u) * (1 - v) + (a[p + w] * (1 - u) + a[p + w + 1] * u) * v;
  };

  /** Trace one loop. nuc: {x, y, r[]} nucleus edge radius per angle; limit[]: furthest radius per angle. */
  function trace(M, w, h, nuc, limit, prior, d) {
    const R = Math.ceil(Math.max(...limit)) + 1, raw = new Float32Array(K * R).fill(-1e6), resp = new Float32Array(K * R).fill(-1e6), gap = Math.max(2, d * 0.13);
    for (let k = 0; k < K; k++) {
      const c = Math.cos((2 * Math.PI * k) / K), s = Math.sin((2 * Math.PI * k) / K), lo = Math.max(2, Math.floor(nuc.r[k] + 1)), hi = Math.max(lo + 2, Math.min(R - 1, Math.floor(limit[k])));
      for (let r = lo; r <= hi; r++) {
        const on = at(M.s, w, h, nuc.x + r * c, nuc.y + r * s), a = at(M.s, w, h, nuc.x + (r - gap) * c, nuc.y + (r - gap) * s), b = at(M.s, w, h, nuc.x + (r + gap) * c, nuc.y + (r + gap) * s);
        raw[k * R + r] = (on - Math.max((a + b) / 2, 0.75 * Math.max(a, b) + 0.25 * Math.min(a, b))) / M.noise;
      }
    }
    // Average along the membrane: neighbouring angles see the same line, independent noise. This is what recovers dim outlines.
    const A = OPT.along, sg = OPT.sigma, wt = Array.from({ length: 2 * A + 1 }, (_, i) => Math.exp(-((i - A) ** 2) / (2 * sg * sg)));
    for (let k = 0; k < K; k++) for (let r = 0; r < R; r++) {
      if (raw[k * R + r] < -1e5) continue;
      let v = 0, z = 0;
      for (let j = -A; j <= A; j++) { const q = raw[((k + j + K) % K) * R + r]; if (q > -1e5) { v += q * wt[j + A]; z += wt[j + A]; } }
      resp[k * R + r] = v / z;
    }
    // Reward saturates: one very bright speck must not outweigh a long dim arc
    const cap = OPT.cap, gain = (v) => (v < -1e5 ? -1e6 : v > 0 ? cap * Math.tanh(v / cap) : v * 0.5);
    const cost = new Float32Array(K * R), step = Math.max(1, Math.round(R / 24));
    for (let k = 0; k < K; k++) for (let r = 0; r < R; r++) { const v = resp[k * R + r]; cost[k * R + r] = v < -1e5 ? -1e6 : gain(v) - (prior ? OPT.prior * ((r - prior[k]) / (0.3 * prior[k])) ** 2 : 0); }
    // Go round three times and keep the middle lap: the path is then periodic
    const L = 3 * K, S = new Float64Array(R), T = new Float64Array(R), back = new Int8Array(L * R), pen = OPT.stiff * (24 / d) ** 2;
    for (let r = 0; r < R; r++) S[r] = cost[r];
    for (let l = 1; l < L; l++) {
      const o = (l % K) * R;
      for (let r = 0; r < R; r++) {
        let best = -Infinity, bj = 0;
        for (let j = -step - 1; j <= step + 1; j++) { const q = r + j; if (q < 0 || q >= R) continue; const v = S[q] - pen * j * j; if (v > best) { best = v; bj = j; } }
        T[r] = best + cost[o + r]; back[l * R + r] = bj;
      }
      S.set(T);
    }
    let r = 0; for (let q = 1; q < R; q++) if (S[q] > S[r]) r = q;
    const path = new Float32Array(K); let sum = 0;
    for (let l = L - 1; l >= K; l--) { if (l < 2 * K) { path[l - K] = r; } r += back[l * R + r]; }
    const vals = new Float32Array(K);
    for (let k = 0; k < K; k++) { const v = resp[k * R + Math.round(path[k])]; vals[k] = v < -1e5 ? 0 : v; sum += vals[k]; }
    const sm = path.map((v, k) => 0.25 * path[(k + K - 1) % K] + 0.5 * v + 0.25 * path[(k + 1) % K]);
    return { r: sm, vals, mean: sum / K };
  }

  function nuclei(S, w, h, sh) {
    const out = [];
    for (let l = 1; l <= S.n; l++) {
      const x = sh.x[l], y = sh.y[l], r = new Float32Array(K);
      for (let k = 0; k < K; k++) { const c = Math.cos((2 * Math.PI * k) / K), s = Math.sin((2 * Math.PI * k) / K); let q = 1; while (q < 400) { const X = Math.round(x + q * c), Y = Math.round(y + q * s); if (X < 0 || Y < 0 || X >= w || Y >= h || S.lab[Y * w + X] !== l) break; q++; } r[k] = q; }
      out.push({ l, x, y, r });
    }
    return out;
  }
  /** A loop may not swallow a neighbouring nucleus. */
  function limits(ns, S, w, h, reach) {
    return ns.map((n) => { const lim = new Float32Array(K); for (let k = 0; k < K; k++) { const c = Math.cos((2 * Math.PI * k) / K), s = Math.sin((2 * Math.PI * k) / K); let q = n.r[k]; while (q < reach) { const X = Math.round(n.x + q * c), Y = Math.round(n.y + q * s); if (X < 0 || Y < 0 || X >= w || Y >= h) { q = reach; break; } const l = S.lab[Y * w + X]; if (l && l !== n.l) break; q++; } lim[k] = Math.max(n.r[k] + 3, q - 1); } return lim; });
  }

  function traceAll(M, w, h, ns, lims, d) {
    let L = ns.map((n, i) => trace(M, w, h, n, lims[i], null, d));
    // Second pass: gently prefer the typical nucleus-to-membrane distance of well-supported cells, so gaps are bridged sensibly
    const ord = L.map((t, i) => i).sort((a, b) => L[b].mean - L[a].mean).slice(0, Math.max(3, Math.ceil(L.length / 2)));
    if (ns.length < 4) return L;
    const pad = V().median(ord.flatMap((i) => Array.from(L[i].r, (r, k) => r - ns[i].r[k])));
    return ns.map((n, i) => trace(M, w, h, n, lims[i], n.r.map((r, k) => Math.min(lims[i][k], r + pad)), d));
  }

  const support = (t) => { let hit = 0; const B = 16, m = K / B; for (let b = 0; b < B; b++) { let s = 0; for (let j = 0; j < m; j++) s += t.vals[b * m + j]; if (s / m > t.cut) hit++; } return hit / B; };

  /**
   * img, S and noise are on the same (binned) grid. Returns cell labels plus, per cell, the membrane strength in noise units,
   * the supported share of the outline, and the loop itself.
   */
  function segment(img, S, w, h, d, noise, sh, reach) {
    const M = prepareMembrane(img, w, h, d, noise), ns = nuclei(S, w, h, sh), lims = limits(ns, S, w, h, reach || d * 3), loops = traceAll(M, w, h, ns, lims, d);
    // What would the tracer find in pure noise? The path always picks the brightest noise, so this is the honest zero.
    let seed = 12345; const u = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), N = new Float32Array(img.length);
    for (let i = 0; i < N.length; i += 2) { const a = Math.sqrt(-2 * Math.log(u() + 1e-12)) * noise, b = 2 * Math.PI * u(); N[i] = a * Math.cos(b); if (i + 1 < N.length) N[i + 1] = a * Math.sin(b); }
    const pick = ns.length > 40 ? ns.map((_, i) => i).filter((i) => i % Math.ceil(ns.length / 40) === 0) : ns.map((_, i) => i);
    const Z = traceAll(prepareMembrane(N, w, h, d, noise), w, h, pick.map((i) => ns[i]), pick.map((i) => lims[i]), d), zm = Z.map((t) => t.mean).sort((a, b) => a - b), sect = [];
    for (const t of Z) for (let b = 0; b < 16; b++) { let s = 0; for (let j = 0; j < 6; j++) s += t.vals[b * 6 + j]; sect.push(s / 6); }
    sect.sort((a, b) => a - b);
    const cut = sect.length ? sect[Math.floor(0.95 * (sect.length - 1))] : 0, zero = zm.length ? zm[Math.floor(0.95 * (zm.length - 1))] : 0;
    const cell = new Int32Array(w * h), own = new Float32Array(w * h).fill(9);
    loops.forEach((t, i) => {
      t.cut = cut; t.support = support(t); t.ok = t.mean > zero && t.support >= 0.5; const n = ns[i], m = Math.ceil(Math.max(...t.r)) + 1;
      for (let y = Math.max(0, Math.floor(n.y - m)); y <= Math.min(h - 1, n.y + m); y++) for (let x = Math.max(0, Math.floor(n.x - m)); x <= Math.min(w - 1, n.x + m); x++) {
        const dx = x - n.x, dy = y - n.y, a = ((Math.atan2(dy, dx) / (2 * Math.PI)) * K + K) % K, k = Math.floor(a), f = a - k, r = t.r[k % K] * (1 - f) + t.r[(k + 1) % K] * f, q = Math.hypot(dx, dy) / r, p = y * w + x;
        if (q <= 1 && q < own[p]) { own[p] = q; cell[p] = n.l; }
      }
    });
    for (let i = 0; i < cell.length; i++) if (S.lab[i]) cell[i] = S.lab[i];
    return { cell, loops, ns, zero, cut };
  }
  HCI.membrane = { segment, prepareMembrane, K, OPT };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
