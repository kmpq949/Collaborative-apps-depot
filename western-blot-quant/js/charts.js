/**
 * BlotQuant — Crisp HiDPI Canvas Visualizations:
 *  1. 1D Lane Densitometry Profile (intensity curve, background baseline, shaded background-subtracted peaks)
 *  2. Quantification Bar & Replicate Dot Plot (Net Volume / Normalized Ratio / Fold Change with ±SD error bars & significance)
 */
(function (root) {
  'use strict';

  function setupHiDPICanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(300, Math.round(rect.width || canvas.width || 600));
    const cssH = Math.max(160, Math.round(rect.height || canvas.height || 220));
    const dpr = Math.min(2.5, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: cssW, h: cssH };
  }

  function formatCompact(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    const abs = Math.abs(v);
    if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (abs >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
    if (abs >= 100) return v.toFixed(0);
    if (abs >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }

  function significanceStars(p) {
    if (p == null || !Number.isFinite(p)) return '';
    if (p < 0.001) return '***';
    if (p < 0.01) return '**';
    if (p < 0.05) return '*';
    return 'ns';
  }

  /**
   * Renders the 1D vertical lane densitometry profile with background baseline and
   * color-coded translucent shaded net-signal areas under every detected band.
   * Returns hit-test rectangles for clicking a peak to select that band.
   */
  function renderLaneProfileChart(canvas, opts) {
    const { ctx, w, h } = setupHiDPICanvas(canvas);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const lp = opts && opts.laneProfile;
    const lane = opts && opts.lane;
    const laneBands = (opts && opts.laneBands) || [];
    const rowsById = (opts && opts.rowsById) || new Map();
    const selectedBandId = opts && opts.selectedBandId;
    const bgMethod = (opts && opts.bgMethod) || 'rolling-ball';

    if (!lp || !lp.profile || !lp.profile.length) {
      ctx.fillStyle = '#64748b';
      ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Select a lane or run Auto-Detect to inspect its 1D densitometry profile.', w * 0.5, h * 0.5);
      return [];
    }

    const pad = { top: 28, right: 18, bottom: 30, left: 54 };
    const plotW = Math.max(40, w - pad.left - pad.right);
    const plotH = Math.max(40, h - pad.top - pad.bottom);

    const prof = lp.profile;
    const base = lp.baseline;
    const n = prof.length;

    let yMin = Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < n; i++) {
      if (prof[i] < yMin) yMin = prof[i];
      if (base[i] < yMin) yMin = base[i];
      if (prof[i] > yMax) yMax = prof[i];
      if (base[i] > yMax) yMax = base[i];
    }
    const span = Math.max(1e-3, yMax - yMin);
    const vMin = Math.max(0, yMin - span * 0.08);
    const vMax = yMax + span * 0.14;
    const vSpan = Math.max(1e-3, vMax - vMin);

    const xOf = (idx) => pad.left + (idx / Math.max(1, n - 1)) * plotW;
    const yOf = (val) => pad.top + plotH - ((val - vMin) / vSpan) * plotH;

    // Subtle horizontal gridlines & Y labels
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748b';
    ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const val = vMin + (vSpan * t) / ticks;
      const py = yOf(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(pad.left + plotW, py);
      ctx.stroke();
      ctx.fillText(formatCompact(val), pad.left - 7, py);
    }

    // X-axis ticks (migration position in px / Rf)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let t = 0; t <= 4; t++) {
      const idx = Math.round(((n - 1) * t) / 4);
      const px = xOf(idx);
      const rf = (t / 4).toFixed(2);
      ctx.fillText(`Rf ${rf}`, px, pad.top + plotH + 7);
    }

    // Shaded background-subtracted band peak areas
    const hitRegions = [];
    let lastLabelX = -Infinity;
    let labelTier = 0;

    for (const band of laneBands) {
      const i0 = Math.max(0, Math.min(n - 1, Math.floor(band.y1 - lp.y0)));
      const i1 = Math.max(i0 + 1, Math.min(n - 1, Math.ceil(band.y2 - lp.y0) - 1));
      const row = rowsById.get(band.rowId);
      const color = row ? row.color : '#0f766e';
      const isSel = band.id === selectedBandId;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(xOf(i0), yOf(prof[i0]));
      for (let i = i0; i <= i1; i++) {
        ctx.lineTo(xOf(i), yOf(prof[i]));
      }
      // Trace bottom along band's exact background (trapezoidal if local-flanking, else baseline curve)
      for (let i = i1; i >= i0; i--) {
        let bv = base[i];
        if (bgMethod === 'local-flanking' && band.flankingMeta) {
          const frac = i1 > i0 ? (i - i0) / (i1 - i0) : 0.5;
          bv = band.flankingMeta.bgTop + (band.flankingMeta.bgBot - band.flankingMeta.bgTop) * frac;
        }
        ctx.lineTo(xOf(i), yOf(Math.min(prof[i], bv)));
      }
      ctx.closePath();
      ctx.fillStyle = isSel ? `${color}55` : `${color}30`;
      ctx.fill();

      // Vertical boundary ticks
      ctx.strokeStyle = isSel ? color : `${color}99`;
      ctx.lineWidth = isSel ? 1.8 : 1;
      ctx.setLineDash(isSel ? [] : [3, 2]);
      ctx.beginPath();
      ctx.moveTo(xOf(i0), pad.top);
      ctx.lineTo(xOf(i0), pad.top + plotH);
      ctx.moveTo(xOf(i1), pad.top);
      ctx.lineTo(xOf(i1), pad.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      // Band label above peak (staggered vertically if closely spaced doublet)
      const midIdx = Math.round(0.5 * (i0 + i1));
      let peakVal = prof[midIdx];
      let peakIdx = midIdx;
      for (let i = i0; i <= i1; i++) {
        if (prof[i] > peakVal) {
          peakVal = prof[i];
          peakIdx = i;
        }
      }
      const label = row ? row.name : 'Ladder';
      const lx = xOf(peakIdx);
      if (lx - lastLabelX < 76) {
        labelTier = (labelTier + 1) % 2;
      } else {
        labelTier = 0;
      }
      lastLabelX = lx;
      const ly = Math.max(pad.top + 11, yOf(peakVal) - 4 - labelTier * 14);
      ctx.fillStyle = color;
      ctx.font = `${isSel ? '700' : '600'} 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(label, lx, ly);
      ctx.restore();

      hitRegions.push({
        bandId: band.id,
        x1: xOf(i0),
        x2: xOf(i1),
        y1: pad.top,
        y2: pad.top + plotH,
      });
    }

    // Background baseline curve (dashed amber/slate)
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const px = xOf(i);
      const py = yOf(base[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Raw signal profile curve (crisp deep ink)
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.85;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const px = xOf(i);
      const py = yOf(prof[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Header title & legend
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const laneTitle = lane ? `${lane.name}${lane.group ? ` (${lane.group})` : ''}` : 'Lane Profile';
    ctx.fillText(`${laneTitle} — 1D Densitometry Profile (Top → Bottom)`, pad.left, 13);

    // Mini legend on right
    const legX = w - pad.right;
    ctx.font = '10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#475569';
    ctx.fillText('— Signal   --- Background   ■ Net Area', legX, 13);

    // Plot axes border
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    return hitRegions;
  }

  /**
   * Renders a publication-ready bar + replicate dot chart for the selected target row.
   * Modes:
   *  - metric: 'netVolume' | 'normalized' | 'foldChange'
   *  - view: 'grouped' (mean ± SD + replicate dots + Welch p-value) | 'lanes' (individual lane bars)
   */
  function renderQuantChart(canvas, opts) {
    const { ctx, w, h } = setupHiDPICanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const rowResult = opts && opts.rowResult;
    const groupStats = (opts && opts.groupStats) || [];
    const metric = (opts && opts.metric) || 'foldChange';
    const view = (opts && opts.view) || 'grouped';

    if (!rowResult || !rowResult.entries || !rowResult.entries.length) {
      ctx.fillStyle = '#64748b';
      ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No quantified target bands available for charting.', w * 0.5, h * 0.5);
      return;
    }

    const pad = { top: 34, right: 20, bottom: 44, left: 60 };
    const plotW = Math.max(40, w - pad.left - pad.right);
    const plotH = Math.max(40, h - pad.top - pad.bottom);
    const barColor = rowResult.row.color || '#0f766e';

    const metricLabel =
      metric === 'foldChange'
        ? 'Relative Fold Change (vs Ctrl)'
        : metric === 'normalized'
          ? 'Normalized Signal Ratio'
          : 'Background-Subtracted Net Volume';

    // Decide items to plot
    let items = [];
    if (view === 'grouped') {
      const rowGroups = groupStats.filter((g) => g.rowId === rowResult.row.id);
      items = rowGroups.map((g) => {
        const entries = rowResult.entries.filter((e) => e.group === g.group);
        let mean = 0;
        let sd = 0;
        let points = [];
        if (metric === 'foldChange') {
          points = entries.filter((e) => e.foldChange != null).map((e) => e.foldChange);
          mean = g.meanFold || 0;
          sd = g.sdFold || 0;
        } else if (metric === 'normalized') {
          points = entries.filter((e) => e.normalized != null).map((e) => e.normalized);
          mean = g.mean || 0;
          sd = g.sd || 0;
        } else {
          points = entries.map((e) => e.netVolume || 0);
          mean = points.length ? points.reduce((s, v) => s + v, 0) / points.length : 0;
          sd =
            points.length >= 2
              ? Math.sqrt(points.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (points.length - 1))
              : 0;
        }
        return {
          label: g.group,
          value: mean,
          sd,
          points,
          pValue: g.pValue,
          isRef: g.isReference,
          saturated: entries.some((e) => e.band && e.band.isSaturated),
        };
      });
    } else {
      items = rowResult.entries.map((e) => {
        const val =
          metric === 'foldChange'
            ? e.foldChange || 0
            : metric === 'normalized'
              ? e.normalized || 0
              : e.netVolume || 0;
        return {
          label: e.laneName,
          value: val,
          sd: 0,
          points: [],
          pValue: null,
          isRef: false,
          saturated: Boolean(e.band && e.band.isSaturated),
        };
      });
    }

    let maxY = 0;
    for (const it of items) {
      const top = Math.max(it.value + it.sd, ...(it.points.length ? it.points : [0]));
      if (top > maxY) maxY = top;
    }
    if (metric === 'foldChange' && maxY < 1.2) maxY = 1.2;
    maxY = maxY > 0 ? maxY * 1.22 : 1;

    const yOf = (val) => pad.top + plotH - (val / maxY) * plotH;

    // Gridlines & Y ticks
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748b';
    ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let t = 0; t <= 4; t++) {
      const val = (maxY * t) / 4;
      const py = yOf(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(pad.left + plotW, py);
      ctx.stroke();
      ctx.fillText(formatCompact(val), pad.left - 7, py);
    }

    // Reference 1.0 line for Fold Change
    if (metric === 'foldChange' && maxY >= 1) {
      const y1 = yOf(1);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.left, y1);
      ctx.lineTo(pad.left + plotW, y1);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Bars, SD error bars, replicate dots, and labels
    const slotW = plotW / Math.max(1, items.length);
    const barW = Math.min(54, Math.max(14, slotW * 0.56));

    items.forEach((it, idx) => {
      const cx = pad.left + (idx + 0.5) * slotW;
      const topY = yOf(Math.max(0, it.value));
      const baseY = yOf(0);
      const bh = Math.max(0, baseY - topY);

      // Bar fill
      ctx.fillStyle = it.saturated ? '#ef4444cc' : `${barColor}cc`;
      ctx.strokeStyle = it.saturated ? '#b91c1c' : barColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(cx - barW * 0.5, topY, barW, bh, [4, 4, 0, 0]);
      } else {
        ctx.rect(cx - barW * 0.5, topY, barW, bh);
      }
      ctx.fill();
      ctx.stroke();

      // SD error bar
      if (it.sd > 0) {
        const errTop = yOf(it.value + it.sd);
        const errBot = yOf(Math.max(0, it.value - it.sd));
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, errTop);
        ctx.lineTo(cx, errBot);
        ctx.moveTo(cx - 5, errTop);
        ctx.lineTo(cx + 5, errTop);
        ctx.moveTo(cx - 5, errBot);
        ctx.lineTo(cx + 5, errBot);
        ctx.stroke();
      }

      // Individual replicate dots (slightly jittered horizontally)
      if (it.points && it.points.length) {
        const spread = Math.min(barW * 0.52, 22);
        it.points.forEach((pt, pIdx) => {
          const offset =
            it.points.length === 1 ? 0 : ((pIdx / (it.points.length - 1)) - 0.5) * spread;
          const py = yOf(Math.max(0, pt));
          ctx.beginPath();
          ctx.arc(cx + offset, py, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        });
      }

      // Numeric value + p-value significance stars above bar
      const peakTop = yOf(Math.max(it.value + it.sd, ...(it.points.length ? it.points : [it.value])));
      const stars = significanceStars(it.pValue);
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const valText = metric === 'foldChange' ? `${it.value.toFixed(2)}×` : formatCompact(it.value);
      ctx.fillText(stars ? `${valText} ${stars}` : valText, cx, Math.max(pad.top + 11, peakTop - 4));

      // X-axis label (truncate gently if crowded)
      ctx.fillStyle = '#334155';
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const maxChars = Math.max(6, Math.floor(slotW / 6.8));
      const lbl = it.label.length > maxChars ? `${it.label.slice(0, maxChars - 1)}…` : it.label;
      ctx.fillText(lbl, cx, pad.top + plotH + 8);
    });

    // Axes border
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    // Chart title
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${rowResult.row.name} — ${metricLabel}`, pad.left, 15);
  }

  const api = {
    renderLaneProfileChart,
    renderQuantChart,
    formatCompact,
    significanceStars,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BlotQuant = root.BlotQuant || {};
    root.BlotQuant.Charts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
