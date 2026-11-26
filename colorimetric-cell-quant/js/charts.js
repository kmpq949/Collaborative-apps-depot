/**
 * ChromaQuant — Interactive Pure-SVG Scientific Charts
 *
 * Zero-dependency vector charts that render crisply on Retina screens and print cleanly to PDF:
 *  1. Live Standard Curve Plot (4PL / Linear / Quadratic / Log-Linear, Log or Linear X-axis)
 *     with click-to-exclude / restore standard replicate points.
 *  2. Live Residual View (Raw Residuals with ±2·RMSE band OR % Relative Error with ±15% QC band)
 *     with click-to-exclude / restore standard replicate points.
 *  3. Group Summary Bar + Individual Replicate Dot Plot (Mean ± SD, clickable replicate QC).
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

  function niceTicks(minVal, maxVal, targetCount) {
    const count = targetCount || 5;
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal === maxVal) {
      return [minVal || 0];
    }
    const range = maxVal - minVal;
    const rawStep = range / Math.max(1, count - 1);
    const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const frac = rawStep / pow10;
    let niceFrac = 1;
    if (frac <= 1.2) niceFrac = 1;
    else if (frac <= 2.5) niceFrac = 2;
    else if (frac <= 5.5) niceFrac = 5;
    else niceFrac = 10;
    const step = niceFrac * pow10;
    const start = Math.floor(minVal / step) * step;
    const end = Math.ceil(maxVal / step) * step;
    const ticks = [];
    for (let v = start; v <= end + step * 0.001; v += step) {
      ticks.push(Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(6)));
      if (ticks.length > 20) break;
    }
    return ticks;
  }

  function fmtAxis(val) {
    if (!Number.isFinite(val)) return '';
    const abs = Math.abs(val);
    if (abs === 0) return '0';
    if (abs >= 10000) return `${(val / 1000).toFixed(0)}k`;
    if (abs >= 1000) return `${(val / 1000).toFixed(1)}k`;
    if (abs >= 100) return val.toFixed(0);
    if (abs >= 10) return val.toFixed(1);
    if (abs >= 1) return val.toFixed(2);
    return val.toFixed(3);
  }

  /**
   * Builds X coordinate mapper supporting both Linear and Log10 X scales cleanly.
   */
  function createXMapper(points, useLogX, plotLeft, plotWidth) {
    const posConcs = points.filter((p) => p.conc > 0).map((p) => p.conc);
    const maxConc = posConcs.length > 0 ? Math.max(...posConcs) : 100;
    const minPosConc = posConcs.length > 0 ? Math.min(...posConcs) : 1;

    if (useLogX && posConcs.length > 0) {
      const logMin = Math.floor(Math.log10(minPosConc * 0.65) * 2) / 2;
      const logMax = Math.ceil(Math.log10(maxConc * 1.35) * 2) / 2;
      const span = Math.max(0.5, logMax - logMin);
      const mapX = (c) => {
        const safe = c > 0 ? Math.log10(c) : logMin;
        return plotLeft + ((safe - logMin) / span) * plotWidth;
      };
      // Build log-spaced ticks at powers of 10 and 1-2-5 multiples
      const ticks = [];
      const minPow = Math.floor(logMin);
      const maxPow = Math.ceil(logMax);
      for (let p = minPow; p <= maxPow; p++) {
        for (const mult of [1, 2, 5]) {
          const val = mult * Math.pow(10, p);
          const lv = Math.log10(val);
          if (lv >= logMin - 0.01 && lv <= logMax + 0.01) {
            ticks.push(Number(val.toPrecision(4)));
          }
        }
      }
      return { mapX, ticks, minX: Math.pow(10, logMin), maxX: Math.pow(10, logMax), isLog: true };
    }

    const xMax = maxConc * 1.08;
    const ticks = niceTicks(0, xMax, 5);
    const domainMax = Math.max(xMax, ticks[ticks.length - 1] || xMax);
    const mapX = (c) => plotLeft + (Math.max(0, c) / Math.max(domainMax, 1e-6)) * plotWidth;
    return { mapX, ticks, minX: 0, maxX: domainMax, isLog: false };
  }

  /**
   * Renders the interactive Standard Curve SVG string.
   */
  function renderStandardCurveSVG(curve, options) {
    const opts = {
      width: 620,
      height: 310,
      useLogX: true,
      concUnit: 'µg/mL',
      yLabel: 'Response',
      selectedWellId: null,
      ...(options || {}),
    };

    const { width, height } = opts;
    const pad = { top: 24, right: 24, bottom: 48, left: 66 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    if (!curve || !curve.points || curve.points.length === 0) {
      return `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Standard curve empty">
        <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" rx="8" />
        <text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#64748b" font-size="13">
          Assign Standard wells on the Plate Map and load images to plot the live standard curve.
        </text>
      </svg>`;
    }

    const points = curve.points;
    const xMapper = createXMapper(points, opts.useLogX, pad.left, plotW);

    // Determine Y domain across all observed and fitted values
    const allY = points.map((p) => p.observed).filter(Number.isFinite);
    if (curve.valid) {
      for (const p of points) {
        if (Number.isFinite(p.predicted)) allY.push(p.predicted);
      }
    }
    const rawMinY = Math.min(0, ...allY);
    const rawMaxY = Math.max(1e-3, ...allY) * 1.1;
    const yTicks = niceTicks(rawMinY, rawMaxY, 5);
    const yMin = Math.min(rawMinY, yTicks[0]);
    const yMax = Math.max(rawMaxY, yTicks[yTicks.length - 1]);
    const ySpan = Math.max(yMax - yMin, 1e-6);
    const mapY = (y) => pad.top + plotH - ((y - yMin) / ySpan) * plotH;

    let svg = `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Interactive standard curve plot">`;
    svg += `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`;

    // Horizontal gridlines & Y ticks
    for (const yt of yTicks) {
      const py = mapY(yt);
      svg += `<line x1="${pad.left}" y1="${py.toFixed(1)}" x2="${pad.left + plotW}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />`;
      svg += `<text x="${pad.left - 8}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" fill="#475569" font-size="10.5" class="mono">${esc(fmtAxis(yt))}</text>`;
    }

    // Vertical gridlines & X ticks
    for (const xt of xMapper.ticks) {
      const px = xMapper.mapX(xt);
      if (px < pad.left - 1 || px > pad.left + plotW + 1) continue;
      svg += `<line x1="${px.toFixed(1)}" y1="${pad.top}" x2="${px.toFixed(1)}" y2="${pad.top + plotH}" stroke="#f1f5f9" stroke-width="1" />`;
      svg += `<text x="${px.toFixed(1)}" y="${pad.top + plotH + 16}" text-anchor="middle" fill="#475569" font-size="10.5" class="mono">${esc(fmtAxis(xt))}</text>`;
    }

    // Axes frame
    svg += `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="#94a3b8" stroke-width="1.2" />`;
    svg += `<line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="#94a3b8" stroke-width="1.2" />`;

    // Smooth fitted curve
    if (curve.valid && typeof curve.predict === 'function') {
      const steps = 110;
      const pathPts = [];
      for (let i = 0; i <= steps; i++) {
        const frac = i / steps;
        let xVal;
        if (xMapper.isLog) {
          const l0 = Math.log10(xMapper.minX);
          const l1 = Math.log10(xMapper.maxX);
          xVal = Math.pow(10, l0 + frac * (l1 - l0));
        } else {
          xVal = xMapper.minX + frac * (xMapper.maxX - xMapper.minX);
        }
        const yVal = curve.predict(xVal);
        if (!Number.isFinite(yVal)) continue;
        const px = xMapper.mapX(xVal);
        const py = Math.max(pad.top - 4, Math.min(pad.top + plotH + 4, mapY(yVal)));
        pathPts.push(`${pathPts.length === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`);
      }
      if (pathPts.length > 1) {
        svg += `<path d="${pathPts.join(' ')}" fill="none" stroke="#9f1239" stroke-width="2.4" stroke-linecap="round" />`;
      }
    }

    // Replicate data points (clickable to exclude/include!)
    for (const pt of points) {
      if (xMapper.isLog && pt.conc <= 0) continue;
      const px = xMapper.mapX(pt.conc);
      const py = mapY(pt.observed);
      const isSelected = opts.selectedWellId === pt.wellId;
      const recStr = pt.pctRecovery !== null && Number.isFinite(pt.pctRecovery) ? `${pt.pctRecovery.toFixed(1)}%` : '—';
      const titleText = `${pt.wellId} (${pt.conc} ${opts.concUnit}) | Obs: ${fmtAxis(pt.observed)} | Fit: ${fmtAxis(pt.predicted)} | Recovery: ${recStr} | ${pt.excluded ? 'EXCLUDED — click to restore' : 'Included — click to exclude'}`;

      svg += `<g class="chart-point ${pt.excluded ? 'is-excluded' : 'is-included'}" data-well-id="${esc(pt.wellId)}" style="cursor:pointer">`;
      svg += `<title>${esc(titleText)}</title>`;
      if (isSelected) {
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="9.5" fill="none" stroke="#0284c7" stroke-width="2" />`;
      }
      if (pt.excluded) {
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5.5" fill="#fff1f2" stroke="#e11d48" stroke-width="1.8" />`;
        svg += `<line x1="${(px - 3).toFixed(1)}" y1="${(py - 3).toFixed(1)}" x2="${(px + 3).toFixed(1)}" y2="${(py + 3).toFixed(1)}" stroke="#e11d48" stroke-width="1.6" />`;
        svg += `<line x1="${(px + 3).toFixed(1)}" y1="${(py - 3).toFixed(1)}" x2="${(px - 3).toFixed(1)}" y2="${(py + 3).toFixed(1)}" stroke="#e11d48" stroke-width="1.6" />`;
      } else {
        const fill = pt.withinSpec === false ? '#d97706' : '#1d4ed8';
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5.2" fill="${fill}" stroke="#ffffff" stroke-width="1.5" />`;
      }
      // Subtle well label for excluded or out-of-spec points so users spot outliers instantly
      if (pt.excluded || pt.withinSpec === false) {
        svg += `<text x="${(px + 8).toFixed(1)}" y="${(py + 3).toFixed(1)}" fill="${pt.excluded ? '#e11d48' : '#b45309'}" font-size="9.5" font-weight="700" class="mono">${esc(pt.wellId)}</text>`;
      }
      svg += `</g>`;
    }

    // Axis Labels
    svg += `<text x="${pad.left + plotW / 2}" y="${height - 10}" text-anchor="middle" fill="#334155" font-size="11.5" font-weight="600">Standard Concentration (${esc(opts.concUnit)}${xMapper.isLog ? ', log₁₀ scale' : ', linear scale'})</text>`;
    svg += `<text x="16" y="${pad.top + plotH / 2}" text-anchor="middle" fill="#334155" font-size="11.5" font-weight="600" transform="rotate(-90 16 ${pad.top + plotH / 2})">${esc(opts.yLabel)}</text>`;

    // Fit badge inside top-left of plot area
    if (curve.valid) {
      svg += `<g transform="translate(${pad.left + 10}, ${pad.top + 8})">
        <rect x="0" y="0" width="206" height="40" rx="6" fill="rgba(255,255,255,0.92)" stroke="#e2e8f0" />
        <text x="8" y="15" fill="#0f172a" font-size="11" font-weight="700">${esc(curve.modelLabel)}</text>
        <text x="8" y="31" fill="#9f1239" font-size="11" font-weight="700" class="mono">R² = ${curve.r2.toFixed(4)} · RMSE = ${fmtAxis(curve.rmse)}</text>
      </g>`;
    }

    // Legend top-right
    svg += `<g transform="translate(${pad.left + plotW - 196}, ${pad.top - 16})">
      <circle cx="0" cy="4" r="4" fill="#1d4ed8" />
      <text x="8" y="7.5" fill="#475569" font-size="10">Included</text>
      <circle cx="62" cy="4" r="4" fill="#d97706" />
      <text x="70" y="7.5" fill="#475569" font-size="10">&gt;20% Bias</text>
      <circle cx="134" cy="4" r="4" fill="#fff1f2" stroke="#e11d48" stroke-width="1.4" />
      <text x="142" y="7.5" fill="#475569" font-size="10">Excluded</text>
    </g>`;

    svg += `</svg>`;
    return svg;
  }

  /**
   * Renders the synchronized Interactive Residual Plot SVG string.
   * mode: 'raw' (Observed - Fitted, ±2·RMSE band) | 'pct-error' (% Relative Error, ±15% QC band)
   */
  function renderResidualPlotSVG(curve, options) {
    const opts = {
      width: 620,
      height: 220,
      useLogX: true,
      residualMode: 'raw', // 'raw' | 'pct-error'
      concUnit: 'µg/mL',
      selectedWellId: null,
      ...(options || {}),
    };

    const { width, height, residualMode } = opts;
    const pad = { top: 20, right: 24, bottom: 44, left: 66 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    if (!curve || !curve.valid || !curve.points || curve.points.length === 0) {
      return `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Residual plot empty">
        <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" rx="8" />
        <text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#64748b" font-size="12.5">
          Residuals will appear once a valid standard curve is fitted.
        </text>
      </svg>`;
    }

    const points = curve.points;
    const xMapper = createXMapper(points, opts.useLogX, pad.left, plotW);

    const getVal = (pt) => (residualMode === 'pct-error' ? pt.pctError : pt.residual);
    const vals = points
      .filter((pt) => !(xMapper.isLog && pt.conc <= 0))
      .map(getVal)
      .filter((v) => v !== null && Number.isFinite(v));

    const maxAbsData = vals.length > 0 ? Math.max(...vals.map(Math.abs)) : 1;
    const bandHalf = residualMode === 'pct-error' ? 15 : Math.max(curve.rmse * 2, 1e-4);
    const maxAbs = Math.max(maxAbsData * 1.18, bandHalf * 1.3, 1e-4);
    const yTicks = niceTicks(-maxAbs, maxAbs, 5);
    const yMin = Math.min(-maxAbs, yTicks[0]);
    const yMax = Math.max(maxAbs, yTicks[yTicks.length - 1]);
    const ySpan = Math.max(yMax - yMin, 1e-6);
    const mapY = (v) => pad.top + plotH - ((v - yMin) / ySpan) * plotH;

    let svg = `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Interactive residual view">`;
    svg += `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`;

    // QC Acceptance Band (±15% or ±2·RMSE)
    const bandTop = Math.max(pad.top, mapY(bandHalf));
    const bandBot = Math.min(pad.top + plotH, mapY(-bandHalf));
    if (bandBot > bandTop) {
      svg += `<rect x="${pad.left}" y="${bandTop.toFixed(1)}" width="${plotW}" height="${(bandBot - bandTop).toFixed(1)}" fill="rgba(16, 185, 129, 0.09)" />`;
      svg += `<line x1="${pad.left}" y1="${bandTop.toFixed(1)}" x2="${pad.left + plotW}" y2="${bandTop.toFixed(1)}" stroke="#10b981" stroke-width="1" stroke-dasharray="4,3" />`;
      svg += `<line x1="${pad.left}" y1="${bandBot.toFixed(1)}" x2="${pad.left + plotW}" y2="${bandBot.toFixed(1)}" stroke="#10b981" stroke-width="1" stroke-dasharray="4,3" />`;
    }

    // Y gridlines & labels
    for (const yt of yTicks) {
      const py = mapY(yt);
      const isZero = Math.abs(yt) < 1e-9;
      svg += `<line x1="${pad.left}" y1="${py.toFixed(1)}" x2="${pad.left + plotW}" y2="${py.toFixed(1)}" stroke="${isZero ? '#475569' : '#e2e8f0'}" stroke-width="${isZero ? '1.3' : '1'}" />`;
      const label = residualMode === 'pct-error' ? `${yt > 0 ? '+' : ''}${yt.toFixed(0)}%` : `${yt > 0 ? '+' : ''}${fmtAxis(yt)}`;
      svg += `<text x="${pad.left - 8}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" fill="#475569" font-size="10" class="mono">${esc(label)}</text>`;
    }

    // X ticks
    for (const xt of xMapper.ticks) {
      const px = xMapper.mapX(xt);
      if (px < pad.left - 1 || px > pad.left + plotW + 1) continue;
      svg += `<line x1="${px.toFixed(1)}" y1="${pad.top}" x2="${px.toFixed(1)}" y2="${pad.top + plotH}" stroke="#f1f5f9" stroke-width="1" />`;
      svg += `<text x="${px.toFixed(1)}" y="${pad.top + plotH + 15}" text-anchor="middle" fill="#475569" font-size="10" class="mono">${esc(fmtAxis(xt))}</text>`;
    }

    // Zero baseline explicitly drawn
    const zeroY = mapY(0);
    svg += `<line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${pad.left + plotW}" y2="${zeroY.toFixed(1)}" stroke="#475569" stroke-width="1.2" />`;
    svg += `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="#94a3b8" stroke-width="1.2" />`;
    svg += `<line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="#94a3b8" stroke-width="1.2" />`;

    // Residual stems & clickable replicate markers
    for (const pt of points) {
      if (xMapper.isLog && pt.conc <= 0) continue;
      const v = getVal(pt);
      if (v === null || !Number.isFinite(v)) continue;
      const px = xMapper.mapX(pt.conc);
      const py = mapY(v);
      const isSelected = opts.selectedWellId === pt.wellId;
      const outsideBand = Math.abs(v) > bandHalf;
      const valStr = residualMode === 'pct-error' ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}%` : `${v >= 0 ? '+' : ''}${fmtAxis(v)}`;
      const titleText = `${pt.wellId} (${pt.conc} ${opts.concUnit}) | Residual: ${valStr} | ${pt.excluded ? 'EXCLUDED — click to restore' : 'Click to exclude replicate'}`;

      svg += `<g class="chart-point ${pt.excluded ? 'is-excluded' : 'is-included'}" data-well-id="${esc(pt.wellId)}" style="cursor:pointer">`;
      svg += `<title>${esc(titleText)}</title>`;
      svg += `<line x1="${px.toFixed(1)}" y1="${zeroY.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="${pt.excluded ? '#fda4af' : outsideBand ? '#f59e0b' : '#94a3b8'}" stroke-width="1.4" ${pt.excluded ? 'stroke-dasharray="3,2"' : ''} />`;
      if (isSelected) {
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="9" fill="none" stroke="#0284c7" stroke-width="2" />`;
      }
      if (pt.excluded) {
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="#fff1f2" stroke="#e11d48" stroke-width="1.7" />`;
        svg += `<line x1="${(px - 2.8).toFixed(1)}" y1="${(py - 2.8).toFixed(1)}" x2="${(px + 2.8).toFixed(1)}" y2="${(py + 2.8).toFixed(1)}" stroke="#e11d48" stroke-width="1.5" />`;
        svg += `<line x1="${(px + 2.8).toFixed(1)}" y1="${(py - 2.8).toFixed(1)}" x2="${(px - 2.8).toFixed(1)}" y2="${(py + 2.8).toFixed(1)}" stroke="#e11d48" stroke-width="1.5" />`;
      } else {
        svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4.8" fill="${outsideBand ? '#d97706' : '#0f766e'}" stroke="#ffffff" stroke-width="1.4" />`;
      }
      if (pt.excluded || outsideBand) {
        svg += `<text x="${(px + 7).toFixed(1)}" y="${(py + 3).toFixed(1)}" fill="${pt.excluded ? '#e11d48' : '#b45309'}" font-size="9" font-weight="700" class="mono">${esc(pt.wellId)}</text>`;
      }
      svg += `</g>`;
    }

    const yTitle = residualMode === 'pct-error' ? 'Residual (% Bias)' : 'Residual (Obs − Fit)';
    const bandLabel = residualMode === 'pct-error' ? '±15% QC band' : '±2·RMSE band';
    svg += `<text x="${pad.left + plotW - 6}" y="${bandTop + 12}" text-anchor="end" fill="#047857" font-size="9.5" font-weight="600">${esc(bandLabel)}</text>`;
    svg += `<text x="${pad.left + plotW / 2}" y="${height - 8}" text-anchor="middle" fill="#475569" font-size="11" font-weight="600">Standard Concentration (${esc(opts.concUnit)}) — click any point to toggle exclusion</text>`;
    svg += `<text x="15" y="${pad.top + plotH / 2}" text-anchor="middle" fill="#475569" font-size="11" font-weight="600" transform="rotate(-90 15 ${pad.top + plotH / 2})">${esc(yTitle)}</text>`;

    svg += `</svg>`;
    return svg;
  }

  /**
   * Renders a Sample Group Bar + Individual Replicate Dot Chart (Mean ± SD).
   * Clicking any individual replicate dot toggles exclusion for that well!
   */
  function renderGroupBarChartSVG(groupSummaries, options) {
    const opts = {
      width: 900,
      height: 300,
      metric: 'conc', // 'conc' | 'integrated' | 'mean'
      yLabel: 'Interpolated Conc (µg/mL)',
      ...(options || {}),
    };

    const groups = (groupSummaries || []).filter((g) => g.role !== 'blank' && g.nTotal > 0);
    const { width, height } = opts;
    if (groups.length === 0) {
      return `<svg viewBox="0 0 ${width} ${height}" class="chart-svg"><rect width="${width}" height="${height}" fill="#fff" /><text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#64748b" font-size="13">No sample or control groups loaded.</text></svg>`;
    }

    const pad = { top: 24, right: 20, bottom: 92, left: 66 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const getGroupMean = (g) => {
      if (opts.metric === 'mean') return g.meanWholeCellMean;
      if (opts.metric === 'integrated') return g.meanWholeCellInt;
      return g.meanConc !== null ? g.meanConc : g.meanActive;
    };
    const getGroupSD = (g) => {
      if (opts.metric === 'mean') return g.sdWholeCellMean;
      if (opts.metric === 'integrated') return g.sdWholeCellInt;
      return g.meanConc !== null ? g.sdConc : g.sdActive;
    };
    const getWellVal = (w) => {
      if (opts.metric === 'mean') return w.netMeanIntensity;
      if (opts.metric === 'integrated') return w.netIntegratedIntensity;
      return w.interpolatedConc !== null ? w.interpolatedConc : w.activeResponse;
    };

    let maxY = 1e-3;
    for (const g of groups) {
      maxY = Math.max(maxY, (getGroupMean(g) || 0) + (getGroupSD(g) || 0));
      for (const w of g.wells) {
        const v = getWellVal(w);
        if (Number.isFinite(v)) maxY = Math.max(maxY, v);
      }
    }
    const yTicks = niceTicks(0, maxY * 1.12, 5);
    const yMax = Math.max(maxY * 1.12, yTicks[yTicks.length - 1] || maxY);
    const mapY = (v) => pad.top + plotH - (Math.max(0, v) / Math.max(yMax, 1e-6)) * plotH;

    let svg = `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Sample group summary chart">`;
    svg += `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`;

    for (const yt of yTicks) {
      const py = mapY(yt);
      svg += `<line x1="${pad.left}" y1="${py.toFixed(1)}" x2="${pad.left + plotW}" y2="${py.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />`;
      svg += `<text x="${pad.left - 8}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" fill="#475569" font-size="10" class="mono">${esc(fmtAxis(yt))}</text>`;
    }

    svg += `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="#94a3b8" stroke-width="1.2" />`;
    svg += `<line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="#94a3b8" stroke-width="1.2" />`;

    const slotW = plotW / groups.length;
    const barW = Math.min(34, Math.max(12, slotW * 0.58));

    const roleFill = {
      negative: '#0f766e',
      positive: '#d97706',
      sample: '#9f1239',
    };

    groups.forEach((g, idx) => {
      const cx = pad.left + slotW * (idx + 0.5);
      const val = Math.max(0, getGroupMean(g) || 0);
      const sd = Math.max(0, getGroupSD(g) || 0);
      const barTop = mapY(val);
      const barH = Math.max(0, pad.top + plotH - barTop);
      const fill = roleFill[g.role] || '#9f1239';

      svg += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${barTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${fill}" fill-opacity="0.22" stroke="${fill}" stroke-width="1.3" />`;

      // Error bar (Mean ± SD)
      if (g.nValid >= 2 && sd > 0) {
        const yHi = mapY(val + sd);
        const yLo = mapY(Math.max(0, val - sd));
        svg += `<line x1="${cx.toFixed(1)}" y1="${yHi.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yLo.toFixed(1)}" stroke="#334155" stroke-width="1.2" />`;
        svg += `<line x1="${(cx - 4).toFixed(1)}" y1="${yHi.toFixed(1)}" x2="${(cx + 4).toFixed(1)}" y2="${yHi.toFixed(1)}" stroke="#334155" stroke-width="1.2" />`;
        svg += `<line x1="${(cx - 4).toFixed(1)}" y1="${yLo.toFixed(1)}" x2="${(cx + 4).toFixed(1)}" y2="${yLo.toFixed(1)}" stroke="#334155" stroke-width="1.2" />`;
      }

      // Individual well replicate dots (clickable to toggle exclude!)
      const nW = g.wells.length;
      g.wells.forEach((w, wi) => {
        const wv = getWellVal(w);
        if (!Number.isFinite(wv)) return;
        const jitter = nW > 1 ? ((wi / (nW - 1)) - 0.5) * Math.min(barW * 0.72, 16) : 0;
        const px = cx + jitter;
        const py = mapY(wv);
        const title = `${w.wellId} (${g.group}): ${fmtAxis(wv)} | ${w.excluded ? 'EXCLUDED — click to restore' : 'Click to exclude replicate'}`;
        svg += `<g class="chart-point" data-well-id="${esc(w.wellId)}" style="cursor:pointer"><title>${esc(title)}</title>`;
        if (w.excluded) {
          svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4.2" fill="#fff1f2" stroke="#e11d48" stroke-width="1.4" />`;
          svg += `<line x1="${(px - 2.3).toFixed(1)}" y1="${(py - 2.3).toFixed(1)}" x2="${(px + 2.3).toFixed(1)}" y2="${(py + 2.3).toFixed(1)}" stroke="#e11d48" stroke-width="1.3" />`;
          svg += `<line x1="${(px + 2.3).toFixed(1)}" y1="${(py - 2.3).toFixed(1)}" x2="${(px - 2.3).toFixed(1)}" y2="${(py + 2.3).toFixed(1)}" stroke="#e11d48" stroke-width="1.3" />`;
        } else {
          svg += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.6" fill="${fill}" stroke="#ffffff" stroke-width="1" />`;
        }
        svg += `</g>`;
      });

      // Rotated X-axis group label
      const shortName = g.group.length > 20 ? `${g.group.slice(0, 19)}…` : g.group;
      svg += `<text x="${cx.toFixed(1)}" y="${pad.top + plotH + 12}" text-anchor="end" fill="#334155" font-size="10" transform="rotate(-38 ${cx.toFixed(1)} ${pad.top + plotH + 12})">${esc(shortName)}</text>`;
    });

    svg += `<text x="16" y="${pad.top + plotH / 2}" text-anchor="middle" fill="#334155" font-size="11.5" font-weight="600" transform="rotate(-90 16 ${pad.top + plotH / 2})">${esc(opts.yLabel)}</text>`;
    svg += `</svg>`;
    return svg;
  }

  const api = {
    niceTicks,
    fmtAxis,
    renderStandardCurveSVG,
    renderResidualPlotSVG,
    renderGroupBarChartSVG,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChromaQuant = root.ChromaQuant || {};
    root.ChromaQuant.Charts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
