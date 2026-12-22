/* Well-level statistics. The well is the unit of replication, never the cell. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const fin = (a) => Array.from(a).filter(Number.isFinite);
  const median = (a) => { const s = fin(a).sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : NaN; };
  const mean = (a) => { const s = fin(a); return s.length ? s.reduce((x, y) => x + y, 0) / s.length : NaN; };
  const sd = (a) => { const s = fin(a), m = mean(s); return s.length > 1 ? Math.sqrt(s.reduce((x, y) => x + (y - m) ** 2, 0) / (s.length - 1)) : NaN; };
  const mad = (a) => { const m = median(a); return 1.4826 * median(fin(a).map((x) => Math.abs(x - m))); };
  const quantile = (a, q) => { const s = fin(a).sort((x, y) => x - y); if (!s.length) return NaN; const p = (s.length - 1) * q, i = Math.floor(p); return s[i] + (s[Math.min(s.length - 1, i + 1)] - s[i]) * (p - i); };

  /** Robust z against a reference set. With few reference wells the MAD is often far too small by chance,
      so below 20 wells the larger of MAD and SD is used, widened by a small-sample factor. */
  function robustZ(values, ref) {
    const m = median(ref), n = fin(ref).length, s = Math.max(mad(ref) || 0, n < 20 ? (sd(ref) || 0) * (1 + 1.6 / Math.max(1, n - 1)) : 0, 0.02 * Math.abs(m), 1e-9);
    return { z: values.map((v) => (v - m) / s), center: m, spread: s };
  }
  const zPrime = (pos, neg) => (fin(pos).length < 3 || fin(neg).length < 3 ? NaN : 1 - (3 * (sd(pos) + sd(neg))) / Math.abs(mean(pos) - mean(neg)));

  function histMode(values, bins) { // mode of a smoothed histogram on log scale
    const v = fin(values).filter((x) => x > 0).map(Math.log2);
    if (v.length < 30) return NaN;
    const lo = quantile(v, 0.01), hi = quantile(v, 0.99), n = bins || 120, c = new Float64Array(n);
    for (const x of v) { const i = Math.floor(((x - lo) / (hi - lo || 1)) * n); if (i >= 0 && i < n) c[i]++; }
    let best = -1, at = 0;
    const s = c.map((_, i) => { let t = 0, k = 0; for (let j = -4; j <= 4; j++) if (c[i + j] !== undefined) { const g = Math.exp((-j * j) / 8); t += c[i + j] * g; k += g; } return t / k; });
    s.forEach((x, i) => { if (x > best) { best = x; at = i; } });
    return Math.pow(2, lo + ((at + 0.5) / n) * (hi - lo));
  }
  /** Approximate DNA-content phases from integrated nuclear stain. G1 is the lowest substantial peak. */
  function cellCycle(total, ref) {
    let g1 = histMode(ref);
    if (!Number.isFinite(g1)) return null;
    const near = (c) => ref.filter((x) => x > c * 0.85 && x < c * 1.18).length;
    if (near(g1 / 2) > 0.35 * near(g1)) g1 /= 2; // the tallest peak was G2
    const phase = (x) => { const r = x / g1; return !(r > 0) ? null : r < 0.75 ? 'subG1' : r < 1.25 ? 'G1' : r < 1.75 ? 'S' : r < 2.6 ? 'G2M' : 'over4N'; };
    return { g1, phase };
  }

  function nelderMead(f, x0, step, iter) {
    const n = x0.length;
    let S = [x0.slice()];
    for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += step[i]; S.push(x); }
    S = S.map((x) => ({ x, f: f(x) }));
    for (let k = 0; k < iter; k++) {
      S.sort((a, b) => a.f - b.f);
      if (Math.abs(S[n].f - S[0].f) < 1e-10 * (Math.abs(S[0].f) + 1e-12)) break;
      const c = x0.map((_, j) => { let s = 0; for (let i = 0; i < n; i++) s += S[i].x[j]; return s / n; });
      const at = (t) => { const x = c.map((v, j) => v + t * (S[n].x[j] - v)); return { x, f: f(x) }; };
      const r = at(-1);
      if (r.f < S[0].f) { const e = at(-2); S[n] = e.f < r.f ? e : r; }
      else if (r.f < S[n - 1].f) S[n] = r;
      else { const q = at(r.f < S[n].f ? -0.5 : 0.5); if (q.f < Math.min(r.f, S[n].f)) S[n] = q; else for (let i = 1; i <= n; i++) { const x = S[i].x.map((v, j) => S[0].x[j] + 0.5 * (v - S[0].x[j])); S[i] = { x, f: f(x) }; } }
    }
    S.sort((a, b) => a.f - b.f);
    return S[0];
  }
  const curve = (p, lx) => p[0] + (p[1] - p[0]) / (1 + Math.pow(10, (p[2] - lx) * p[3]));

  /** 4PL dose response. Refuses to report a potency the data cannot support. */
  function fit4PL(conc, y, boots) {
    const d = conc.map((c, i) => [Math.log10(c), y[i]]).filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1]));
    const lev = [...new Set(d.map((r) => r[0].toFixed(6)))].map(Number).sort((a, b) => a - b);
    if (lev.length < 5) return { ok: false, reason: 'fewer than 5 concentrations' };
    const lo = lev[0], hi = lev[lev.length - 1], ys = d.map((r) => r[1]), span = Math.max(...ys) - Math.min(...ys) || 1;
    const mAt = (l) => mean(d.filter((r) => Math.abs(r[0] - l) < 1e-5).map((r) => r[1]));
    const solve = (D) => {
      const sse = (p) => { let s = 0; for (const [x, v] of D) s += (v - curve(p, x)) ** 2; const pen = Math.max(0, p[3] - 5, 0.3 - p[3]) + Math.max(0, p[2] - hi - 2, lo - 2 - p[2]); return s * (1 + pen) + pen * span * span * 0.01; };
      let best = null;
      for (const e of [0.25, 0.5, 0.75]) { const r = nelderMead(sse, [mAt(lo), mAt(hi), lo + e * (hi - lo), 1.2], [span * 0.2, span * 0.2, 0.5, 0.4], 600); if (!best || r.f < best.f) best = r; }
      return best;
    };
    const b = solve(d), p = b.x, m = mean(ys);
    let sse = 0, sst = 0;
    for (const [x, v] of d) { sse += (v - curve(p, x)) ** 2; sst += (v - m) ** 2; }
    const n = d.length, r2 = 1 - sse / (sst || 1), F = (sst - sse) / 3 / (sse / Math.max(1, n - 4) || 1e-12), rmse = Math.sqrt(sse / Math.max(1, n - 4));
    const out = { ok: true, p, r2, ec50: Math.pow(10, p[2]), lo: Math.pow(10, lo), hi: Math.pow(10, hi), points: d.map(([x, v]) => [Math.pow(10, x), v]), n };
    if (r2 < 0.6 || F < 4 || Math.abs(p[1] - p[0]) < 2 * rmse) return Object.assign(out, { ok: false, reason: 'no clear dose response' });
    if (p[2] <= lo || p[2] >= hi) return Object.assign(out, { ok: false, reason: p[2] >= hi ? 'EC50 above the highest dose tested' : 'EC50 below the lowest dose tested' });
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), k = [], res = d.map(([x, v]) => v - curve(p, x));
    for (let i = 0; i < (boots === undefined ? 100 : boots); i++) k.push(solve(d.map(([x]) => [x, curve(p, x) + res[Math.floor(rnd() * n)] * Math.sqrt(n / Math.max(1, n - 4))])).x[2]);
    if (k.length) out.ci = [Math.pow(10, quantile(k, 0.025)), Math.pow(10, quantile(k, 0.975))];
    if (out.ci && (out.ci[1] / out.ci[0] > 10 || out.ci[0] < out.lo || out.ci[1] > out.hi)) return Object.assign(out, { ok: false, reason: 'the wells are too variable to place it' });
    return out;
  }

  /** PCA by power iteration on a small well x feature matrix. */
  function pca(M, k) {
    const n = M.length, d = n ? M[0].length : 0;
    if (n < 4 || d < 2) return null;
    const mu = M[0].map((_, j) => mean(M.map((r) => r[j]))), X = M.map((r) => r.map((v, j) => (Number.isFinite(v) ? v - mu[j] : 0)));
    let tot = 0; X.forEach((r) => r.forEach((v) => (tot += v * v)));
    const scores = X.map(() => []), loads = [], ev = [];
    for (let c = 0; c < Math.min(k, d, n - 1); c++) {
      let v = Array.from({ length: d }, (_, j) => Math.sin(j * 1.7 + c + 1));
      for (let it = 0; it < 200; it++) {
        const t = X.map((r) => r.reduce((s, x, j) => s + x * v[j], 0)), u = v.map((_, j) => X.reduce((s, r, i) => s + r[j] * t[i], 0)), l = Math.hypot(...u) || 1, nv = u.map((x) => x / l);
        const delta = Math.hypot(...nv.map((x, j) => x - v[j])); v = nv; if (delta < 1e-9) break;
      }
      const t = X.map((r) => r.reduce((s, x, j) => s + x * v[j], 0));
      X.forEach((r, i) => { for (let j = 0; j < d; j++) r[j] -= t[i] * v[j]; scores[i].push(t[i]); });
      loads.push(v); ev.push(t.reduce((s, x) => s + x * x, 0) / (tot || 1));
    }
    return { scores, loads, ev };
  }
  const corr = (a, b) => { const p = a.map((x, i) => [x, b[i]]).filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1])), ma = mean(p.map((r) => r[0])), mb = mean(p.map((r) => r[1])); let s = 0, u = 0, v = 0; for (const [x, y] of p) { s += (x - ma) * (y - mb); u += (x - ma) ** 2; v += (y - mb) ** 2; } return s / Math.sqrt(u * v || NaN); };

  HCI.stats = { median, mean, sd, mad, quantile, robustZ, zPrime, histMode, cellCycle, fit4PL, curve, pca, corr, fin };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
