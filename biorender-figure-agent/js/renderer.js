/**
 * PathwayForge — Publication SVG renderer.
 *
 * Pure function: (spec, layout, options) → standalone SVG string. Flat vector
 * glyphs, Okabe–Ito colour-blind-safe palette, Arial/Helvetica text, physical
 * width in millimetres for the chosen journal column. Nothing is drawn that is
 * not in the specification.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Spec = isNode ? require('./spec.js') : root.PathwayForge.Spec;
  const Layout = isNode ? require('./layout.js') : root.PathwayForge.Layout;

  const STYLE = {
    ligand: { fill: '#FCE6C4', stroke: '#B97800' },
    receptor: { fill: '#D4E8F6', stroke: '#0072B2' },
    protein: { fill: '#E6ECF3', stroke: '#4A6380' },
    kinase: { fill: '#D8F0E6', stroke: '#007A5A' },
    enzyme: { fill: '#E2F0DA', stroke: '#4D8F3A' },
    adaptor: { fill: '#ECEEF2', stroke: '#5F6B7A' },
    gtpase: { fill: '#F5E3EF', stroke: '#A8558A' },
    tf: { fill: '#FBE0D1', stroke: '#C24E00' },
    gene: { fill: '#FFF5CC', stroke: '#9C8400' },
    complex: { fill: '#E4DFF2', stroke: '#5B4A9A' },
    molecule: { fill: '#FFF1BF', stroke: '#B08C00' },
    drug: { fill: '#FBDADA', stroke: '#B4232A' },
    stimulus: { fill: '#FFFFFF', stroke: '#333333' },
    process: { fill: '#F1F1F1', stroke: '#333333' },
    step: { fill: '#EAF3FA', stroke: '#0072B2' },
    sample: { fill: '#FDF0E1', stroke: '#B97800' },
    instrument: { fill: '#E6F4EE', stroke: '#007A5A' },
    data: { fill: '#F4E7F1', stroke: '#A8558A' },
  };
  const COMP_STYLE = {
    extracellular: { fill: '#FFFFFF', stroke: 'none' },
    cytoplasm: { fill: '#F7F9FC', stroke: '#C9D3E0' },
    er: { fill: '#EEF7F1', stroke: '#8BBF9F' },
    mitochondrion: { fill: '#FCEFEA', stroke: '#D9917A' },
    nucleus: { fill: '#EEF2FA', stroke: '#7D93BF' },
  };
  const INK = '#1A1A1A';
  const EDGE_INK = '#2B2B2B';

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  const f1 = (v) => Math.round(v * 10) / 10;

  function clipToBox(cx, cy, w, h, tx, ty, shape) {
    const dx = tx - cx;
    const dy = ty - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    if (shape === 'ellipse') {
      const a = w / 2;
      const b = h / 2;
      const t = 1 / Math.sqrt((dx * dx) / (a * a) + (dy * dy) / (b * b));
      return { x: cx + dx * t, y: cy + dy * t };
    }
    const sx = dx !== 0 ? w / 2 / Math.abs(dx) : Infinity;
    const sy = dy !== 0 ? h / 2 / Math.abs(dy) : Infinity;
    const t = Math.min(sx, sy);
    return { x: cx + dx * t, y: cy + dy * t };
  }

  function controlPoint(a, b, bend) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: (a.x + b.x) / 2 + (-dy / len) * bend * 2, y: (a.y + b.y) / 2 + (dx / len) * bend * 2 };
  }

  function segmentHitsBox(a, b, p, pad) {
    // Sample the segment; robust and simple for short diagram edges.
    const x0 = p.x - p.w / 2 - pad;
    const x1 = p.x + p.w / 2 + pad;
    const y0 = p.y - p.h / 2 - pad;
    const y1 = p.y + p.h / 2 + pad;
    for (let t = 0.04; t <= 0.96; t += 0.02) {
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      if (x > x0 && x < x1 && y > y0 && y < y1) return true;
    }
    return false;
  }

  function curveHitsBox(a, c, b, p) {
    const x0 = p.x - p.w / 2 - 3;
    const x1 = p.x + p.w / 2 + 3;
    const y0 = p.y - p.h / 2 - 3;
    const y1 = p.y + p.h / 2 + 3;
    for (let t = 0.06; t <= 0.94; t += 0.02) {
      const u = 1 - t;
      const x = u * u * a.x + 2 * u * t * c.x + t * t * b.x;
      const y = u * u * a.y + 2 * u * t * c.y + t * t * b.y;
      if (x > x0 && x < x1 && y > y0 && y < y1) return true;
    }
    return false;
  }

  function shapeOf(type) {
    return type === 'ligand' || type === 'molecule' ? 'ellipse' : 'box';
  }

  function nodeGlyph(n, p, fs, stepNo) {
    const st = STYLE[n.type] || STYLE.protein;
    const x = p.x - p.w / 2;
    const y = p.y - p.h / 2;
    const parts = [];
    const sw = 1.4;
    const label = `<text x="${f1(p.x)}" y="${f1(p.y)}" font-size="${fs}" text-anchor="middle" dominant-baseline="central" fill="${INK}"${n.type === 'process' ? ' font-weight="700"' : ''}>${esc(n.label)}</text>`;
    switch (n.type) {
      case 'ligand':
      case 'molecule':
        parts.push(`<ellipse cx="${f1(p.x)}" cy="${f1(p.y)}" rx="${f1(p.w / 2)}" ry="${f1(p.h / 2)}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        parts.push(label);
        break;
      case 'receptor': {
        // Receptor spanning the bilayer: extracellular head + transmembrane stalk.
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="${f1(Math.min(14, p.w / 4))}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        parts.push(`<line x1="${f1(x + 6)}" y1="${f1(p.y + p.h / 2 - 6)}" x2="${f1(x + p.w - 6)}" y2="${f1(p.y + p.h / 2 - 6)}" stroke="${st.stroke}" stroke-width="0.8" stroke-dasharray="2 2"/>`);
        parts.push(label);
        break;
      }
      case 'gene': {
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="2" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        // bent "promoter" arrow
        const bx = x + 9;
        const by = y + p.h - 6;
        parts.push(`<path d="M${f1(bx)} ${f1(by)} V${f1(y + 7)} H${f1(bx + 8)}" fill="none" stroke="${st.stroke}" stroke-width="1.3"/><path d="M${f1(bx + 8)} ${f1(y + 4)} L${f1(bx + 12)} ${f1(y + 7)} L${f1(bx + 8)} ${f1(y + 10)} Z" fill="${st.stroke}"/>`);
        parts.push(`<text x="${f1(p.x + 6)}" y="${f1(p.y)}" font-size="${fs}" font-style="italic" text-anchor="middle" dominant-baseline="central" fill="${INK}">${esc(n.label)}</text>`);
        break;
      }
      case 'complex':
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="8" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        parts.push(`<rect x="${f1(x + 3)}" y="${f1(y + 3)}" width="${f1(p.w - 6)}" height="${f1(p.h - 6)}" rx="6" fill="none" stroke="${st.stroke}" stroke-width="0.8"/>`);
        parts.push(label);
        break;
      case 'tf': {
        const k = 9;
        parts.push(`<path d="M${f1(x + k)} ${f1(y)} H${f1(x + p.w - k)} L${f1(x + p.w)} ${f1(p.y)} L${f1(x + p.w - k)} ${f1(y + p.h)} H${f1(x + k)} L${f1(x)} ${f1(p.y)} Z" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        parts.push(label);
        break;
      }
      case 'drug':
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="${f1(p.h / 2)}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        parts.push(`<text x="${f1(p.x)}" y="${f1(p.y)}" font-size="${fs}" font-style="italic" text-anchor="middle" dominant-baseline="central" fill="#7A1015">${esc(n.label)}</text>`);
        break;
      case 'stimulus': {
        const k = 10;
        parts.push(`<path d="M${f1(x + k)} ${f1(y)} H${f1(x + p.w)} L${f1(x + p.w - k)} ${f1(y + p.h)} H${f1(x)} Z" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}" stroke-dasharray="4 2"/>`);
        parts.push(label);
        break;
      }
      case 'process':
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="4" fill="${st.fill}" stroke="${st.stroke}" stroke-width="1.8"/>`);
        parts.push(label);
        break;
      case 'step':
      case 'sample':
      case 'instrument':
      case 'data': {
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="10" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        if (stepNo != null) {
          parts.push(`<circle cx="${f1(x + 15)}" cy="${f1(p.y)}" r="10" fill="${st.stroke}"/>`);
          parts.push(`<text x="${f1(x + 15)}" y="${f1(p.y)}" font-size="${f1(fs * 0.85)}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#FFFFFF">${stepNo}</text>`);
          parts.push(`<text x="${f1(p.x + 12)}" y="${f1(p.y)}" font-size="${fs}" text-anchor="middle" dominant-baseline="central" fill="${INK}">${esc(n.label)}</text>`);
        } else parts.push(label);
        break;
      }
      default: {
        const rx = n.type === 'gtpase' ? p.h / 2 : n.type === 'kinase' ? 6 : 10;
        parts.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="${f1(rx)}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${sw}"/>`);
        parts.push(label);
      }
    }
    return `<g class="pf-node" data-id="${esc(n.id)}" data-type="${n.type}">${parts.join('')}<title>${esc(n.label)}${n.symbol ? ' (' + esc(n.symbol) + ')' : ''} — ${esc(Spec.NODE_TYPES[n.type] ? Spec.NODE_TYPES[n.type].name : n.type)}</title></g>`;
  }

  function markerDefs() {
    return `<defs>
<marker id="pf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 L10 5 L0 10 Z" fill="${EDGE_INK}"/></marker>
<marker id="pf-arrow-grey" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 L10 5 L0 10 Z" fill="#6E7A8A"/></marker>
<marker id="pf-arrow-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M1 1 L9 5 L1 9" fill="none" stroke="${EDGE_INK}" stroke-width="1.6"/></marker>
<marker id="pf-tbar" viewBox="0 0 4 12" refX="2" refY="6" markerWidth="4" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><rect x="0" y="0" width="3" height="12" fill="#B4232A"/></marker>
</defs>`;
  }

  function edgeStyle(type) {
    switch (type) {
      case 'inhibition':
        return { stroke: '#B4232A', dash: '', marker: 'pf-tbar', width: 1.6 };
      case 'indirect':
        return { stroke: EDGE_INK, dash: '5 4', marker: 'pf-arrow-open', width: 1.4 };
      case 'translocation':
        return { stroke: '#6E7A8A', dash: '7 4', marker: 'pf-arrow-grey', width: 2.4 };
      case 'binding':
        return { stroke: EDGE_INK, dash: '', marker: '', width: 1.6 };
      case 'conversion':
        return { stroke: '#555555', dash: '', marker: 'pf-arrow', width: 1.4 };
      default:
        return { stroke: EDGE_INK, dash: '', marker: 'pf-arrow', width: 1.5 };
    }
  }

  function renderEdges(s, L, fs) {
    const pos = new Map(L.nodes.map((p) => [p.id, p]));
    const types = new Map(s.nodes.map((n) => [n.id, n.type]));
    const out = [];
    const pairCount = new Map();
    const labels = [];
    for (const e of s.edges) {
      const a = pos.get(e.source);
      const b = pos.get(e.target);
      if (!a || !b || e.source === e.target) continue;
      const st = edgeStyle(e.type);
      const keyF = e.source + '>' + e.target;
      const keyR = e.target + '>' + e.source;
      const reverseExists = s.edges.some((o) => o.source === e.target && o.target === e.source);
      const k = (pairCount.get(keyF) || 0) + (pairCount.get(keyR) || 0);
      pairCount.set(keyF, (pairCount.get(keyF) || 0) + 1);

      // Curve when: reciprocal/duplicate edge, same-row edge with nodes in between,
      // or workflow edges that wrap to a new row.
      let bend = 0;
      if (reverseExists || k > 0) bend = 22 * (k % 2 === 0 ? 1 : -1) * (Math.floor(k / 2) + 1);
      if (!bend && L.kind !== 'workflow') {
        const others = L.nodes.filter((p) => p.id !== a.id && p.id !== b.id);
        if (others.some((p) => segmentHitsBox(a, b, p, 0))) {
          for (const cand of [30, -30, 55, -55, 85, -85]) {
            const c = controlPoint(a, b, cand);
            if (!others.some((p) => curveHitsBox(a, c, b, p))) {
              bend = cand;
              break;
            }
          }
          if (!bend) bend = 30;
        }
      }

      let path;
      let mid;
      let ang;
      if (L.kind === 'workflow' && b.y - a.y > a.h && b.x < a.x) {
        // wrap-around connector: down from source, across, down into target
        const p1 = { x: a.x, y: a.y + a.h / 2 };
        const p2 = { x: b.x, y: b.y - b.h / 2 - 1 };
        const yMid = (p1.y + p2.y) / 2;
        path = `M${f1(p1.x)} ${f1(p1.y)} V${f1(yMid)} H${f1(p2.x)} V${f1(p2.y)}`;
        mid = { x: (p1.x + p2.x) / 2, y: yMid };
        ang = 0;
      } else if (bend) {
        const { x: cx, y: cy } = controlPoint(a, b, bend);
        const p1 = clipToBox(a.x, a.y, a.w + 4, a.h + 4, cx, cy, shapeOf(types.get(a.id)));
        const p2 = clipToBox(b.x, b.y, b.w + 6, b.h + 6, cx, cy, shapeOf(types.get(b.id)));
        path = `M${f1(p1.x)} ${f1(p1.y)} Q${f1(cx)} ${f1(cy)} ${f1(p2.x)} ${f1(p2.y)}`;
        mid = { x: 0.25 * p1.x + 0.5 * cx + 0.25 * p2.x, y: 0.25 * p1.y + 0.5 * cy + 0.25 * p2.y };
        ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      } else {
        const p1 = clipToBox(a.x, a.y, a.w + 4, a.h + 4, b.x, b.y, shapeOf(types.get(a.id)));
        const p2 = clipToBox(b.x, b.y, b.w + 6, b.h + 6, a.x, a.y, shapeOf(types.get(b.id)));
        path = `M${f1(p1.x)} ${f1(p1.y)} L${f1(p2.x)} ${f1(p2.y)}`;
        mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
        ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      }
      const uncited = s.meta.type !== 'workflow' && !e.evidence.length;
      const parts = [];
      parts.push(
        `<path d="${path}" fill="none" stroke="${st.stroke}" stroke-width="${st.width}"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''}${st.marker ? ` marker-end="url(#${st.marker})"` : ''} stroke-linecap="round"/>`
      );
      if (e.type === 'phosphorylation' || e.type === 'ubiquitination') {
        const txt = e.type === 'phosphorylation' ? 'P' : 'Ub';
        const r = e.type === 'phosphorylation' ? 7.5 : 9.5;
        const fill = e.type === 'phosphorylation' ? '#FFE08A' : '#D9E7F7';
        parts.push(`<circle cx="${f1(mid.x)}" cy="${f1(mid.y)}" r="${r}" fill="${fill}" stroke="${EDGE_INK}" stroke-width="1"/>`);
        parts.push(`<text x="${f1(mid.x)}" y="${f1(mid.y)}" font-size="${f1(fs * 0.72)}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="${INK}">${txt}</text>`);
      }
      if (e.label) {
        const vertical = Math.abs(Math.sin(ang)) > 0.5;
        const off = e.type === 'phosphorylation' || e.type === 'ubiquitination' ? 14 : 8;
        const nx = vertical ? mid.x + off : mid.x;
        const ny = vertical ? mid.y : mid.y - Math.max(off, Math.min(a.h, b.h) / 2 + 7);
        const anchor = vertical ? 'start' : 'middle';
        labels.push(
          `<text x="${f1(nx)}" y="${f1(ny)}" font-size="${f1(fs * 0.78)}" font-style="italic" text-anchor="${anchor}" dominant-baseline="central" fill="#333" stroke="#FFFFFF" stroke-width="3" paint-order="stroke">${esc(e.label)}</text>`
        );
      }
      if (uncited) {
        parts.push(`<text x="${f1(mid.x - 10)}" y="${f1(mid.y - 10)}" font-size="${f1(fs * 0.8)}" font-weight="700" fill="#B4232A" class="pf-uncited">?</text>`);
      }
      out.push(`<g class="pf-edge" data-id="${esc(e.id)}" data-type="${e.type}">${parts.join('')}</g>`);
    }
    return { edges: out.join('\n'), labels: labels.join('\n') };
  }

  function renderCompartments(L, fs) {
    const out = [];
    const W = L.width;
    const gx = L.options.margin;
    for (const b of L.bands) {
      const cs = COMP_STYLE[b.comp];
      const name = Spec.COMPARTMENTS[b.comp].name;
      if (b.comp === 'membrane') {
        const top = b.y + 6;
        const bot = b.y + b.h - 6;
        const heads = [];
        for (let x = gx + 4; x < W - gx; x += 9) {
          heads.push(`<circle cx="${f1(x)}" cy="${f1(top)}" r="3.4"/><circle cx="${f1(x)}" cy="${f1(bot)}" r="3.4"/>`);
        }
        out.push(
          `<g class="pf-membrane"><rect x="${gx}" y="${f1(top)}" width="${f1(W - 2 * gx)}" height="${f1(bot - top)}" fill="#FBF3E4"/><g fill="#E8B96A" stroke="#B98A3A" stroke-width="0.6">${heads.join('')}</g></g>`
        );
      } else if (b.comp === 'extracellular' || b.comp === 'outcome' || b.comp === 'none') {
        // no fill: white space above the membrane
      } else if (b.comp === 'cytoplasm') {
        out.push(`<rect x="${gx}" y="${f1(b.y)}" width="${f1(W - 2 * gx)}" height="${f1(b.h)}" fill="${cs.fill}" stroke="none"/>`);
      } else {
        const inset = 6;
        const dbl = b.comp === 'nucleus' || b.comp === 'mitochondrion';
        out.push(
          `<rect x="${gx + inset}" y="${f1(b.y + 2)}" width="${f1(W - 2 * gx - 2 * inset)}" height="${f1(b.h - 4)}" rx="22" fill="${cs.fill}" stroke="${cs.stroke}" stroke-width="1.6"/>` +
            (dbl ? `<rect x="${gx + inset + 4}" y="${f1(b.y + 6)}" width="${f1(W - 2 * gx - 2 * inset - 8)}" height="${f1(b.h - 12)}" rx="19" fill="none" stroke="${cs.stroke}" stroke-width="0.9"${b.comp === 'nucleus' ? ' stroke-dasharray="10 3"' : ''}/>` : '')
        );
      }
      const ty = b.comp === 'membrane' ? b.y + b.h / 2 : b.y + 16;
      out.push(
        `<text x="${gx + 12}" y="${f1(ty)}" font-size="${f1(fs * 0.8)}" font-style="italic" fill="#5A6472" dominant-baseline="central">${esc(name)}</text>`
      );
    }
    for (const g of L.organelles || []) {
      const cs = COMP_STYLE[g.comp];
      out.push(
        `<rect x="${f1(g.x)}" y="${f1(g.y)}" width="${f1(g.w)}" height="${f1(g.h)}" rx="18" fill="${cs.fill}" stroke="${cs.stroke}" stroke-width="1.6"/>` +
          (g.comp === 'mitochondrion'
            ? `<rect x="${f1(g.x + 4)}" y="${f1(g.y + 4)}" width="${f1(g.w - 8)}" height="${f1(g.h - 8)}" rx="15" fill="none" stroke="${cs.stroke}" stroke-width="0.9"/>`
            : '') +
          `<text x="${f1(g.x + 12)}" y="${f1(g.y + 14)}" font-size="${f1(fs * 0.8)}" font-style="italic" fill="#5A6472" dominant-baseline="central">${esc(Spec.COMPARTMENTS[g.comp].name)}</text>`
      );
    }
    return out.join('\n');
  }

  function renderLegend(s, L, fs, y0) {
    const used = [...new Set(s.edges.map((e) => e.type))].filter((t) => Spec.EDGE_TYPES[t]);
    if (!used.length || s.meta.type === 'workflow') return { svg: '', h: 0 };
    const items = [];
    let x = L.options.margin + 6;
    let y = y0 + 14;
    const rowH = fs * 1.7;
    const maxX = L.width - L.options.margin;
    for (const t of used) {
      const st = edgeStyle(t);
      const text = Spec.EDGE_TYPES[t].name;
      const w = 34 + Layout.textWidth(text, fs * 0.8) + 22;
      if (x + w > maxX) {
        x = L.options.margin + 6;
        y += rowH;
      }
      let extra = '';
      if (t === 'phosphorylation' || t === 'ubiquitination') {
        extra = `<circle cx="${f1(x + 14)}" cy="${f1(y)}" r="5.5" fill="${t === 'phosphorylation' ? '#FFE08A' : '#D9E7F7'}" stroke="${EDGE_INK}" stroke-width="0.8"/><text x="${f1(x + 14)}" y="${f1(y)}" font-size="${f1(fs * 0.55)}" font-weight="700" text-anchor="middle" dominant-baseline="central">${t === 'phosphorylation' ? 'P' : 'Ub'}</text>`;
      }
      items.push(
        `<path d="M${f1(x)} ${f1(y)} H${f1(x + 28)}" stroke="${st.stroke}" stroke-width="${st.width}"${st.dash ? ` stroke-dasharray="${st.dash}"` : ''}${st.marker ? ` marker-end="url(#${st.marker})"` : ''} fill="none"/>${extra}<text x="${f1(x + 34)}" y="${f1(y)}" font-size="${f1(fs * 0.8)}" dominant-baseline="central" fill="${INK}">${esc(text)}</text>`
      );
      x += w;
    }
    if (s.edges.some((e) => !e.evidence.length))
      items.push(
        `<text x="${f1(L.options.margin + 6)}" y="${f1(y + rowH)}" font-size="${f1(fs * 0.75)}" fill="#B4232A">? = interaction without cited evidence (remove or cite before publication)</text>`
      );
    const h = y - y0 + rowH + (s.edges.some((e) => !e.evidence.length) ? rowH : 0);
    return {
      svg: `<g class="pf-legend"><line x1="${L.options.margin}" y1="${f1(y0)}" x2="${f1(L.width - L.options.margin)}" y2="${f1(y0)}" stroke="#D0D5DC" stroke-width="0.8"/>${items.join('')}</g>`,
      h,
    };
  }

  function render(specIn, opts) {
    const o = Object.assign({ showLegend: true, showTitle: false, journal: null, fontSize: 13, background: '#FFFFFF' }, opts || {});
    const s = Spec.normalizeSpec(specIn);
    const L = o.layout || Layout.layout(s, { fontSize: o.fontSize, workflowPerRow: o.workflowPerRow || 4 });
    const fs = L.options.fontSize;
    const titleH = o.showTitle ? fs * 2.4 : 0;
    const legend = o.showLegend ? renderLegend(s, L, fs, L.height) : { svg: '', h: 0 };
    const H = L.height + legend.h + titleH + (legend.h ? 8 : 0);
    const W = L.width;
    const nodeById = new Map(s.nodes.map((n) => [n.id, n]));
    const edgeSvg = renderEdges(s, L, fs);
    const nodesSvg = L.nodes.map((p) => nodeGlyph(nodeById.get(p.id), p, fs, L.kind === 'workflow' ? p.step : null)).join('\n');
    const journal = Spec.JOURNAL_PRESETS[o.journal || s.meta.journal];
    const sizeAttr = journal
      ? `width="${journal.widthMm}mm" height="${f1((journal.widthMm * H) / W)}mm"`
      : `width="${f1(W)}" height="${f1(H)}"`;
    const title = o.showTitle
      ? `<text x="${f1(W / 2)}" y="${f1(fs * 1.3)}" font-size="${f1(fs * 1.25)}" font-weight="700" text-anchor="middle" fill="${INK}">${esc(s.meta.title)}</text>`
      : '';
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" ${sizeAttr} viewBox="0 0 ${f1(W)} ${f1(H)}" font-family="Arial, Helvetica, sans-serif" data-generator="PathwayForge">
<title>${esc(s.meta.title)}</title>
<desc>${esc(`Deterministic schematic generated from a validated specification: ${s.nodes.length} components, ${s.edges.length} interactions.`)}</desc>
${markerDefs()}
<rect x="0" y="0" width="${f1(W)}" height="${f1(H)}" fill="${o.background}"/>
${title}
<g transform="translate(0 ${f1(titleH)})">
<g class="pf-compartments">${renderCompartments(L, fs)}</g>
<g class="pf-edges">${edgeSvg.edges}</g>
<g class="pf-nodes">${nodesSvg}</g>
<g class="pf-edge-labels">${edgeSvg.labels}</g>
${legend.svg}
</g>
</svg>`;
  }

  const api = { render, STYLE, edgeStyle, clipToBox };
  if (isNode) module.exports = api;
  else {
    root.PathwayForge = root.PathwayForge || {};
    root.PathwayForge.Renderer = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
