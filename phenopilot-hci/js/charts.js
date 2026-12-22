/* PhenoPilot HCI — Zero-Dependency Interactive SVG Chart & Visualization Library
 * Produces crisp publication-grade SVGs for both live UI and standalone HTML reports:
 *   - Plate Heatmap (6/12/24/96/384-well)
 *   - Efficacy vs Viability Quadrant Scatter
 *   - 4PL Semi-Log Dose-Response Curves
 *   - Phenotypic PCA + K-Means MoA Clusters & Loadings Bars
 *   - Self-Tuning Segmentation Tournament Leaderboard
 *   - Single-Cell Well vs Negative Control Distribution Histogram
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CLUSTER_COLORS = ['#0f766e', '#1d4ed8', '#d97706', '#be185d'];
  const CLASS_COLORS = {
    selective: '#0f766e',
    'cytotoxic-hit': '#b91c1c',
    'toxic-only': '#d97706',
    inactive: '#94a3b8',
    excluded: '#cbd5e1'
  };

  function divergingColor(t) {
    // t in [-1, 1]: cobalt (-1) -> slate white (0) -> crimson (+1)
    const c = Math.max(-1, Math.min(1, t));
    if (c < 0) {
      const a = -c;
      const r = Math.round(234 + (29 - 234) * a);
      const g = Math.round(238 + (78 - 238) * a);
      const b = Math.round(244 + (216 - 244) * a);
      return `rgb(${r},${g},${b})`;
    }
    const r = Math.round(234 + (185 - 234) * c);
    const g = Math.round(238 + (28 - 238) * c);
    const b = Math.round(244 + (28 - 244) * c);
    return `rgb(${r},${g},${b})`;
  }

  function plateSVG(st, readoutId) {
    const s = st.summary, fmt = st.format;
    const byWell = new Map(s.rows.map((r) => [r.well, r]));
    const cell = fmt.cols > 12 ? 16 : 30;
    const padL = 24, padT = 20;
    const w = padL + fmt.cols * (cell + 2) + 6;
    const h = padT + fmt.rows * (cell + 2) + 6;
    let body = '';
    for (let c = 1; c <= fmt.cols; c++) {
      body += `<text x="${padL + (c - 1) * (cell + 2) + cell / 2}" y="13" text-anchor="middle" font-size="10">${c}</text>`;
    }
    for (let r = 0; r < fmt.rows; r++) {
      const rl = PP.layout.ROWS[r];
      body += `<text x="11" y="${padT + r * (cell + 2) + cell * 0.66}" text-anchor="middle" font-size="10">${rl}</text>`;
      for (let c = 1; c <= fmt.cols; c++) {
        const well = rl + String(c).padStart(2, '0');
        const g = byWell.get(well);
        const x = padL + (c - 1) * (cell + 2), y = padT + r * (cell + 2);
        const fill = !g || !g.used.length ? '#e2e8f0' : divergingColor((g.z[readoutId] || 0) / 5);
        body += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3" fill="${fill}" stroke="#cbd5e1" stroke-width="0.6"/>`;
        if (g && g.info.role === 'pos') body += `<circle cx="${x + cell - 5}" cy="${y + 5}" r="2.5" fill="#0f172a"/>`;
        if (g && g.info.role === 'neg') body += `<circle cx="${x + cell - 5}" cy="${y + 5}" r="2.5" fill="#fff" stroke="#0f172a" stroke-width="1"/>`;
      }
    }
    return `<svg viewBox="0 0 ${w} ${h}" class="chart" role="img" aria-label="Plate heatmap">${body}</svg>`;
  }

  function quadrantSVG(st, onSelectAttr = true) {
    const s = st.summary;
    const prim = s.primary;
    const primLabel = (s.readouts.find((d) => d.id === prim) || {}).label || prim;
    const negCnt = Math.max(1, s.negCountMed || 1);
    const W = 520, H = 290, pad = { l: 48, r: 22, t: 20, b: 40 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const rows = s.rows.filter((g) => g.used.length && Number.isFinite(g.z[prim]));
    const rawMaxZ = Math.max(6, ...rows.map((g) => g.z[prim]));
    const rawMinZ = Math.min(-3, ...rows.map((g) => g.z[prim]));
    const zPad = Math.max(1.5, (rawMaxZ - rawMinZ) * 0.14);
    const maxZ = rawMaxZ + zPad;
    const minZ = rawMinZ - zPad * 0.7;
    const maxV = Math.max(130, ...rows.map((g) => (100 * (g.v.count || 0)) / negCnt)) * 1.05;
    const sx = (v) => pad.l + (Math.max(0, Math.min(maxV, v)) / maxV) * iw;
    const sy = (z) => pad.t + ih - ((z - minZ) / (maxZ - minZ || 1)) * ih;

    let out = `<rect x="${sx(62)}" y="${pad.t}" width="${pad.l + iw - sx(62)}" height="${Math.max(0, sy(3) - pad.t)}" fill="rgba(15,118,110,0.07)"/>`;
    out += `<rect x="${pad.l}" y="${pad.t}" width="${Math.max(0, sx(62) - pad.l)}" height="${Math.max(0, sy(3) - pad.t)}" fill="rgba(185,28,28,0.07)"/>`;
    out += `<line class="ax" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ih}"/>`;
    out += `<line class="ax" x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + iw}" y2="${pad.t + ih}"/>`;
    out += `<line class="grid-l" x1="${sx(62)}" y1="${pad.t}" x2="${sx(62)}" y2="${pad.t + ih}"/>`;
    out += `<line class="grid-l" x1="${pad.l}" y1="${sy(3)}" x2="${pad.l + iw}" y2="${sy(3)}"/>`;
    out += `<rect x="${pad.l + iw - 96}" y="${pad.t + 4}" width="92" height="16" rx="4" fill="var(--surface)" fill-opacity="0.9"/>`;
    out += `<text x="${pad.l + iw - 50}" y="${pad.t + 15}" text-anchor="middle" fill="#0f766e" font-weight="700" font-size="10">Selective Active</text>`;
    out += `<rect x="${pad.l + 4}" y="${pad.t + 4}" width="118" height="16" rx="4" fill="var(--surface)" fill-opacity="0.9"/>`;
    out += `<text x="${pad.l + 63}" y="${pad.t + 15}" text-anchor="middle" fill="#b91c1c" font-weight="700" font-size="10">Cytotoxic Confounder</text>`;

    for (const v of [0, 25, 50, 75, 100, 125]) {
      if (v > maxV) continue;
      out += `<text x="${sx(v)}" y="${pad.t + ih + 14}" text-anchor="middle">${v}%</text>`;
    }
    for (let z = Math.ceil(minZ / 2) * 2; z <= Math.floor(maxZ); z += Math.max(2, Math.round((maxZ - minZ) / 5))) {
      out += `<text x="${pad.l - 7}" y="${sy(z) + 4}" text-anchor="end">${z}</text>`;
    }
    out += `<text x="${pad.l + iw / 2}" y="${H - 6}" text-anchor="middle" font-weight="600">Relative Viability (% of neg control)</text>`;
    out += `<text x="13" y="${pad.t + ih / 2}" text-anchor="middle" font-weight="600" transform="rotate(-90 13 ${pad.t + ih / 2})">Robust z (${esc(primLabel)})</text>`;

    for (const g of rows) {
      const via = (100 * (g.v.count || 0)) / negCnt;
      const cls = s.hitClasses[g.key] || 'inactive';
      const fill = CLASS_COLORS[cls] || '#94a3b8';
      const tip = `${g.well}${g.info.compound ? ' · ' + g.info.compound : ''}${g.info.conc !== null ? ' (' + g.info.conc + ' ' + st.concUnit + ')' : ''}\nClass: ${cls}\nRobust z: ${g.z[prim].toFixed(2)}\nViability: ${via.toFixed(0)}% (${Math.round(g.v.count)} cells)`;
      out += `<circle cx="${sx(via).toFixed(1)}" cy="${sy(g.z[prim]).toFixed(1)}" r="${g.info.role === 'pos' ? 5.5 : 4.5}" fill="${fill}" fill-opacity="0.88" stroke="#fff" stroke-width="0.9"${onSelectAttr ? ` data-well="${esc(g.well)}" data-tip="${esc(tip)}" style="cursor:pointer"` : ''}/>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Efficacy vs viability quadrant">${out}</svg>`;
  }

  function doseSVG(fit) {
    const W = 320, H = 195, pad = { l: 42, r: 16, t: 14, b: 32 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const pts = fit.points || [];
    if (!pts.length) return '';
    const xs = pts.map((p) => Math.log10(p.x));
    const loX = Math.min(...xs) - 0.3, hiX = Math.max(...xs) + 0.3;
    const ys = pts.map((p) => p.y);
    const loY = Math.min(...ys), hiY = Math.max(...ys);
    const spanY = Math.max(1e-3, hiY - loY);
    const y0 = loY - spanY * 0.14, y1 = hiY + spanY * 0.14;
    const sx = (lx) => pad.l + ((lx - loX) / (hiX - loX || 1)) * iw;
    const sy = (y) => pad.t + ih - ((y - y0) / (y1 - y0 || 1)) * ih;

    let out = `<line class="ax" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ih}"/>`;
    out += `<line class="ax" x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + iw}" y2="${pad.t + ih}"/>`;
    for (let lx = Math.ceil(loX); lx <= Math.floor(hiX); lx++) {
      const v = Math.pow(10, lx);
      out += `<line class="grid-l" x1="${sx(lx)}" y1="${pad.t}" x2="${sx(lx)}" y2="${pad.t + ih}"/>`;
      out += `<text x="${sx(lx)}" y="${pad.t + ih + 14}" text-anchor="middle">${v >= 1 ? v : v.toPrecision(1)}</text>`;
    }
    out += `<text x="${pad.l - 5}" y="${sy(y1) + 9}" text-anchor="end">${y1.toFixed(1)}</text>`;
    out += `<text x="${pad.l - 5}" y="${sy(y0)}" text-anchor="end">${y0.toFixed(1)}</text>`;
    out += `<text x="${pad.l + iw / 2}" y="${H - 4}" text-anchor="middle">Concentration (${esc(fit.concUnit)})</text>`;

    if (fit.ok) {
      let d = '';
      for (let i = 0; i <= 60; i++) {
        const lx = loX + ((hiX - loX) * i) / 60;
        const py = fit.predict(Math.pow(10, lx));
        d += (i === 0 ? 'M' : 'L') + sx(lx).toFixed(1) + ',' + sy(py).toFixed(1);
      }
      out += `<path d="${d}" fill="none" stroke="#0f766e" stroke-width="2.2"/>`;
      const ex = sx(Math.log10(fit.ec50));
      const ey = sy(fit.predict(fit.ec50));
      out += `<line x1="${ex}" y1="${ey}" x2="${ex}" y2="${pad.t + ih}" stroke="#0f766e" stroke-dasharray="3 3" stroke-width="1"/>`;
      out += `<circle cx="${ex}" cy="${ey}" r="4" fill="#fff" stroke="#0f766e" stroke-width="2"/>`;
    }
    for (const p of pts) {
      out += `<circle cx="${sx(Math.log10(p.x)).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3.4" fill="${fit.ok ? '#0f766e' : '#64748b'}" fill-opacity="0.82" stroke="#fff" stroke-width="0.7"/>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Dose response for ${esc(fit.compound)}">${out}</svg>`;
  }

  function pcaSVG(st) {
    const s = st.summary, pca = s.pca;
    if (!pca) return '<p style="color:var(--muted);font-size:13px">PCA requires at least 4 valid wells.</p>';
    const rows = s.rows.filter((g) => g.pc);
    const W = 520, H = 300, pad = { l: 48, r: 20, t: 20, b: 38 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const xs = rows.map((g) => g.pc[0]), ys = rows.map((g) => g.pc[1]);
    const mxX = Math.max(1, ...xs.map(Math.abs)) * 1.15;
    const mxY = Math.max(1, ...ys.map(Math.abs)) * 1.15;
    const sx = (x) => pad.l + ((x + mxX) / (2 * mxX)) * iw;
    const sy = (y) => pad.t + ih - ((y + mxY) / (2 * mxY)) * ih;

    let out = `<line class="grid-l" x1="${sx(0)}" y1="${pad.t}" x2="${sx(0)}" y2="${pad.t + ih}"/>`;
    out += `<line class="grid-l" x1="${pad.l}" y1="${sy(0)}" x2="${pad.l + iw}" y2="${sy(0)}"/>`;
    out += `<rect x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="none" stroke="var(--border-strong)"/>`;
    out += `<text x="${pad.l + iw / 2}" y="${H - 6}" text-anchor="middle" font-weight="600">PC1 (${(pca.varExp[0] * 100).toFixed(0)}% variance)</text>`;
    out += `<text x="14" y="${pad.t + ih / 2}" text-anchor="middle" font-weight="600" transform="rotate(-90 14 ${pad.t + ih / 2})">PC2 (${(pca.varExp[1] * 100).toFixed(0)}% variance)</text>`;
    for (const g of rows) {
      const col = CLUSTER_COLORS[(g.cluster || 0) % CLUSTER_COLORS.length];
      const tip = `${g.well} · Cluster ${(g.cluster || 0) + 1}${g.info.compound ? '\n' + g.info.compound + (g.info.conc !== null ? ' ' + g.info.conc + st.concUnit : '') : ''}\nClass: ${s.hitClasses[g.key]}`;
      out += `<circle cx="${sx(g.pc[0]).toFixed(1)}" cy="${sy(g.pc[1]).toFixed(1)}" r="5" fill="${col}" fill-opacity="0.86" stroke="#fff" stroke-width="0.9" data-well="${esc(g.well)}" data-tip="${esc(tip)}" style="cursor:pointer"/>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="PCA phenotypic map">${out}</svg>`;
  }

  function loadingsSVG(pca) {
    if (!pca || !pca.loadings.length) return '';
    const items = pca.loadings.slice().sort((a, b) => Math.abs(b.pc1) - Math.abs(a.pc1)).slice(0, 8);
    const W = 480, rowH = 26, padL = 205, padR = 46, padT = 18;
    const H = padT + items.length * rowH + 14;
    const iw = W - padL - padR;
    const mid = padL + iw / 2;
    let out = `<line class="ax" x1="${mid}" y1="${padT}" x2="${mid}" y2="${H - 10}"/>`;
    items.forEach((l, i) => {
      const y = padT + i * rowH;
      const bw = Math.min(1, Math.abs(l.pc1)) * (iw / 2);
      const x = l.pc1 >= 0 ? mid : mid - bw;
      out += `<text x="${padL - 8}" y="${y + 15}" text-anchor="end" font-size="11">${esc(l.name.slice(0, 30))}</text>`;
      out += `<rect x="${x.toFixed(1)}" y="${y + 4}" width="${bw.toFixed(1)}" height="14" rx="2" fill="${l.pc1 >= 0 ? '#0f766e' : '#1d4ed8'}"/>`;
      out += `<text x="${W - 4}" y="${y + 15}" text-anchor="end" font-size="10">${l.pc1 >= 0 ? '+' : ''}${l.pc1.toFixed(2)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="PC1 feature loadings">${out}</svg>`;
  }

  function tournamentSVG(list) {
    if (!list || !list.length) return '<p style="color:var(--muted);font-size:13px">Loaded locked recipe (no tournament run).</p>';
    const W = 540, rowH = 25, padL = 185, padR = 54, padT = 12;
    const H = padT + list.length * rowH + 10;
    const iw = W - padL - padR;
    let out = '';
    list.forEach((t, i) => {
      const y = padT + i * rowH;
      const lbl = `${t.cfg.method} · s=${t.cfg.scale} · d=${t.cfg.diam}px`;
      const bw = Math.max(0, Math.min(1, t.score.total)) * iw;
      out += `<text x="${padL - 8}" y="${y + 15}" text-anchor="end" font-size="11" font-weight="${i === 0 ? '700' : '400'}">${esc(lbl)}</text>`;
      out += `<rect x="${padL}" y="${y + 4}" width="${iw}" height="14" rx="3" fill="var(--subtle)" stroke="var(--border)" stroke-width="0.6"/>`;
      out += `<rect x="${padL}" y="${y + 4}" width="${bw.toFixed(1)}" height="14" rx="3" fill="${i === 0 ? '#0f766e' : '#64748b'}" fill-opacity="${i === 0 ? '1' : '0.62'}"/>`;
      out += `<text x="${W - 4}" y="${y + 15}" text-anchor="end" font-size="11" font-weight="${i === 0 ? '700' : '400'}">${t.score.total.toFixed(3)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Segmentation tournament scores">${out}</svg>`;
  }

  function histSVG(wellVals, ctrlVals, label) {
    const all = wellVals.concat(ctrlVals).filter(Number.isFinite);
    if (all.length < 3) return '<p style="color:var(--muted);font-size:12px">Too few cells for distribution plot.</p>';
    const W = 380, H = 145, pad = { l: 30, r: 12, t: 10, b: 26 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const mn = Math.min(...all), mx = Math.max(...all);
    const bins = 16, step = Math.max(1e-6, (mx - mn) / bins);
    const count = (arr) => {
      const h = new Array(bins).fill(0);
      for (const v of arr) if (Number.isFinite(v)) h[Math.min(bins - 1, Math.max(0, Math.floor((v - mn) / step)))]++;
      const tot = arr.length || 1;
      return h.map((c) => c / tot);
    };
    const hw = count(wellVals), hc = count(ctrlVals);
    const peak = Math.max(0.05, ...hw, ...hc);
    const bw = iw / bins;
    let out = `<line class="ax" x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + iw}" y2="${pad.t + ih}"/>`;
    for (let i = 0; i < bins; i++) {
      const h1 = (hc[i] / peak) * ih, h2 = (hw[i] / peak) * ih;
      out += `<rect x="${(pad.l + i * bw + 1).toFixed(1)}" y="${(pad.t + ih - h1).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h1.toFixed(1)}" fill="#94a3b8" fill-opacity="0.45"/>`;
      out += `<rect x="${(pad.l + i * bw + 2).toFixed(1)}" y="${(pad.t + ih - h2).toFixed(1)}" width="${(bw - 4).toFixed(1)}" height="${h2.toFixed(1)}" fill="#0f766e" fill-opacity="0.72"/>`;
    }
    out += `<text x="${pad.l}" y="${H - 6}">${mn.toFixed(1)}</text>`;
    out += `<text x="${pad.l + iw}" y="${H - 6}" text-anchor="end">${mx.toFixed(1)}</text>`;
    out += `<text x="${pad.l + iw / 2}" y="${H - 6}" text-anchor="middle">${esc(label)}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Single-cell distribution">${out}</svg>`;
  }

  PP.charts = { divergingColor, plateSVG, quadrantSVG, doseSVG, pcaSVG, loadingsSVG, tournamentSVG, histSVG, CLUSTER_COLORS, CLASS_COLORS };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
