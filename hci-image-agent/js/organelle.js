/* Organelle networks: mitochondria and other thin, branched structures, plus overlap between two organelles. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision;

  /** Separable grey opening: erode then dilate with a square. Used to pull fine texture out of a smooth background. */
  function open(img, w, h, r) {
    const pass = (src, dst, W, H, fn) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = src[y * W + x]; for (let i = -r; i <= r; i++) { const q = x + i; if (q >= 0 && q < W) v = fn(v, src[y * W + q]); } dst[x * H + y] = v; } };
    const a = new Float32Array(img.length), b = new Float32Array(img.length), lo = Math.min, hi = Math.max;
    pass(img, a, w, h, lo); pass(a, b, h, w, lo); pass(b, a, w, h, hi); pass(a, b, h, w, hi);
    return b;
  }

  /** Zhang-Suen thinning: reduces a mask to a one-pixel-wide skeleton, so branches can be counted. */
  function skeleton(mask, w, h) {
    const m = Uint8Array.from(mask), nb = (p) => [p - w, p - w + 1, p + 1, p + w + 1, p + w, p + w - 1, p - 1, p - w - 1].map((q) => m[q]);
    for (let pass = 0, changed = true; changed && pass < 60; pass++) {
      changed = false;
      for (const step of [0, 1]) {
        const kill = [];
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
          const p = y * w + x; if (!m[p]) continue;
          const n = nb(p), b = n.reduce((s, v) => s + v, 0); if (b < 2 || b > 6) continue;
          let a = 0; for (let i = 0; i < 8; i++) if (!n[i] && n[(i + 1) % 8]) a++;
          if (a !== 1) continue;
          const [N, NE, E, SE, Sh, SW, Wst] = n;
          if (step === 0 ? N * E * Sh === 0 && E * Sh * Wst === 0 : N * E * Wst === 0 && N * Sh * Wst === 0) kill.push(p);
        }
        for (const p of kill) m[p] = 0;
        if (kill.length) changed = true;
      }
    }
    return m;
  }

  /** Thin bright structures, flattened against their local surroundings and thresholded in units of noise. */
  function mask(img, w, h, scale, k, noise) {
    const s = V().gauss(img, w, h, Math.max(0.6, scale * 0.5)), bg = V().gauss(img, w, h, scale * 3), out = new Uint8Array(img.length), t = k * Math.max(noise, 1e-6);
    for (let i = 0; i < img.length; i++) out[i] = s[i] - bg[i] > t ? 1 : 0;
    return out;
  }

  /**
   * Per-cell network shape. cell is the label image on the same grid.
   * Returns area, object count, skeleton length, branch points and the fragmentation these imply.
   */
  function network(m, cell, w, h, n) {
    const sk = skeleton(m, w, h), { lab } = V().label(m, w, h), area = new Float64Array(n + 1), len = new Float64Array(n + 1), br = new Float64Array(n + 1), ends = new Float64Array(n + 1), seen = new Map();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x, c = cell[p]; if (!c) continue;
      if (m[p]) { area[c]++; const l = lab[p]; if (l) { const key = c * 1e6 + l; if (!seen.has(key)) seen.set(key, 1); } }
      if (sk[p]) { len[c]++; let d = 0; for (const q of [p - w, p - w + 1, p + 1, p + w + 1, p + w, p + w - 1, p - 1, p - w - 1]) d += sk[q] ? 1 : 0; if (d > 2) br[c]++; else if (d === 1) ends[c]++; }
    }
    const count = new Float64Array(n + 1); for (const key of seen.keys()) count[Math.floor(key / 1e6)]++;
    return { sk, objMask: m, area, len, br, ends, count };
  }

  /** Share of A that sits inside B, per cell: how much of one organelle is in the other. */
  function overlap(a, b, cell, n) {
    const inA = new Float64Array(n + 1), both = new Float64Array(n + 1);
    for (let i = 0; i < a.length; i++) { const c = cell[i]; if (!c || !a[i]) continue; inA[c]++; if (b[i]) both[c]++; }
    return { inA, both };
  }
  HCI.organelle = { open, skeleton, mask, network, overlap };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
