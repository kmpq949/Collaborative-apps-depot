/**
 * PathwayForge — Deterministic layout engine.
 *
 * Pathways: compartments are stacked top → bottom (extracellular, membrane,
 * cytoplasm, ER, mitochondrion, nucleus). Inside each compartment, components
 * are layered by signalling depth (longest path from the inputs) and ordered
 * left → right by a barycentre heuristic so that cascades run as straight as
 * possible. Workflows flow left → right and wrap into rows.
 *
 * The same spec always yields the same coordinates (no randomness), and any
 * node with explicit x/y keeps that position (manual fine-tuning by drag).
 */
(function (root) {
  'use strict';

  const Spec =
    typeof module !== 'undefined' && module.exports ? require('./spec.js') : root.PathwayForge.Spec;

  const DEFAULTS = {
    fontSize: 13,
    nodeH: 30,
    hGap: 26,
    rowGap: 46,
    bandPad: 22,
    margin: 24,
    labelGutter: 92, // left gutter for compartment names
    membraneH: 64,
    minWidth: 680,
    workflowPerRow: 4,
  };

  function textWidth(str, fs) {
    // Approximate Arial/Helvetica advance widths (deterministic, no DOM needed).
    let w = 0;
    for (const ch of String(str)) {
      if ('il.,:;|!\'ʹ'.includes(ch)) w += 0.28;
      else if ('fjrtI()[]-/ '.includes(ch)) w += 0.36;
      else if ('mwMW'.includes(ch)) w += 0.86;
      else if (/[A-Z0-9αβγδκ]/.test(ch)) w += 0.66;
      else w += 0.55;
    }
    return w * fs;
  }

  function nodeSize(n, o) {
    const tw = textWidth(n.label, o.fontSize);
    switch (n.type) {
      case 'ligand':
      case 'molecule':
        return { w: Math.max(44, tw + 22), h: o.nodeH - 2 };
      case 'receptor':
        return { w: Math.max(56, tw + 22), h: o.membraneH - 8 };
      case 'gene':
        return { w: Math.max(70, tw + 34), h: o.nodeH };
      case 'drug':
        return { w: Math.max(60, tw + 26), h: o.nodeH - 4 };
      case 'process':
        return { w: Math.max(90, tw + 28), h: o.nodeH + 4 };
      case 'step':
      case 'sample':
      case 'instrument':
      case 'data':
        return { w: Math.max(132, tw + 44), h: o.nodeH + 22 };
      default:
        return { w: Math.max(58, tw + 22), h: o.nodeH };
    }
  }

  /** Longest-path layering on the DAG obtained by dropping DFS back-edges. */
  function computeRanks(nodes, edges) {
    const ids = nodes.map((n) => n.id);
    const idSet = new Set(ids);
    const directed = edges.filter((e) => idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target);
    const adj = new Map(ids.map((id) => [id, []]));
    for (const e of directed) adj.get(e.source).push(e.target);
    const state = new Map();
    const back = new Set();
    function dfs(u) {
      state.set(u, 1);
      for (const v of adj.get(u)) {
        if (state.get(v) === 1) back.add(u + '>' + v);
        else if (!state.get(v)) dfs(v);
      }
      state.set(u, 2);
    }
    for (const id of ids) if (!state.get(id)) dfs(id);
    const dag = directed.filter((e) => !back.has(e.source + '>' + e.target));
    const indeg = new Map(ids.map((id) => [id, 0]));
    for (const e of dag) indeg.set(e.target, indeg.get(e.target) + 1);
    const rank = new Map(ids.map((id) => [id, 0]));
    const queue = ids.filter((id) => indeg.get(id) === 0);
    const topo = [];
    while (queue.length) {
      const u = queue.shift();
      topo.push(u);
      for (const e of dag)
        if (e.source === u) {
          rank.set(e.target, Math.max(rank.get(e.target), rank.get(u) + (e.type === 'binding' ? 0 : 1)));
          indeg.set(e.target, indeg.get(e.target) - 1);
          if (indeg.get(e.target) === 0) queue.push(e.target);
        }
    }
    // Pull pure sources (drugs, inhibitors such as PTEN) next to their first target.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const incoming = new Map(ids.map((id) => [id, 0]));
    for (const e of directed) incoming.set(e.target, incoming.get(e.target) + 1);
    for (const id of ids) {
      if (incoming.get(id) > 0) continue;
      const outs = dag.filter((e) => e.source === id);
      if (!outs.length) continue;
      const minT = Math.min(...outs.map((e) => rank.get(e.target)));
      const n = byId.get(id);
      const sameRow = n.type === 'drug' || outs.every((e) => e.type === 'inhibition' || e.type === 'binding');
      rank.set(id, Math.max(0, sameRow ? minT : minT - 1));
    }
    return { rank, backEdges: back };
  }

  function placeRow(row, desired, sizes, gap, minX) {
    // Keep barycentre order, then resolve overlaps with a left-to-right sweep
    // followed by recentring on the mean desired position.
    const items = row.map((id) => ({ id, d: desired.get(id), w: sizes.get(id).w }));
    items.sort((a, b) => a.d - b.d);
    let cursor = -Infinity;
    for (const it of items) {
      const left = Math.max(it.d - it.w / 2, cursor + gap);
      it.x = left + it.w / 2;
      cursor = left + it.w;
    }
    const meanD = items.reduce((s, it) => s + it.d, 0) / items.length;
    const meanX = items.reduce((s, it) => s + it.x, 0) / items.length;
    let shift = meanD - meanX;
    const leftmost = items[0].x - items[0].w / 2 + shift;
    if (leftmost < minX) shift += minX - leftmost;
    const res = new Map();
    for (const it of items) res.set(it.id, it.x + shift);
    return { pos: res, order: items.map((i) => i.id) };
  }

  function layoutPathway(s, o) {
    const sizes = new Map(s.nodes.map((n) => [n.id, nodeSize(n, o)]));
    const { rank, backEdges } = computeRanks(s.nodes, s.edges);
    // Organelles (ER, mitochondrion) are drawn as regions *inside* the cytoplasm,
    // in a dedicated lane on the right, so cascades never have to flow back up.
    const ORGANELLES = ['er', 'mitochondrion'];
    const rowComp = (c) => (ORGANELLES.includes(c) ? 'cytoplasm' : c);
    const COMP = Spec.COMPARTMENTS;
    const comps = [...new Set((s.compartments.length ? s.compartments : ['cytoplasm']).map(rowComp))].sort(
      (a, b) => COMP[a].order - COMP[b].order
    );

    // Rows per compartment
    const rows = []; // {comp, ids[]}
    const rowOf = new Map();
    for (const c of comps) {
      const inC = s.nodes.filter((n) => rowComp(n.compartment) === c);
      if (c === 'membrane') {
        const r = { comp: c, ids: inC.map((n) => n.id) };
        rows.push(r);
        inC.forEach((n) => rowOf.set(n.id, rows.length - 1));
        continue;
      }
      const ranks = [...new Set(inC.map((n) => rank.get(n.id)))].sort((a, b) => a - b);
      if (!ranks.length) {
        rows.push({ comp: c, ids: [] });
        continue;
      }
      for (const rk of ranks) {
        rows.push({ comp: c, ids: inC.filter((n) => rank.get(n.id) === rk).map((n) => n.id) });
        inC.filter((n) => rank.get(n.id) === rk).forEach((n) => rowOf.set(n.id, rows.length - 1));
      }
    }

    // Neighbour lists
    const nbr = new Map(s.nodes.map((n) => [n.id, []]));
    for (const e of s.edges)
      if (nbr.has(e.source) && nbr.has(e.target) && e.source !== e.target) {
        nbr.get(e.source).push(e.target);
        nbr.get(e.target).push(e.source);
      }

    // "Side" nodes (drugs, pure inhibitors with one target) sit beside their target.
    const side = new Set(
      s.nodes
        .filter((n) => {
          const outs = s.edges.filter((e) => e.source === n.id);
          const ins = s.edges.filter((e) => e.target === n.id);
          return !ins.length && outs.length === 1 && (n.type === 'drug' || outs[0].type === 'inhibition');
        })
        .map((n) => n.id)
    );

    // Initial x: even spread, in declaration order.
    const x = new Map();
    const maxRowW = Math.max(
      o.minWidth - o.labelGutter - 2 * o.margin,
      ...rows.map((r) => r.ids.reduce((a, id) => a + sizes.get(id).w + o.hGap, 0))
    );
    const center = o.labelGutter + o.margin + maxRowW / 2;
    for (const r of rows) {
      const total = r.ids.reduce((a, id) => a + sizes.get(id).w + o.hGap, -o.hGap);
      let cx = center - total / 2;
      for (const id of r.ids) {
        x.set(id, cx + sizes.get(id).w / 2);
        cx += sizes.get(id).w + o.hGap;
      }
    }
    // Barycentre sweeps (down, up) — deterministic.
    const minX = o.labelGutter + o.margin;
    for (let iter = 0; iter < 8; iter++) {
      const seq = iter % 2 === 0 ? rows.map((_, i) => i) : rows.map((_, i) => rows.length - 1 - i);
      for (const ri of seq) {
        const r = rows[ri];
        if (!r.ids.length) continue;
        const desired = new Map();
        for (const id of r.ids) {
          if (side.has(id)) {
            const t = nbr.get(id)[0];
            desired.set(id, x.get(t) + sizes.get(t).w / 2 + sizes.get(id).w / 2 + o.hGap + 4);
            continue;
          }
          const ns = nbr.get(id).filter((v) => rowOf.get(v) !== ri && !side.has(v));
          desired.set(id, ns.length ? ns.reduce((a, v) => a + x.get(v), 0) / ns.length : x.get(id));
        }
        const placed = placeRow(r.ids, desired, sizes, o.hGap, minX);
        r.ids = placed.order;
        for (const [id, px] of placed.pos) x.set(id, px);
      }
    }

    // Vertical placement
    const bands = [];
    let y = o.margin;
    const y0 = new Map();
    for (const c of comps) {
      const rIdx = rows.map((r, i) => (r.comp === c ? i : -1)).filter((i) => i >= 0);
      let h;
      const top = y;
      if (c === 'membrane') {
        h = o.membraneH;
        for (const ri of rIdx) for (const id of rows[ri].ids) y0.set(id, top + h / 2);
      } else {
        const rowHeights = rIdx.map((ri) => Math.max(o.nodeH, ...rows[ri].ids.map((id) => sizes.get(id).h)));
        h = o.bandPad * 2 + rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, rowHeights.length - 1) * o.rowGap;
        if (!rowHeights.length) h = o.bandPad * 2 + o.nodeH;
        let ry = top + o.bandPad;
        rIdx.forEach((ri, k) => {
          for (const id of rows[ri].ids) y0.set(id, ry + rowHeights[k] / 2);
          ry += rowHeights[k] + o.rowGap;
        });
      }
      bands.push({ comp: c, y: top, h });
      y += h + (c === 'membrane' || comps[comps.indexOf(c) + 1] === 'membrane' ? 0 : 10);
    }

    // Organelle lanes: move organelle nodes to the right of all cytoplasmic nodes.
    const organelles = [];
    let laneX = 0;
    for (const n of s.nodes)
      if (rowComp(n.compartment) === 'cytoplasm' && !ORGANELLES.includes(n.compartment))
        laneX = Math.max(laneX, x.get(n.id) + sizes.get(n.id).w / 2);
    for (const org of ORGANELLES) {
      const members = s.nodes.filter((n) => n.compartment === org);
      if (!members.length) continue;
      const start = laneX + 2 * o.hGap + 12;
      const byRow = new Map();
      for (const n of members) {
        const ri = rowOf.get(n.id);
        if (!byRow.has(ri)) byRow.set(ri, []);
        byRow.get(ri).push(n.id);
      }
      const laneW = Math.max(...[...byRow.values()].map((ids) => ids.reduce((a, id) => a + sizes.get(id).w + o.hGap, -o.hGap)));
      for (const ids of byRow.values()) {
        const tot = ids.reduce((a, id) => a + sizes.get(id).w + o.hGap, -o.hGap);
        let cx = start + 16 + (laneW - tot) / 2;
        for (const id of ids) {
          x.set(id, cx + sizes.get(id).w / 2);
          cx += sizes.get(id).w + o.hGap;
        }
      }
      let top = Infinity;
      let bot = -Infinity;
      for (const n of members) {
        top = Math.min(top, y0.get(n.id) - sizes.get(n.id).h / 2);
        bot = Math.max(bot, y0.get(n.id) + sizes.get(n.id).h / 2);
      }
      organelles.push({ comp: org, x: start, y: top - 26, w: laneW + 32, h: bot - top + 40 });
      laneX = start + laneW + 32;
    }

    let maxX = laneX;
    for (const n of s.nodes) maxX = Math.max(maxX, x.get(n.id) + sizes.get(n.id).w / 2);
    const width = Math.max(o.minWidth, maxX + o.margin);
    const positioned = s.nodes.map((n) => {
      const sz = sizes.get(n.id);
      const px = Number.isFinite(n.x) ? n.x : x.get(n.id);
      const py = Number.isFinite(n.y) ? n.y : y0.get(n.id);
      return { id: n.id, x: px, y: py, w: sz.w, h: sz.h };
    });
    return { kind: 'pathway', width, height: y + o.margin - 10, bands, organelles, nodes: positioned, backEdges: [...backEdges], options: o };
  }

  function layoutWorkflow(s, o) {
    const sizes = new Map(s.nodes.map((n) => [n.id, nodeSize(n, o)]));
    const { rank } = computeRanks(s.nodes, s.edges);
    const maxRank = Math.max(0, ...rank.values());
    const perRow = Math.max(1, o.workflowPerRow);
    const colW = Math.max(...[...sizes.values()].map((z) => z.w)) + 64;
    const cols = new Map();
    for (const n of s.nodes) {
      const r = rank.get(n.id);
      if (!cols.has(r)) cols.set(r, []);
      cols.get(r).push(n.id);
    }
    const itemH = Math.max(...[...sizes.values()].map((z) => z.h)) + 22;
    const maxStack = Math.max(1, ...[...cols.values()].map((c) => c.length));
    const bandH = maxStack * itemH + 46;
    const nRows = Math.floor(maxRank / perRow) + 1;
    const nodes = [];
    for (const n of s.nodes) {
      const r = rank.get(n.id);
      const band = Math.floor(r / perRow);
      const col = r % perRow;
      const stack = cols.get(r);
      const k = stack.indexOf(n.id);
      const sz = sizes.get(n.id);
      const cx = o.margin + col * colW + colW / 2;
      const cy = o.margin + 18 + band * bandH + bandH / 2 - ((stack.length - 1) * itemH) / 2 + k * itemH;
      nodes.push({ id: n.id, x: Number.isFinite(n.x) ? n.x : cx, y: Number.isFinite(n.y) ? n.y : cy, w: sz.w, h: sz.h, step: r + 1 });
    }
    const width = Math.max(o.minWidth, o.margin * 2 + Math.min(perRow, maxRank + 1) * colW);
    return { kind: 'workflow', width, height: o.margin * 2 + 18 + nRows * bandH, bands: [], organelles: [], nodes, backEdges: [], options: o };
  }

  function layout(specIn, opts) {
    const s = Spec.normalizeSpec(specIn);
    const o = Object.assign({}, DEFAULTS, opts || {});
    o.nodeH = Math.max(o.nodeH, Math.round(o.fontSize * 2.3));
    if (s.meta.type === 'workflow') return layoutWorkflow(s, o);
    return layoutPathway(s, o);
  }

  const api = { layout, computeRanks, textWidth, nodeSize, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Layout = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
