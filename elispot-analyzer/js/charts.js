/**
 * SpotSight — Crisp SVG Scientific Charts for ELISPOT Data Visualization
 *
 * Renders:
 *  1. Group Replicate Bar + Individual Dot Plot (Mean +/- SD with individual well dots)
 *  2. Spot Size Distribution Histogram (Area um^2 or Diameter um with median/mean markers)
 */
(function (root) {
  'use strict';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const ROLE_COLORS = {
    negative: '#64748B',
    sample: '#0F766E',
    positive: '#BE123C',
    blank: '#CBD5E1',
  };

  const SAMPLE_PALETTE = ['#0F766E', '#0369A1', '#B45309', '#15803D', '#0E7490', '#4338CA', '#9A3412'];

  /**
   * Renders a publication-ready SVG Bar + Error Bar + Replicate Dot chart into a container string.
   *
   * @param {Array<Object>} groupStats - Output of StatsEngine.computePlateStatistics().groupStats
   * @param {Object} opts - { metric: 'netPerMillion' | 'raw', donorFilter: 'ALL' | string, width, height }
   */
  function renderGroupBarChartSvg(groupStats, opts = {}) {
    const metric = opts.metric || 'netPerMillion';
    const donorFilter = opts.donorFilter || 'ALL';
    const filtered =
      donorFilter === 'ALL' ? groupStats : groupStats.filter((g) => (g.donor || 'Unassigned') === donorFilter);

    if (!filtered.length) {
      return `<div class="empty-chart-msg">Assign groups in <strong>Plate Map</strong> and analyze wells to view replicate bar plots.</div>`;
    }

    const width = Math.max(opts.width || 680, filtered.length * 64 + 110);
    const height = opts.height || 310;
    const pad = { top: 24, right: 24, bottom: 84, left: 66 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    // Determine max Y across means + SD + individual replicate dots
    let maxVal = 10;
    const items = filtered.map((g, idx) => {
      const meanVal = metric === 'raw' ? g.meanRaw : g.meanNetPerMillion;
      const sdVal = metric === 'raw' ? g.sdRaw : g.sdNetPerMillion;
      const dots = metric === 'raw' ? g.replicateValues : g.replicateNetPerMillion;
      const topVal = Math.max(meanVal + sdVal, ...(dots.length ? dots : [0]));
      if (topVal > maxVal) maxVal = topVal;
      const label = donorFilter === 'ALL' && g.donor ? `${g.group} (${g.donor})` : g.group;
      const fill =
        g.role === 'sample'
          ? SAMPLE_PALETTE[idx % SAMPLE_PALETTE.length]
          : ROLE_COLORS[g.role] || '#0F766E';
      return { g, meanVal, sdVal, dots, label, fill };
    });

    // Nice ceiling tick calculation
    const rawStep = maxVal / 4.5;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1))));
    const norm = rawStep / mag;
    const niceStep = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    const yMax = Math.max(niceStep * 4, Math.ceil((maxVal * 1.12) / niceStep) * niceStep);

    const yScale = (v) => pad.top + plotH - (Math.max(0, v) / yMax) * plotH;
    const slotW = plotW / items.length;
    const barW = Math.min(44, Math.max(18, slotW * 0.56));

    let svg = `<svg class="scientific-svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="ELISPOT group replicate chart">`;

    // Horizontal gridlines & Y ticks
    const tickCount = Math.round(yMax / niceStep);
    for (let t = 0; t <= tickCount; t++) {
      const val = t * niceStep;
      const y = yScale(val);
      svg += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="${t === 0 ? '#94A3B8' : '#E2E8F0'}" stroke-width="${t === 0 ? 1.2 : 1}"/>`;
      svg += `<text x="${pad.left - 10}" y="${y + 4}" text-anchor="end" font-size="11" fill="#475569" font-family="ui-monospace, SFMono-Regular, monospace">${Math.round(val)}</text>`;
    }

    // Y axis label
    const yAxisTitle = metric === 'raw' ? 'Raw SFU / Well' : 'Net SFU / 10⁶ Cells';
    svg += `<text x="18" y="${pad.top + plotH / 2}" transform="rotate(-90 18 ${pad.top + plotH / 2})" text-anchor="middle" font-size="11.5" font-weight="600" fill="#334155">${esc(yAxisTitle)}</text>`;

    // Bars, SD error bars, and replicate dots
    items.forEach((item, idx) => {
      const cx = pad.left + idx * slotW + slotW / 2;
      const bx = cx - barW / 2;
      const by = yScale(item.meanVal);
      const bh = Math.max(1, yScale(0) - by);

      const tooltip = `${item.label}: Mean ${item.meanVal.toFixed(1)} ± ${item.sdVal.toFixed(1)} (n=${item.g.n})`;

      svg += `<g class="chart-bar-group">`;
      svg += `<title>${esc(tooltip)}</title>`;
      svg += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${item.fill}" fill-opacity="0.22" stroke="${item.fill}" stroke-width="1.6"/>`;

      // SD Error Bar
      if (item.sdVal > 0 && item.g.n >= 2) {
        const yHi = yScale(item.meanVal + item.sdVal);
        const yLo = yScale(Math.max(0, item.meanVal - item.sdVal));
        svg += `<line x1="${cx.toFixed(1)}" y1="${yHi.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yLo.toFixed(1)}" stroke="#1E293B" stroke-width="1.4"/>`;
        svg += `<line x1="${(cx - 5).toFixed(1)}" y1="${yHi.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${yHi.toFixed(1)}" stroke="#1E293B" stroke-width="1.4"/>`;
        svg += `<line x1="${(cx - 5).toFixed(1)}" y1="${yLo.toFixed(1)}" x2="${(cx + 5).toFixed(1)}" y2="${yLo.toFixed(1)}" stroke="#1E293B" stroke-width="1.4"/>`;
      }

      // Individual replicate dots with deterministic gentle horizontal spread
      item.dots.forEach((dv, di) => {
        const nDots = item.dots.length;
        const spread = nDots > 1 ? ((di / (nDots - 1)) - 0.5) * Math.min(barW * 0.6, 18) : 0;
        const dx = cx + spread;
        const dy = yScale(dv);
        svg += `<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="3.4" fill="${item.fill}" stroke="#FFFFFF" stroke-width="1.1"/>`;
      });

      // X-axis rotated label
      const shortLbl = item.label.length > 22 ? item.label.slice(0, 20) + '…' : item.label;
      svg += `<text x="${cx.toFixed(1)}" y="${pad.top + plotH + 14}" transform="rotate(-30 ${cx.toFixed(1)} ${pad.top + plotH + 14})" text-anchor="end" font-size="10.5" fill="#334155">${esc(shortLbl)}</text>`;
      svg += `</g>`;
    });

    svg += '</svg>';
    return svg;
  }

  /**
   * Renders a Spot Size (Equivalent Diameter um) Histogram SVG for a collection of spots.
   */
  function renderSpotSizeHistogramSvg(spots, titleLabel = 'All Valid Wells') {
    if (!spots || !spots.length) {
      return `<div class="empty-chart-msg">No spots detected yet for spot-size distribution.</div>`;
    }

    const diameters = spots.map((s) => s.diameterUm).filter((d) => Number.isFinite(d) && d > 0);
    if (!diameters.length) {
      return `<div class="empty-chart-msg">No spot diameter measurements available.</div>`;
    }

    const sorted = [...diameters].sort((a, b) => a - b);
    const minD = 0;
    const p98 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))];
    const maxD = Math.max(120, Math.ceil((p98 * 1.15) / 25) * 25);
    const numBins = 16;
    const binW = (maxD - minD) / numBins;
    const bins = new Uint32Array(numBins);

    let sumD = 0;
    for (const d of diameters) {
      sumD += d;
      const b = Math.min(numBins - 1, Math.max(0, Math.floor((d - minD) / binW)));
      bins[b]++;
    }
    const meanD = sumD / diameters.length;
    const medD = sorted[sorted.length >> 1];
    const maxBin = Math.max(1, ...bins);

    const width = 460;
    const height = 230;
    const pad = { top: 24, right: 20, bottom: 44, left: 48 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    let svg = `<svg class="scientific-svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Spot diameter histogram">`;

    // Y gridlines
    for (let t = 0; t <= 4; t++) {
      const val = (maxBin * t) / 4;
      const y = pad.top + plotH - (t / 4) * plotH;
      svg += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="${t === 0 ? '#94A3B8' : '#E2E8F0'}" stroke-width="1"/>`;
      svg += `<text x="${pad.left - 8}" y="${y + 3.5}" text-anchor="end" font-size="10" fill="#64748B" font-family="ui-monospace, monospace">${Math.round(val)}</text>`;
    }

    // Bars
    const pxBinW = plotW / numBins;
    for (let i = 0; i < numBins; i++) {
      const h = (bins[i] / maxBin) * plotH;
      const x = pad.left + i * pxBinW + 1;
      const y = pad.top + plotH - h;
      const rangeLo = Math.round(minD + i * binW);
      const rangeHi = Math.round(minD + (i + 1) * binW);
      svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, pxBinW - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="#0F766E" fill-opacity="0.72"><title>${rangeLo}–${rangeHi} µm: ${bins[i]} spots</title></rect>`;
    }

    // Median vertical line
    const medX = pad.left + (Math.min(maxD, medD) / maxD) * plotW;
    svg += `<line x1="${medX.toFixed(1)}" y1="${pad.top}" x2="${medX.toFixed(1)}" y2="${pad.top + plotH}" stroke="#B45309" stroke-width="1.6" stroke-dasharray="4 3"/>`;
    svg += `<text x="${Math.min(width - 96, medX + 5).toFixed(1)}" y="${pad.top + 12}" font-size="10" font-weight="600" fill="#B45309">Median ${medD.toFixed(0)} µm</text>`;

    // X ticks
    for (let t = 0; t <= 4; t++) {
      const val = Math.round((maxD * t) / 4);
      const x = pad.left + (t / 4) * plotW;
      svg += `<text x="${x.toFixed(1)}" y="${pad.top + plotH + 16}" text-anchor="middle" font-size="10" fill="#64748B" font-family="ui-monospace, monospace">${val}</text>`;
    }

    svg += `<text x="${pad.left + plotW / 2}" y="${height - 8}" text-anchor="middle" font-size="11" font-weight="600" fill="#334155">Spot Equivalent Diameter (µm) — ${esc(titleLabel)} (n=${diameters.length}, mean=${meanD.toFixed(0)} µm)</text>`;
    svg += '</svg>';
    return svg;
  }

  const api = {
    renderGroupBarChartSvg,
    renderSpotSizeHistogramSvg,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SpotSight = root.SpotSight || {};
    root.SpotSight.Charts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
