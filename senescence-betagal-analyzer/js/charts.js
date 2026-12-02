/**
 * SeneQuant — Zero-Dependency Publication-Grade SVG Charts
 *
 * Renders:
 *  1. Single-Cell SA-β-gal Blue Intensity Histogram (color-coded by grade − / + / ++ / +++ with threshold line)
 *  2. Single-Cell Area vs. SA-β-gal Blue Intensity Scatter Plot (interactive cell selection via data-cell-id)
 *  3. Group Comparison Bar + Individual Replicate Beeswarm Plot (SD error bars + Welch t-test stars)
 *  4. Semi-Log 4PL Dose-Response Curve (EC50 / IC50, Hill slope, R²)
 */
(function (root) {
  'use strict';

  const GRADE_COLORS = ['#16a34a', '#d97706', '#ea580c', '#dc2626'];
  const GRADE_LABELS = ['Neg (−)', 'Weak (+)', 'Mod (++)', 'Strong (+++)'];

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmt(v, digits) {
    if (!Number.isFinite(v)) return '—';
    return v.toFixed(digits ?? 2);
  }

  function niceMax(val, minTop) {
    if (!Number.isFinite(val) || val <= 0) return minTop || 1;
    const mag = Math.pow(10, Math.floor(Math.log10(val)));
    const norm = val / mag;
    let nice = 1;
    if (norm <= 1.2) nice = 1.2;
    else if (norm <= 1.5) nice = 1.5;
    else if (norm <= 2) nice = 2;
    else if (norm <= 3) nice = 3;
    else if (norm <= 5) nice = 5;
    else if (norm <= 8) nice = 8;
    else nice = 10;
    return Math.max(minTop || 0, nice * mag);
  }

  function emptySvg(width, height, message) {
    return `<svg viewBox="0 0 ${width} ${height}" class="sq-svg" role="img" aria-label="${esc(message)}">
      <rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="#f8fafc" stroke="#e2e8f0" />
      <text x="${width / 2}" y="${height / 2 + 4}" text-anchor="middle" fill="#64748b" font-size="12.5" font-family="Inter, sans-serif">${esc(message)}</text>
    </svg>`;
  }

  /**
   * 1. Single-Cell SA-β-gal Blue Intensity Histogram
   */
  function renderCellHistogram(cells, settings, opts) {
    const W = (opts && opts.width) || 460;
    const H = (opts && opts.height) || 235;
    const active = (cells || []).filter((c) => !c.excluded);
    if (!active.length) return emptySvg(W, H, 'Select an analyzed well to inspect single-cell SA-β-gal intensity distribution');

    const metric = (settings && settings.positivityMetric) || 'mean_od';
    const thr = Number((settings && settings.positivityThreshold) || 0.22);
    const xLabel =
      metric === 'p90_od'
        ? 'Perinuclear P90 X-gal Blue OD'
        : metric === 'blue_area_pct'
          ? 'Cell Area Blue-Stained (%)'
          : 'Single-Cell Mean X-gal Blue OD';

    const vals = active.map((c) => (metric === 'p90_od' ? c.p90XgalOD : metric === 'blue_area_pct' ? c.blueAreaPct : c.meanXgalOD));
    const maxObs = Math.max(...vals, thr * 1.6);
    const xMax = metric === 'blue_area_pct' ? 100 : niceMax(maxObs * 1.08, 0.6);

    const numBins = 26;
    const binW = xMax / numBins;
    const bins = Array.from({ length: numBins }, () => ({ count: 0, gradeSum: 0, maxGrade: 0 }));

    for (let i = 0; i < active.length; i++) {
      const bi = Math.min(numBins - 1, Math.max(0, Math.floor(vals[i] / binW)));
      bins[bi].count++;
      bins[bi].gradeSum += active[i].grade;
      if (active[i].grade > bins[bi].maxGrade) bins[bi].maxGrade = active[i].grade;
    }

    const yMax = niceMax(Math.max(...bins.map((b) => b.count)), 5);
    const pad = { l: 44, r: 16, t: 24, b: 38 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const xOf = (v) => pad.l + (Math.min(xMax, Math.max(0, v)) / xMax) * pw;
    const yOf = (v) => pad.t + ph - (v / yMax) * ph;

    let grid = '';
    for (let k = 0; k <= 4; k++) {
      const yv = (yMax * k) / 4;
      const yy = yOf(yv);
      grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="${k === 0 ? '' : '3 3'}" />`;
      grid += `<text x="${pad.l - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${Math.round(yv)}</text>`;
    }

    let xTicks = '';
    for (let k = 0; k <= 5; k++) {
      const xv = (xMax * k) / 5;
      const xx = xOf(xv);
      xTicks += `<line x1="${xx.toFixed(1)}" y1="${pad.t + ph}" x2="${xx.toFixed(1)}" y2="${pad.t + ph + 4}" stroke="#94a3b8" />`;
      xTicks += `<text x="${xx.toFixed(1)}" y="${pad.t + ph + 16}" text-anchor="middle" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${metric === 'blue_area_pct' ? Math.round(xv) + '%' : xv.toFixed(2)}</text>`;
    }

    let bars = '';
    const barPx = pw / numBins;
    for (let i = 0; i < numBins; i++) {
      const b = bins[i];
      if (b.count === 0) continue;
      const centerVal = (i + 0.5) * binW;
      let gradeIdx = 0;
      if (centerVal >= thr) {
        if (metric === 'blue_area_pct') {
          const span = Math.max(10, 100 - thr);
          gradeIdx = centerVal >= thr + span * 0.66 ? 3 : centerVal >= thr + span * 0.33 ? 2 : 1;
        } else {
          gradeIdx = centerVal >= thr * 2.8 ? 3 : centerVal >= thr * 1.75 ? 2 : 1;
        }
      }
      const bx = pad.l + i * barPx + 1;
      const by = yOf(b.count);
      const bh = pad.t + ph - by;
      const col = GRADE_COLORS[gradeIdx];
      bars += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(1.5, barPx - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${col}" fill-opacity="0.82"><title>${fmt(i * binW, 2)}–${fmt((i + 1) * binW, 2)}: ${b.count} cells</title></rect>`;
    }

    const thrX = xOf(thr);
    const thrLabel = metric === 'blue_area_pct' ? `Threshold ${Math.round(thr)}%` : `Thr ${thr.toFixed(2)} OD`;

    return `<svg viewBox="0 0 ${W} ${H}" class="sq-svg" role="img" aria-label="Single-cell SA-beta-gal intensity histogram">
      <rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#ffffff" />
      ${grid}
      ${bars}
      <line x1="${thrX.toFixed(1)}" y1="${pad.t - 4}" x2="${thrX.toFixed(1)}" y2="${pad.t + ph}" stroke="#0f172a" stroke-width="1.6" stroke-dasharray="4 3" />
      <rect x="${Math.min(W - pad.r - 86, Math.max(pad.l + 2, thrX - 42)).toFixed(1)}" y="4" width="84" height="16" rx="4" fill="#0f172a" />
      <text x="${Math.min(W - pad.r - 44, Math.max(pad.l + 44, thrX)).toFixed(1)}" y="15" text-anchor="middle" fill="#ffffff" font-size="9.5" font-weight="600" font-family="JetBrains Mono, monospace">${esc(thrLabel)}</text>
      <line x1="${pad.l}" y1="${pad.t + ph}" x2="${W - pad.r}" y2="${pad.t + ph}" stroke="#94a3b8" />
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" stroke="#94a3b8" />
      ${xTicks}
      <text x="${pad.l + pw / 2}" y="${H - 5}" text-anchor="middle" fill="#334155" font-size="11" font-weight="600" font-family="Inter, sans-serif">${esc(xLabel)}</text>
      <text x="12" y="${pad.t + ph / 2}" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600" font-family="Inter, sans-serif" transform="rotate(-90 12 ${pad.t + ph / 2})">Cell Count</text>
    </svg>`;
  }

  /**
   * 2. Single-Cell Area vs. SA-β-gal Blue Intensity Scatter Plot (highlights senescence hypertrophy!)
   */
  function renderAreaVsIntensityScatter(cells, settings, selectedCellId, opts) {
    const W = (opts && opts.width) || 460;
    const H = (opts && opts.height) || 235;
    const active = (cells || []).filter((c) => !c.excluded);
    if (!active.length) return emptySvg(W, H, 'Cell area vs. SA-β-gal blue intensity plot appears after analysis');

    const useUm = Number(settings && settings.umPerPixel) > 0 && active[0].areaUm2 != null;
    const thr = Number((settings && settings.positivityThreshold) || 0.22);
    const xVals = active.map((c) => (useUm ? c.areaUm2 : c.areaPx));
    const yVals = active.map((c) => c.meanXgalOD);

    const xMax = niceMax(Math.max(...xVals) * 1.08, useUm ? 200 : 400);
    const yMax = niceMax(Math.max(...yVals, thr * 1.5) * 1.1, 0.6);

    const pad = { l: 48, r: 16, t: 18, b: 38 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const xOf = (v) => pad.l + (Math.min(xMax, Math.max(0, v)) / xMax) * pw;
    const yOf = (v) => pad.t + ph - (Math.min(yMax, Math.max(0, v)) / yMax) * ph;

    let grid = '';
    for (let k = 0; k <= 4; k++) {
      const yv = (yMax * k) / 4;
      const yy = yOf(yv);
      grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="${k === 0 ? '' : '3 3'}" />`;
      grid += `<text x="${pad.l - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${yv.toFixed(2)}</text>`;
    }

    let xTicks = '';
    for (let k = 0; k <= 4; k++) {
      const xv = (xMax * k) / 4;
      const xx = xOf(xv);
      xTicks += `<line x1="${xx.toFixed(1)}" y1="${pad.t + ph}" x2="${xx.toFixed(1)}" y2="${pad.t + ph + 4}" stroke="#94a3b8" />`;
      xTicks += `<text x="${xx.toFixed(1)}" y="${pad.t + ph + 16}" text-anchor="middle" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${Math.round(xv)}</text>`;
    }

    const thrY = yOf(thr);
    let dots = '';
    for (let i = 0; i < active.length; i++) {
      const c = active[i];
      const cx = xOf(xVals[i]);
      const cy = yOf(yVals[i]);
      const col = GRADE_COLORS[c.grade] || GRADE_COLORS[0];
      const isSel = c.id === selectedCellId;
      dots += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isSel ? 5.5 : 3.2}" fill="${col}" fill-opacity="${isSel ? 1 : 0.72}" stroke="${isSel ? '#0f172a' : '#ffffff'}" stroke-width="${isSel ? 1.8 : 0.6}" class="scatter-cell-dot" data-cell-id="${c.id}" style="cursor:pointer"><title>Cell #${c.id} (${GRADE_LABELS[c.grade]}) · Area: ${Math.round(xVals[i])} ${useUm ? 'µm²' : 'px²'} · Mean X-gal OD: ${c.meanXgalOD.toFixed(3)} · IOD: ${c.integratedXgalOD.toFixed(1)}</title></circle>`;
    }

    return `<svg viewBox="0 0 ${W} ${H}" class="sq-svg" role="img" aria-label="Single-cell area versus SA-beta-gal blue intensity scatter plot">
      <rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#ffffff" />
      ${grid}
      <line x1="${pad.l}" y1="${thrY.toFixed(1)}" x2="${W - pad.r}" y2="${thrY.toFixed(1)}" stroke="#0f172a" stroke-width="1.3" stroke-dasharray="4 3" />
      <text x="${W - pad.r - 4}" y="${(thrY - 4).toFixed(1)}" text-anchor="end" fill="#0f172a" font-size="9.5" font-weight="600" font-family="JetBrains Mono, monospace">SA-β-gal+ cutoff (${thr.toFixed(2)} OD)</text>
      ${dots}
      <line x1="${pad.l}" y1="${pad.t + ph}" x2="${W - pad.r}" y2="${pad.t + ph}" stroke="#94a3b8" />
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" stroke="#94a3b8" />
      ${xTicks}
      <text x="${pad.l + pw / 2}" y="${H - 5}" text-anchor="middle" fill="#334155" font-size="11" font-weight="600" font-family="Inter, sans-serif">Single-Cell Area (${useUm ? 'µm²' : 'px²'}) — Senescent Hypertrophy →</text>
      <text x="13" y="${pad.t + ph / 2}" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600" font-family="Inter, sans-serif" transform="rotate(-90 13 ${pad.t + ph / 2})">Mean X-gal Blue OD</text>
    </svg>`;
  }

  /**
   * 3. Group Comparison Bar + Replicate Beeswarm Chart with SD error bars & Welch t-test stars
   */
  function renderGroupComparisonChart(groupSummary, metricLabel, opts) {
    const W = (opts && opts.width) || 540;
    const H = (opts && opts.height) || 265;
    const groups = (groupSummary && groupSummary.groups) || [];
    if (!groups.length) return emptySvg(W, H, 'Assign groups in the Plate Map to view replicate comparisons & Welch t-test stats');

    const palette = (opts && opts.palette) || ['#0284c7', '#0f766e', '#d97706', '#dc2626', '#2563eb', '#059669', '#b45309', '#be123c'];
    let maxVal = 0;
    for (const g of groups) {
      const hi = Math.max(g.mean + (g.sd || 0), g.max || 0);
      if (hi > maxVal) maxVal = hi;
    }
    const isPct = String(metricLabel || '').includes('%');
    const yMax = isPct ? Math.min(115, Math.max(25, niceMax(maxVal * 1.18, 25))) : niceMax(maxVal * 1.22, 0.5);

    const pad = { l: 50, r: 16, t: 28, b: 62 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;
    const yOf = (v) => pad.t + ph - (Math.min(yMax, Math.max(0, v)) / yMax) * ph;

    let grid = '';
    for (let k = 0; k <= 4; k++) {
      const yv = (yMax * k) / 4;
      const yy = yOf(yv);
      grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="${k === 0 ? '' : '3 3'}" />`;
      grid += `<text x="${pad.l - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${yMax >= 20 ? Math.round(yv) : yv.toFixed(2)}</text>`;
    }

    const slotW = pw / groups.length;
    const barW = Math.min(46, Math.max(14, slotW * 0.54));

    let body = '';
    groups.forEach((g, idx) => {
      const cx = pad.l + slotW * (idx + 0.5);
      const col = palette[idx % palette.length];
      const by = yOf(g.mean);
      const bh = pad.t + ph - by;

      body += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-width="1.6"><title>${esc(g.group)}: Mean ${fmt(g.mean, 2)} ± ${fmt(g.sd, 2)} (n=${g.n})</title></rect>`;

      // SD error bar
      if (g.n >= 2 && Number.isFinite(g.sd) && g.sd > 0) {
        const yTop = yOf(g.mean + g.sd);
        const yBot = yOf(Math.max(0, g.mean - g.sd));
        body += `<line x1="${cx.toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="#0f172a" stroke-width="1.4" />`;
        body += `<line x1="${(cx - 5).toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${yTop.toFixed(1)}" stroke="#0f172a" stroke-width="1.4" />`;
        body += `<line x1="${(cx - 5).toFixed(1)}" y1="${yBot.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="#0f172a" stroke-width="1.4" />`;
      }

      // Individual replicate dots (deterministic horizontal jitter)
      (g.values || []).forEach((v, vi) => {
        const offset = ((vi % 5) - 2) * Math.min(4.2, barW * 0.16);
        body += `<circle cx="${(cx + offset).toFixed(1)}" cy="${yOf(v).toFixed(1)}" r="3.1" fill="${col}" stroke="#ffffff" stroke-width="0.9"><title>${esc(g.group)} rep ${vi + 1}: ${fmt(v, 2)}</title></circle>`;
      });

      // Significance stars above bar
      const topMarkerY = yOf(Math.max(g.mean + (g.sd || 0), g.max || g.mean)) - 8;
      if (g.stars && g.stars !== '—') {
        const starFill = g.isControl ? '#0f766e' : g.stars === 'ns' ? '#94a3b8' : '#b91c1c';
        body += `<text x="${cx.toFixed(1)}" y="${Math.max(13, topMarkerY).toFixed(1)}" text-anchor="middle" fill="${starFill}" font-size="10.5" font-weight="700" font-family="Inter, sans-serif">${esc(g.stars)}</text>`;
      }

      // Rotated clean label
      const label = g.group.length > 16 ? g.group.slice(0, 15) + '…' : g.group;
      body += `<text x="${cx.toFixed(1)}" y="${pad.t + ph + 14}" text-anchor="end" fill="#334155" font-size="10" font-weight="600" font-family="Inter, sans-serif" transform="rotate(-28 ${cx.toFixed(1)} ${pad.t + ph + 14})">${esc(label)}</text>`;
    });

    return `<svg viewBox="0 0 ${W} ${H}" class="sq-svg" role="img" aria-label="Group comparison chart">
      <rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#ffffff" />
      ${grid}
      ${body}
      <line x1="${pad.l}" y1="${pad.t + ph}" x2="${W - pad.r}" y2="${pad.t + ph}" stroke="#94a3b8" />
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" stroke="#94a3b8" />
      <text x="14" y="${pad.t + ph / 2}" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600" font-family="Inter, sans-serif" transform="rotate(-90 14 ${pad.t + ph / 2})">${esc(metricLabel || 'Metric')}</text>
    </svg>`;
  }

  /**
   * 4. Semi-Log 4PL Dose-Response Curve (EC50 senescence induction or IC50 senolytic clearance)
   */
  function renderDoseResponseChart(fit, metricLabel, doseUnit, eval4PLFn, opts) {
    const W = (opts && opts.width) || 540;
    const H = (opts && opts.height) || 265;
    if (!fit || !fit.valid) {
      return emptySvg(W, H, (fit && fit.reason) || 'Assign >= 4 positive doses in the Plate Map to fit a 4PL EC50 / IC50 curve');
    }

    const pts = fit.points;
    const xMin = Math.floor(Math.min(...pts.map((p) => p.x)) - 0.35);
    const xMax = Math.ceil(Math.max(...pts.map((p) => p.x)) + 0.35);
    const isPct = String(metricLabel || '').includes('%');
    const maxY = Math.max(fit.top, ...pts.map((p) => p.y));
    const yMax = isPct ? Math.min(110, Math.max(30, niceMax(maxY * 1.12, 30))) : niceMax(maxY * 1.15, 0.5);

    const pad = { l: 50, r: 20, t: 28, b: 42 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const xOf = (lx) => pad.l + ((lx - xMin) / Math.max(0.5, xMax - xMin)) * pw;
    const yOf = (y) => pad.t + ph - (Math.min(yMax, Math.max(0, y)) / yMax) * ph;

    let grid = '';
    for (let k = 0; k <= 4; k++) {
      const yv = (yMax * k) / 4;
      const yy = yOf(yv);
      grid += `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${W - pad.r}" y2="${yy.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="${k === 0 ? '' : '3 3'}" />`;
      grid += `<text x="${pad.l - 6}" y="${(yy + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${yMax >= 20 ? Math.round(yv) : yv.toFixed(2)}</text>`;
    }

    let xTicks = '';
    for (let lx = Math.ceil(xMin); lx <= Math.floor(xMax); lx++) {
      const xx = xOf(lx);
      const val = Math.pow(10, lx);
      const label = val >= 1000 ? `${val / 1000}k` : val >= 1 ? `${val}` : val.toPrecision(1);
      xTicks += `<line x1="${xx.toFixed(1)}" y1="${pad.t}" x2="${xx.toFixed(1)}" y2="${pad.t + ph}" stroke="#f1f5f9" />`;
      xTicks += `<line x1="${xx.toFixed(1)}" y1="${pad.t + ph}" x2="${xx.toFixed(1)}" y2="${pad.t + ph + 4}" stroke="#94a3b8" />`;
      xTicks += `<text x="${xx.toFixed(1)}" y="${pad.t + ph + 16}" text-anchor="middle" fill="#64748b" font-size="10" font-family="JetBrains Mono, monospace">${esc(label)}</text>`;
    }

    // Smooth fitted 4PL curve path
    let pathD = '';
    const steps = 90;
    for (let i = 0; i <= steps; i++) {
      const lx = xMin + ((xMax - xMin) * i) / steps;
      const y = eval4PLFn(lx, fit);
      pathD += `${i === 0 ? 'M' : 'L'}${xOf(lx).toFixed(1)},${yOf(y).toFixed(1)} `;
    }

    // Crosshair at EC50 / IC50
    const midY = 0.5 * (fit.bottom + fit.top);
    const ecX = xOf(fit.logEC50);
    const ecY = yOf(midY);
    const inBounds = fit.logEC50 >= xMin && fit.logEC50 <= xMax;

    // Group replicate points by dose for mean ± SD markers + individual dots
    const byDose = new Map();
    for (const p of pts) {
      if (!byDose.has(p.dose)) byDose.set(p.dose, []);
      byDose.get(p.dose).push(p);
    }

    let dots = '';
    for (const p of pts) {
      dots += `<circle cx="${xOf(p.x).toFixed(1)}" cy="${yOf(p.y).toFixed(1)}" r="3.4" fill="#0284c7" fill-opacity="0.72" stroke="#ffffff" stroke-width="0.9"><title>Dose ${p.dose} ${esc(doseUnit || '')}: ${fmt(p.y, 2)}</title></circle>`;
    }

    const ecStr = fit.ec50 >= 100 ? fit.ec50.toFixed(1) : fit.ec50 >= 1 ? fit.ec50.toFixed(2) : fit.ec50.toPrecision(3);
    const badgeText = `${fit.direction} = ${ecStr} ${doseUnit || ''} · Hill = ${fit.hill.toFixed(2)} · R² = ${fit.rSquared.toFixed(3)}`;

    return `<svg viewBox="0 0 ${W} ${H}" class="sq-svg" role="img" aria-label="4PL dose-response curve">
      <rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#ffffff" />
      ${xTicks}
      ${grid}
      <path d="${pathD}" fill="none" stroke="#0f766e" stroke-width="2.4" />
      ${
        inBounds
          ? `<line x1="${ecX.toFixed(1)}" y1="${ecY.toFixed(1)}" x2="${ecX.toFixed(1)}" y2="${pad.t + ph}" stroke="#dc2626" stroke-width="1.3" stroke-dasharray="4 3" />
             <line x1="${pad.l}" y1="${ecY.toFixed(1)}" x2="${ecX.toFixed(1)}" y2="${ecY.toFixed(1)}" stroke="#dc2626" stroke-width="1.3" stroke-dasharray="4 3" />
             <circle cx="${ecX.toFixed(1)}" cy="${ecY.toFixed(1)}" r="4.8" fill="#dc2626" stroke="#ffffff" stroke-width="1.5" />`
          : ''
      }
      ${dots}
      <rect x="${pad.l + 6}" y="5" width="${Math.min(pw - 12, 310)}" height="18" rx="4" fill="#f0fdfa" stroke="#99f6e4" />
      <text x="${pad.l + 14}" y="17.5" fill="#0f766e" font-size="10" font-weight="700" font-family="JetBrains Mono, monospace">${esc(badgeText)}</text>
      <line x1="${pad.l}" y1="${pad.t + ph}" x2="${W - pad.r}" y2="${pad.t + ph}" stroke="#94a3b8" />
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" stroke="#94a3b8" />
      <text x="${pad.l + pw / 2}" y="${H - 6}" text-anchor="middle" fill="#334155" font-size="11" font-weight="600" font-family="Inter, sans-serif">Concentration (${esc(doseUnit || 'log scale')})</text>
      <text x="14" y="${pad.t + ph / 2}" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600" font-family="Inter, sans-serif" transform="rotate(-90 14 ${pad.t + ph / 2})">${esc(metricLabel || 'Response')}</text>
    </svg>`;
  }

  const api = {
    GRADE_COLORS,
    GRADE_LABELS,
    renderCellHistogram,
    renderAreaVsIntensityScatter,
    renderGroupComparisonChart,
    renderDoseResponseChart,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SeneQuant = root.SeneQuant || {};
    root.SeneQuant.Charts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
