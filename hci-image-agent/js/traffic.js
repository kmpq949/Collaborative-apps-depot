/* Where a labelled molecule sits inside the cell, and how that changes with time.
   Surface, internal vesicles, and the share of those that have reached a second compartment such as a lysosome. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision;

  /**
   * Split a cargo channel into surface and internal signal, using the membrane loop when there is one
   * and a thin band at the cell edge when there is not. Vesicles are the bright spots inside.
   */
  function compartments(cargo, cell, nuc, rim, w, h, n, sigma, spotT, partner, band, crisp) {
    const surf = new Float64Array(n + 1), sn = new Float64Array(n + 1), inner = new Float64Array(n + 1), inn = new Float64Array(n + 1);
    const edge = rim || null, bw = band || 1.5;
    for (let i = 0; i < cargo.length; i++) {
      const l = cell[i]; if (!l) continue;
      const atEdge = edge ? edge[i] <= bw : false;
      if (atEdge) { surf[l] += cargo[i]; sn[l]++; } else if (!nuc[i]) { inner[l] += cargo[i]; inn[l]++; }
    }
    const src = crisp || cargo, dog = V().gauss(src, w, h, sigma), wide = V().gauss(src, w, h, sigma * 2.2); // vesicles from the deconvolved image when there is one, brightness always from the original
    for (let i = 0; i < dog.length; i++) dog[i] -= wide[i];
    const mask = new Uint8Array(cargo.length);
    for (let i = 0; i < mask.length; i++) mask[i] = cell[i] && !(edge && edge[i] <= bw) ? 1 : 0;
    const peaks = V().peaks(dog, mask, w, h, Math.max(1.5, 1.5 * sigma), spotT);
    const ves = new Float64Array(n + 1), vesIn = new Float64Array(n + 1), amp = new Float64Array(n + 1);
    for (const p of peaks) { const l = cell[p]; if (!l) continue; ves[l]++; amp[l] += dog[p]; if (partner && partner[p]) vesIn[l]++; }
    return { surf, sn, inner, inn, ves, vesIn, amp, peaks };
  }

  /** Internal share against time, fitted as a rise to a plateau. Returns the half-time in the time unit given. */
  function kinetics(points) {
    const p = points.filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1])).sort((a, b) => a[0] - b[0]);
    if (p.length < 4) return { ok: false, reason: 'needs at least 4 time points' };
    const S = HCI.stats, y = p.map((q) => q[1]), top = Math.max(...y), base = y[0];
    if (!(top > base + 1e-9)) return { ok: false, reason: 'no rise over time' };
    let best = null;
    for (const plateau of [top, top * 1.1, top * 1.3]) {
      const lin = p.filter((q) => plateau - q[1] > 1e-9 && q[1] >= base).map((q) => [q[0] - p[0][0], Math.log((plateau - base) / (plateau - q[1]))]);
      if (lin.length < 3) continue;
      let sx = 0, sy = 0, sxy = 0, sxx = 0; for (const [x, v] of lin) { sx += x; sy += v; sxy += x * v; sxx += x * x; }
      const k = (lin.length * sxy - sx * sy) / (lin.length * sxx - sx * sx || 1e-9);
      if (!(k > 0)) continue;
      const pred = (x) => plateau - (plateau - base) * Math.exp(-k * x), ss = p.reduce((s, q) => s + (q[1] - pred(q[0] - p[0][0])) ** 2, 0), tot = p.reduce((s, q) => s + (q[1] - S.mean(y)) ** 2, 0);
      const r2 = 1 - ss / (tot || 1);
      if (!best || r2 > best.r2) best = { ok: true, halfTime: Math.log(2) / k, rate: k, plateau, base, r2 };
    }
    return best && best.r2 > 0.6 ? best : { ok: false, reason: 'the time course does not follow a simple rise to a plateau' };
  }
  HCI.traffic = { compartments, kinetics };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
