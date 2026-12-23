/* Single-cell population analysis: gating against controls, whether a drug moves every cell or a subset,
   cell-cycle phases from real markers, and drug-combination synergy. All of it works on numbers the
   measurement step already produced, so nothing here re-reads an image. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const S = () => HCI.stats;

  /** Gate level that leaves `tail` of control cells outside, on the side the samples moved to. */
  function gate(control, sample, tail) {
    const C = S().fin(control), W = S().fin(sample); if (C.length < 150 || W.length < 25) return null;
    const t = tail === undefined ? 0.01 : tail, up = S().median(W) >= S().median(C);
    const level = S().quantile(C, up ? 1 - t : t), spread = Math.max(S().mad(C) || 0, 1e-12);
    return { level, up, tail: t, spread, center: S().median(C) };
  }
  const share = (values, g) => { const v = S().fin(values); return v.length ? v.filter((x) => (g.up ? x > g.level : x < g.level)).length / v.length : NaN; };

  /**
   * Does the whole population move, or only part of it? Compares the well's quantiles with the controls'.
   * A uniform shift moves the quiet cells as much as the loud ones; a subset response moves only one end.
   */
  /**
   * Did every cell move, or only some of them? Measures how far the top of the distribution moved, asks how many
   * cells would have passed the gate if EVERY cell had moved that far, and compares that with how many actually did.
   * The shortfall is the share of the population the drug left alone.
   */
  function population(values, control, g) {
    let v = S().fin(values), c = S().fin(control); if (v.length < 25 || c.length < 150) return null;
    let lvl = g.level;
    // Fluorescence responds by a factor, not by a fixed amount, so work on a log scale where that is a parallel shift
    if (Math.min(...v) > 0 && Math.min(...c) > 0 && lvl > 0) { v = v.map(Math.log); c = c.map(Math.log); lvl = Math.log(lvl); }
    const sgn = g.up ? 1 : -1, past = (a) => a.filter((x) => sgn * x > sgn * lvl).length / a.length;
    const top = sgn * (S().quantile(v, 0.9) - S().quantile(c, 0.9)), resp = past(v), pred = past(c.map((x) => x + sgn * top));
    const out = { responders: resp, topShift: top / Math.max(S().mad(c) || 0, 1e-9), ifAll: pred, moved: NaN, uniformity: NaN, kind: 'none' };
    if (out.topShift < 1) return out; // under one robust standard deviation: nothing worth splitting
    if (pred < g.tail + 0.25) { out.kind = 'weak'; return out; } // too small a shift to tell a subset from everyone
    out.moved = Math.max(0, Math.min(1, (resp - g.tail) / (pred - g.tail)));
    out.uniformity = out.moved;
    out.kind = out.moved > 0.85 ? 'uniform' : out.moved > 0.8 ? 'mixed' : 'subset';
    out.spared = 1 - out.moved;
    return out;
  }

  /**
   * Threshold between a negative and a positive population, for a marker that is simply on or off.
   * Works from the negative population's own width, so it copes with EdU (a third of cells positive)
   * and with phospho-histone H3 (a fiftieth), where a control-percentile gate would fail.
   */
  function markerGate(values) {
    const v = S().fin(values).filter((x) => x > 0).map(Math.log);
    if (v.length < 150) return null;
    const med = S().median(v), low = v.filter((x) => x <= med), sd = 1.4826 * S().median(low.map((x) => Math.abs(x - med))) || 0;
    if (!(sd > 0)) return null;
    let t = med + 5 * sd;
    const H = HCI.vision.histogram(Float32Array.from(v), 256), o = HCI.vision.THRESH.otsu(H);
    if (o > t && o < S().quantile(v, 0.995)) t = (t + o) / 2; // a wide gap: sit in the middle of it
    const pos = v.filter((x) => x > t).length / v.length;
    if (pos > 0.85 || pos < 0.0005) return null;
    return { level: Math.exp(t), up: true, tail: NaN, spread: sd, center: Math.exp(med), positive: pos };
  }

  // ---------------------------------------------------------------- cell cycle from markers
  const CYCLE = [
    ['edu', /\bedu\b|brdu|click.?it|s.?phase/i, 'S phase'],
    ['ph3', /ph{0,2}3\b|phospho.?h(istone)?.?3|hh?3[sp]10|mitotic|mpm2/i, 'mitosis'],
    ['cyclinb', /cyclin.?b/i, 'G2/M'],
    ['ki67', /ki.?67|mki67/i, 'proliferation']
  ];
  const cycleMarkers = (channels, label) => { const o = {}; for (const [id, re, what] of CYCLE) { const c = channels.find((x) => re.test(label(x))); if (c && !Object.values(o).some((v) => v.channel === c)) o[id] = { channel: c, what }; } return o; };

  /**
   * Phase of one cell. dna is integrated nuclear stain divided by the G1 peak; marks are true/false.
   * Marker evidence wins over DNA content, which is why this beats DNA alone.
   */
  function phase(dna, m) {
    if (!(dna > 0)) return null;
    if (dna < 0.75) return 'subG1';
    if (m.ph3) return dna > 1.4 ? 'M' : 'M'; // condensed mitotic chromatin often measures below 4N
    if (m.edu) return 'S';
    if (dna > 2.6) return 'over4N';
    if (dna > 1.75) return m.edu === false ? 'G2' : 'G2';
    if (dna > 1.25) return m.edu === false ? 'S_arrest' : 'S';
    return 'G1';
  }
  const PHASES = [['subG1', 'Sub-G1'], ['G1', 'G1'], ['S', 'S phase'], ['S_arrest', 'S-phase DNA, no EdU'], ['G2', 'G2'], ['M', 'Mitosis'], ['over4N', 'Over 4N']];

  // ---------------------------------------------------------------- combinations
  const inverse4PL = (p, y) => { const span = p[1] - p[0], from = y - p[0]; if (!(span !== 0) || from / span <= 0 || from / span >= 1) return NaN; return p[2] - Math.log10(span / from - 1) / p[3]; };

  /**
   * Bliss and highest-single-agent excess for every combination well, plus a Loewe combination index
   * where both single agents gave a usable curve. effect() must return 0 for no effect and 1 for the most.
   */
  function synergy(cells, fit) {
    const single = { a: new Map(), b: new Map() }, out = [];
    for (const c of cells) { if (c.a > 0 && !(c.b > 0)) single.a.set(c.a, c.e); if (c.b > 0 && !(c.a > 0)) single.b.set(c.b, c.e); }
    const near = (m, x) => { let best = NaN, d = Infinity; for (const [k, v] of m) { const q = Math.abs(Math.log(k / x)); if (q < d && q < 0.2) { d = q; best = v; } } return best; };
    for (const c of cells) {
      if (!(c.a > 0 && c.b > 0)) continue;
      const ea = near(single.a, c.a), eb = near(single.b, c.b); if (!Number.isFinite(ea) || !Number.isFinite(eb)) continue;
      const bliss = c.e - (ea + eb - ea * eb), hsa = c.e - Math.max(ea, eb);
      let ci = NaN;
      if (fit && fit.a && fit.b && c.e > 0.05 && c.e < 0.95) { const A = Math.pow(10, inverse4PL(fit.a, fit.at(c.e))), B = Math.pow(10, inverse4PL(fit.b, fit.at(c.e))); if (A > 0 && B > 0) ci = c.a / A + c.b / B; }
      out.push({ a: c.a, b: c.b, e: c.e, ea, eb, bliss, hsa, ci, well: c.well });
    }
    const w = out.filter((r) => Number.isFinite(r.bliss)), ciV = S().fin(out.map((r) => r.ci)), mb = S().mean(w.map((r) => r.bliss)), se = (S().sd(w.map((r) => r.bliss)) || 0) / Math.sqrt(Math.max(1, w.length));
    return { cells: out, meanBliss: mb, se, clear: w.length >= 6 && Math.abs(mb) > 0.05 && Math.abs(mb) > 2 * se, maxBliss: w.length ? Math.max(...w.map((r) => r.bliss)) : NaN, meanHSA: S().mean(w.map((r) => r.hsa)), ci: ciV.length ? S().median(ciV) : NaN, n: w.length };
  }
  HCI.single = { gate, markerGate, share, population, cycleMarkers, phase, PHASES, synergy, inverse4PL, CYCLE };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
