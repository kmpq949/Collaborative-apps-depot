/* Retrospective uneven-illumination correction. Uses the brightness of individual nuclei against their position, relative to
   their own field, so it does not matter where cells happen to sit or how many there are. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {}), N = 16;
  const basis = (x, y) => [1, x, y, x * x, x * y, y * y], at = (c, x, y) => basis(x, y).reduce((s, v, i) => s + v * c[i], 0);
  function solve(A, b) { // Gaussian elimination with pivoting
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } }
    return M.map((r, i) => r[n] / r[i]);
  }
  const grid = (c) => { const o = []; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) o.push(at(c, ((i + 0.5) / N) * 2 - 1, ((j + 0.5) / N) * 2 - 1)); return o; };
  /** Robust quadratic surface through [x, y, relative brightness] points, scaled to mean 1. */
  function surface(pts) {
    let c = null;
    for (let it = 0; it < 6; it++) {
      const res = c ? pts.map(([x, y, v]) => v - at(c, x, y)) : null, s = res ? Math.max(1e-6, HCI.stats.mad(res)) * 1.5 : 0, A = Array.from({ length: 6 }, () => new Array(6).fill(0)), b = new Array(6).fill(0);
      pts.forEach(([x, y, v], i) => { const w = res ? Math.min(1, s / Math.max(1e-9, Math.abs(res[i]))) : 1, f = basis(x, y); for (let a = 0; a < 6; a++) { b[a] += w * f[a] * v; for (let k = 0; k < 6; k++) A[a][k] += w * f[a] * f[k]; } });
      c = solve(A, b);
    }
    const m = HCI.stats.mean(grid(c)); return c.map((v) => v / m);
  }
  /** fields: list of point lists, one per field. Accept only a pattern that two separate halves of the fields agree on. */
  function fit(fields) {
    const all = fields.flat(); if (fields.length < 12 || all.length < 300) return { ok: false, reason: 'needs at least 12 fields and 300 cells' };
    const c = surface(all), g = grid(c), a = grid(surface(fields.filter((_, i) => i % 2 === 0).flat())), b = grid(surface(fields.filter((_, i) => i % 2).flat())), range = Math.max(...g) - Math.min(...g), gap = Math.sqrt(HCI.stats.mean(a.map((v, i) => (v - b[i]) ** 2)));
    return { ok: range > 0.06 && gap < 0.25 * range && Math.min(...g) > 0.3, coef: c, range, gap, reason: range <= 0.06 ? 'already even' : 'no pattern that two halves of the plate agree on' };
  }
  function apply(img, w, h, c, off) {
    for (let y = 0; y < h; y++) { const v = ((y + 0.5) / h) * 2 - 1; for (let x = 0; x < w; x++) { const u = ((x + 0.5) / w) * 2 - 1, g = c[0] + c[1] * u + c[2] * v + c[3] * u * u + c[4] * u * v + c[5] * v * v, i = y * w + x; img[i] = (img[i] - off) / g + off; } }
    return img;
  }
  HCI.illum = { fit, apply, grid };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
