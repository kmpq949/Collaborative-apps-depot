/* Following objects between time points: links, divisions and disappearances. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const V = () => HCI.vision, col = (r, k) => r.data[r.cols.indexOf(k)];

  /** Best mutual match between two frames, after removing a common stage shift. Returns, for each object in b, its index in a. */
  function link(a, b, opts) {
    const o = Object.assign({ reach: 1.5, grow: 0.7 }, opts), ax = col(a, 'x'), ay = col(a, 'y'), aa = col(a, 'nuc_area'), bx = col(b, 'x'), by = col(b, 'y'), ba = col(b, 'nuc_area'), out = new Int32Array(b.n).fill(-1);
    if (!a.n || !b.n) return out;
    const near = []; for (let j = 0; j < b.n; j++) { let m = Infinity, k = 0; for (let i = 0; i < a.n; i++) { const d = Math.hypot(ax[i] - bx[j], ay[i] - by[j]); if (d < m) { m = d; k = i; } } near.push([bx[j] - ax[k], by[j] - ay[k]]); }
    const sx = V().median(near.map((v) => v[0])), sy = V().median(near.map((v) => v[1]));
    // How far do objects actually move between these two frames? Allow a few times that, as well as a share of their size.
    const jump = V().median(near.map((v) => Math.hypot(v[0] - sx, v[1] - sy))) || 0, rad = V().median(Array.from(ba, (v) => Math.sqrt(v / Math.PI))) || 1, allow = Math.max(o.reach * rad, 4 * jump);
    const cost = (i, j) => { const ra = Math.sqrt(aa[i] / Math.PI), rb = Math.sqrt(ba[j] / Math.PI), d = Math.hypot(ax[i] + sx - bx[j], ay[i] + sy - by[j]), g = Math.abs(Math.log(rb / ra)); return d < allow && g < o.grow ? d / allow + g : Infinity; };
    const bestA = new Int32Array(a.n).fill(-1), bestB = new Int32Array(b.n).fill(-1), ca = new Float64Array(a.n).fill(Infinity), cb = new Float64Array(b.n).fill(Infinity);
    for (let i = 0; i < a.n; i++) for (let j = 0; j < b.n; j++) { const c = cost(i, j); if (c < ca[i]) { ca[i] = c; bestA[i] = j; } if (c < cb[j]) { cb[j] = c; bestB[j] = i; } }
    for (let j = 0; j < b.n; j++) if (bestB[j] >= 0 && bestA[bestB[j]] === j) out[j] = bestB[j];
    return Object.assign(out, { shift: [sx, sy], second: (i, taken) => { let best = -1, bc = Infinity; for (let j = 0; j < b.n; j++) { if (taken[j]) continue; const c = cost(i, j); if (c < bc) { bc = c; best = j; } } return best; } });
  }

  /**
   * Follow objects across frames, bridging up to `gap` missed frames.
   * A division is one object becoming two nearby, each about half the size. A disappearance is a track that ends early:
   * with `shrink`/`bright` set, one whose nucleus had shrunk or condensed by then is called a death rather than a cell
   * that simply left the field.
   */
  function follow(res, opts) {
    const o = Object.assign({ gap: 2, divide: true, shrink: 0.62, bright: 1.3, segCol: '', edge: null }, opts), a0 = col(res[0], 'nuc_area');
    const bright = (r, i) => { const j = r.cols.indexOf(o.segCol); return j < 0 ? NaN : r.data[j][i]; };
    const live = Array.from({ length: res[0].n }, (_, i) => ({ id: i, seen: 0, x: col(res[0], 'x')[i], y: col(res[0], 'y')[i], a: a0[i], a0: a0[i], i0: bright(res[0], i), b: bright(res[0], i), out: o.edge ? o.edge(res[0], i) : false, born: 0, root: i }));
    let next = res[0].n; const frames = [], events = { divisions: [], lost: [], deaths: [] }, start = res[0].n;
    for (let t = 0; t < res.length; t++) {
      const r = res[t], id = new Int32Array(r.n).fill(-1), root = new Int32Array(r.n).fill(-1), x = col(r, 'x'), y = col(r, 'y'), a = col(r, 'nuc_area');
      if (!t) { for (let i = 0; i < r.n; i++) { id[i] = i; root[i] = i; } }
      else {
        const L = live.filter((v) => t - v.seen <= o.gap + 1), prev = { n: L.length, cols: ['x', 'y', 'nuc_area'], data: [L.map((v) => v.x), L.map((v) => v.y), L.map((v) => v.a)] }, m = link(prev, r, o);
        const taken = new Uint8Array(r.n);
        m.forEach((k, j) => { if (k >= 0) { id[j] = L[k].id; root[j] = L[k].root; taken[j] = 1; } });
        if (o.divide) for (let k = 0; k < L.length; k++) {
          const first = m.findIndex((v) => v === k); if (first < 0 || L[k].seen !== t - 1) continue; // only split something seen in the previous frame
          const j2 = m.second(k, taken); if (j2 < 0) continue;
          const sum = a[first] + a[j2], ok = Math.abs(Math.log(sum / L[k].a)) < 0.5 && a[first] > 0.3 * sum && a[j2] > 0.3 * sum && Math.hypot(x[first] - x[j2], y[first] - y[j2]) < 3.2 * Math.sqrt(sum / Math.PI);
          if (!ok) continue;
          taken[j2] = 1; id[j2] = next; root[j2] = L[k].root; live.push({ id: next++, seen: t, x: x[j2], y: y[j2], a: a[j2], a0: a[j2], i0: bright(r, j2), b: bright(r, j2), out: o.edge ? o.edge(r, j2) : false, born: t, root: L[k].root });
          events.divisions.push({ t, parent: L[k].id });
        }
        for (let j = 0; j < r.n; j++) { if (id[j] >= 0) { const v = live.find((q) => q.id === id[j]); Object.assign(v, { seen: t, x: x[j], y: y[j], a: a[j], b: bright(r, j), out: o.edge ? o.edge(r, j) : false }); } else { id[j] = next; root[j] = next; live.push({ id: next++, seen: t, x: x[j], y: y[j], a: a[j], a0: a[j], i0: bright(r, j), b: bright(r, j), out: o.edge ? o.edge(r, j) : false, born: t, root: next - 1 }); } }
      }
      frames.push({ id, root });
    }
    const last = res.length - 1;
    for (const v of live) {
      if (v.seen >= last) continue;
      const shrunk = v.a0 > 0 && v.a < o.shrink * v.a0, hot = Number.isFinite(v.i0) && v.i0 > 0 && v.b > o.bright * v.i0;
      if (!v.out && (shrunk || hot)) events.deaths.push({ id: v.id, at: v.seen, why: shrunk ? 'shrank' : 'condensed' });
      else if (v.born === 0) events.lost.push({ id: v.id, at: v.seen });
    }
    const kept = new Set(Array.from(frames[last].root).filter((r) => r < start)).size;
    return { frames, events, start, kept, tracks: next, survival: start ? kept / start : NaN, divisionRate: start ? events.divisions.length / start : NaN, deathRate: start ? events.deaths.length / start : NaN };
  }
  HCI.track = { link, follow, col };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
