/**
 * CrystalPlate — Zero-Dependency Publication-Grade SVG Charts
 *
 * Renders:
 *  - Single-well Stain OD Histogram with live segmentation threshold marker
 *  - Group Comparison Bar + SD + Individual Well Replicate Dot Plot with Welch's t-test stars
 *  - Semi-Log 4PL Hill Dose-Response Curve with IC50 & R² annotation
 *  - Colony Equivalent Diameter Distribution Histogram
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

  function niceStep(maxVal, targetTicks) {
    if (!Number.isFinite(maxVal) || maxVal <= 0) return 1;
    const raw = maxVal / Math.max(2, targetTicks || 5);
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const frac = raw / pow;
    let nice = 1;
    if (frac <= 1.2) nice = 1;
    else if (frac <= 2.2) nice = 2;
    else if (frac <= 5.2) nice = 5;
    else nice = 10;
    return nice * pow;
  }

  function fmtNum(v, decimals) {
    if (v == null || !Number.isFinite(v)) return '—';
    const d = decimals != null ? decimals : Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
    return Number(v).toFixed(d);
  }

  /**
   * Renders an OD histogram for a single well with shaded foreground bins and threshold line.
   */
  function renderWellHistogramSvg(well, thresholdUsed) {
    const W = 380;
    const H = 148;
    const pad = { top: 14, right: 14, bottom: 28, left: 36 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    if (!well || !well.odHist64) {
      return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#64748b" font-size="12">Select a well to view its Stain OD distribution</text></svg>`;
    }

    const hist = well.odHist64;
    const maxOD = well.histMaxOD || 1.6;
    const nBins = hist.length;

    // Use sqrt-scaled counts slightly or linear capped at 98% so small colony peaks remain visible next to large background peak
    let maxBin = 1;
    for (let i = 0; i < nBins; i++) {
      if (hist[i] > maxBin) maxBin = hist[i];
    }
    const useLog = maxBin > 0 && hist[0] + hist[1] > well.roiPixels * 0.45;
    const maxY = useLog ? Math.log10(maxBin + 1) : maxBin;

    const barW = pw / nBins;
    let bars = '';
    for (let i = 0; i < nBins; i++) {
      const cnt = hist[i];
      if (cnt <= 0) continue;
      const val = useLog ? Math.log10(cnt + 1) : cnt;
      const bh = Math.max(1, (val / maxY) * ph);
      const bx = pad.left + i * barW;
      const by = pad.top + ph - bh;
      const binOdMid = ((i + 0.5) / nBins) * maxOD;
      const isFg = binOdMid >= thresholdUsed;
      const fill = isFg ? '#0f766e' : '#cbd5e1';
      bars += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(1, barW - 0.6).toFixed(1)}" height="${bh.toFixed(1)}" fill="${fill}"><title>OD ${binOdMid.toFixed(2)}: ${cnt} px</title></rect>`;
    }

    const tx = pad.left + Math.max(0, Math.min(1, thresholdUsed / maxOD)) * pw;
    const ticks = [0, 0.4, 0.8, 1.2, 1.6];
    let xTicks = '';
    for (const t of ticks) {
      const x = pad.left + (t / maxOD) * pw;
      xTicks += `<line x1="${x.toFixed(1)}" y1="${pad.top + ph}" x2="${x.toFixed(1)}" y2="${pad.top + ph + 4}" stroke="#94a3b8" stroke-width="1"/>`;
      xTicks += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#64748b" font-size="10" font-family="var(--font-mono)">${t.toFixed(1)}</text>`;
    }

    return `
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Well ${esc(well.id)} stain optical density histogram">
        <rect x="${pad.left}" y="${pad.top}" width="${pw}" height="${ph}" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1"/>
        ${bars}
        <line x1="${tx.toFixed(1)}" y1="${pad.top}" x2="${tx.toFixed(1)}" y2="${pad.top + ph}" stroke="#d97706" stroke-width="1.8" stroke-dasharray="4 3"/>
        <text x="${Math.min(W - 56, Math.max(pad.left + 4, tx + 4)).toFixed(1)}" y="${pad.top + 11}" fill="#b45309" font-size="10" font-weight="700" font-family="var(--font-mono)">T=${thresholdUsed.toFixed(2)}</text>
        <line x1="${pad.left}" y1="${pad.top + ph}" x2="${pad.left + pw}" y2="${pad.top + ph}" stroke="#94a3b8" stroke-width="1"/>
        ${xTicks}
        <text x="${pad.left + pw / 2}" y="${H - 1}" text-anchor="middle" fill="#475569" font-size="9.5" font-weight="600">Stain Optical Density (OD)${useLog ? ' · log₁₀ px' : ''}</text>
      </svg>
    `;
  }

  /**
   * Renders Group Comparison Bar + SD + Individual Well Replicate Dots + Welch significance stars.
   */
  function renderGroupComparisonSvg(stats, metricKey, metricLabel, unit) {
    const W = 560;
    const H = 290;
    const pad = { top: 28, right: 20, bottom: 64, left: 60 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    const groups = stats && stats.groups ? stats.groups : [];
    if (!groups.length) {
      return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#64748b" font-size="13">Assign groups or load a plate image to view group comparisons.</text></svg>`;
    }

    let maxVal = 0;
    for (const g of groups) {
      const m = g.activeMetricMean != null ? g.activeMetricMean : 0;
      const sd = g.activeMetricSD || 0;
      if (m + sd > maxVal) maxVal = m + sd;
      for (const v of g.activeMetricValues || []) {
        if (v > maxVal) maxVal = v;
      }
    }
    if (maxVal <= 0) maxVal = 10;
    const step = niceStep(maxVal * 1.15, 5);
    const yMax = Math.ceil((maxVal * 1.15) / step) * step;

    const toY = (v) => pad.top + ph - (Math.max(0, v) / yMax) * ph;

    // Horizontal gridlines & Y ticks
    let grid = '';
    for (let yv = 0; yv <= yMax + 1e-9; yv += step) {
      const y = toY(yv);
      grid += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${pad.left + pw}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>`;
      grid += `<text x="${pad.left - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10.5" font-family="var(--font-mono)">${fmtNum(yv, yMax >= 50 ? 0 : yMax >= 5 ? 1 : 2)}</text>`;
    }

    const slotW = pw / groups.length;
    const barW = Math.min(54, slotW * 0.56);
    let bars = '';

    groups.forEach((g, idx) => {
      const cx = pad.left + (idx + 0.5) * slotW;
      const meanVal = g.activeMetricMean != null ? g.activeMetricMean : 0;
      const sdVal = g.activeMetricSD || 0;
      const yBar = toY(meanVal);
      const yZero = toY(0);
      const bh = Math.max(0, yZero - yBar);

      const isCtrl = g.role === 'control';
      const fill = isCtrl ? '#0f766e' : '#0284c7';
      const fillSoft = isCtrl ? 'rgba(15, 118, 110, 0.22)' : 'rgba(2, 132, 199, 0.22)';

      bars += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${yBar.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${fillSoft}" stroke="${fill}" stroke-width="1.6"><title>${esc(g.condition)}: Mean ${fmtNum(meanVal)} ± ${fmtNum(sdVal)} ${esc(unit || '')} (n=${g.n})</title></rect>`;

      // SD error bar when n >= 2
      if (g.n >= 2 && sdVal > 0) {
        const yTop = toY(meanVal + sdVal);
        const yBot = toY(Math.max(0, meanVal - sdVal));
        const cap = Math.min(10, barW * 0.24);
        bars += `<line x1="${cx.toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="#1e293b" stroke-width="1.4"/>`;
        bars += `<line x1="${(cx - cap).toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${(cx + cap).toFixed(1)}" y2="${yTop.toFixed(1)}" stroke="#1e293b" stroke-width="1.4"/>`;
        bars += `<line x1="${(cx - cap).toFixed(1)}" y1="${yBot.toFixed(1)}" x2="${(cx + cap).toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="#1e293b" stroke-width="1.4"/>`;
      }

      // Individual well replicate dots
      const wells = g.wells || [];
      wells.forEach((w, wi) => {
        const val = w[metricKey];
        if (val == null || !Number.isFinite(val)) return;
        const spread = wells.length > 1 ? ((wi / (wells.length - 1)) - 0.5) * Math.min(24, barW * 0.55) : 0;
        const dx = cx + spread;
        const dy = toY(val);
        bars += `<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="3.6" fill="#ffffff" stroke="${fill}" stroke-width="1.8"><title>Well ${esc(w.id)} (${esc(g.condition)}): ${fmtNum(val)} ${esc(unit || '')}</title></circle>`;
      });

      // Significance stars or Ref label above bar
      const topAnnotY = Math.max(pad.top + 10, toY(Math.max(meanVal + sdVal, ...(g.activeMetricValues || [meanVal]))) - 8);
      if (g.welch && g.welch.stars && g.welch.stars !== '—') {
        const starColor = g.welch.stars === 'Ref' ? '#0f766e' : g.welch.stars === 'ns' ? '#94a3b8' : '#b45309';
        bars += `<text x="${cx.toFixed(1)}" y="${topAnnotY.toFixed(1)}" text-anchor="middle" fill="${starColor}" font-size="10.5" font-weight="700" font-family="var(--font-mono)">${esc(g.welch.stars)}</text>`;
      }

      // X-axis condition label (truncate neatly if long)
      const shortLbl = g.condition.length > 15 ? g.condition.slice(0, 14) + '…' : g.condition;
      bars += `<text x="${cx.toFixed(1)}" y="${pad.top + ph + 16}" text-anchor="middle" fill="#1e293b" font-size="10.5" font-weight="600">${esc(shortLbl)}</text>`;
      bars += `<text x="${cx.toFixed(1)}" y="${pad.top + ph + 30}" text-anchor="middle" fill="#64748b" font-size="9.5" font-family="var(--font-mono)">n=${g.n}</text>`;
    });

    return `
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Group comparison chart for ${esc(metricLabel)}">
        ${grid}
        <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + ph}" stroke="#94a3b8" stroke-width="1.2"/>
        <line x1="${pad.left}" y1="${pad.top + ph}" x2="${pad.left + pw}" y2="${pad.top + ph}" stroke="#94a3b8" stroke-width="1.2"/>
        ${bars}
        <text transform="rotate(-90)" x="${-(pad.top + ph / 2)}" y="16" text-anchor="middle" fill="#334155" font-size="11" font-weight="600">${esc(metricLabel)}${unit ? ` (${esc(unit)})` : ''}</text>
      </svg>
    `;
  }

  /**
   * Renders Semi-Log 4PL Dose-Response curve with IC50 callout and individual well dots.
   */
  function renderDoseResponseSvg(stats) {
    const W = 540;
    const H = 290;
    const pad = { top: 26, right: 24, bottom: 52, left: 56 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    const points = stats && stats.dosePoints ? stats.dosePoints : [];
    const posPoints = points.filter((p) => p.dose > 0);
    const fit = stats ? stats.doseResponse : null;
    const unit = stats && stats.doseUnit ? stats.doseUnit : 'dose';

    if (posPoints.length < 2) {
      return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2 - 6}" text-anchor="middle" fill="#64748b" font-size="12.5">Enter numeric doses for ≥3 concentrations in the Plate Map</text><text x="${W / 2}" y="${H / 2 + 12}" text-anchor="middle" fill="#94a3b8" font-size="11">to plot the semi-log dose–response curve and estimate IC₅₀.</text></svg>`;
    }

    const minPos = Math.min(...posPoints.map((p) => p.dose));
    const maxPos = Math.max(...posPoints.map((p) => p.dose));
    const logMin = Math.log10(minPos) - 0.45;
    const logMax = Math.log10(maxPos) + 0.35;
    const zeroLogX = logMin - 0.35;
    const hasZero = points.some((p) => p.dose === 0);
    const xDomainMin = hasZero ? zeroLogX - 0.15 : logMin;

    const allVals = points.map((p) => p.value);
    const yMax = Math.max(115, Math.ceil((Math.max(...allVals) * 1.12) / 20) * 20);

    const toX = (logD) => pad.left + ((logD - xDomainMin) / (logMax - xDomainMin)) * pw;
    const toY = (v) => pad.top + ph - (Math.max(0, Math.min(yMax, v)) / yMax) * ph;

    // Y gridlines
    let grid = '';
    const yStep = yMax > 140 ? 40 : 25;
    for (let yv = 0; yv <= yMax; yv += yStep) {
      const y = toY(yv);
      grid += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${pad.left + pw}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>`;
      grid += `<text x="${pad.left - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10.5" font-family="var(--font-mono)">${yv}</text>`;
    }

    // X ticks (unique doses)
    const uniqueDoses = Array.from(new Set(points.map((p) => p.dose))).sort((a, b) => a - b);
    let xTicks = '';
    for (const d of uniqueDoses) {
      const lx = d === 0 ? zeroLogX : Math.log10(d);
      const x = toX(lx);
      xTicks += `<line x1="${x.toFixed(1)}" y1="${pad.top + ph}" x2="${x.toFixed(1)}" y2="${pad.top + ph + 4}" stroke="#94a3b8" stroke-width="1"/>`;
      xTicks += `<text x="${x.toFixed(1)}" y="${pad.top + ph + 18}" text-anchor="middle" fill="#475569" font-size="10" font-family="var(--font-mono)">${d === 0 ? '0' : d}</text>`;
    }

    // Fitted 4PL curve path
    let curveEl = '';
    let ic50El = '';
    if (fit && fit.curvePoints && fit.curvePoints.length) {
      const dPath = fit.curvePoints
        .filter((pt) => pt.logDose >= logMin - 0.1 && pt.logDose <= logMax)
        .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(pt.logDose).toFixed(1)} ${toY(pt.value).toFixed(1)}`)
        .join(' ');
      curveEl = `<path d="${dPath}" fill="none" stroke="#0f766e" stroke-width="2.4" stroke-linecap="round"/>`;

      if (fit.logIc50 >= logMin && fit.logIc50 <= logMax) {
        const ix = toX(fit.logIc50);
        const midYVal = (fit.top + fit.bottom) / 2;
        const iy = toY(midYVal);
        ic50El += `<line x1="${pad.left}" y1="${iy.toFixed(1)}" x2="${ix.toFixed(1)}" y2="${iy.toFixed(1)}" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 3"/>`;
        ic50El += `<line x1="${ix.toFixed(1)}" y1="${iy.toFixed(1)}" x2="${ix.toFixed(1)}" y2="${pad.top + ph}" stroke="#d97706" stroke-width="1.3" stroke-dasharray="4 3"/>`;
        ic50El += `<circle cx="${ix.toFixed(1)}" cy="${iy.toFixed(1)}" r="4.5" fill="#d97706" stroke="#ffffff" stroke-width="1.5"/>`;
      }

      const icStr = fit.ic50 >= 100 ? fit.ic50.toFixed(1) : fit.ic50 >= 10 ? fit.ic50.toFixed(2) : fit.ic50.toFixed(3);
      ic50El += `
        <g transform="translate(${pad.left + pw - 168}, ${pad.top + 6})">
          <rect width="162" height="46" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
          <text x="10" y="18" fill="#0f766e" font-size="11.5" font-weight="700" font-family="var(--font-mono)">IC₅₀ = ${esc(icStr)} ${esc(unit)}</text>
          <text x="10" y="35" fill="#475569" font-size="10" font-family="var(--font-mono)">R² = ${fit.r2.toFixed(3)} · Hill = ${fit.hillSlope.toFixed(2)}</text>
        </g>
      `;
    }

    // Plot individual well dots
    let dots = '';
    for (const p of points) {
      const lx = p.dose === 0 ? zeroLogX : Math.log10(p.dose);
      const x = toX(lx);
      const y = toY(p.value);
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.2" fill="#0284c7" fill-opacity="0.88" stroke="#ffffff" stroke-width="1.5"><title>Well ${esc(p.wellId)} (${p.dose} ${esc(unit)}): ${fmtNum(p.value, 1)}%</title></circle>`;
    }

    const yAxisTitle = stats.doseMetricKey === 'areaPct' ? 'Stained Area (%)' : 'Normalized Survival (%)';

    return `
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Semi-log dose response curve">
        ${grid}
        <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + ph}" stroke="#94a3b8" stroke-width="1.2"/>
        <line x1="${pad.left}" y1="${pad.top + ph}" x2="${pad.left + pw}" y2="${pad.top + ph}" stroke="#94a3b8" stroke-width="1.2"/>
        ${curveEl}
        ${ic50El}
        ${dots}
        ${xTicks}
        <text x="${pad.left + pw / 2}" y="${H - 8}" text-anchor="middle" fill="#334155" font-size="11" font-weight="600">Concentration / Dose (${esc(unit)}, log₁₀ scale)</text>
        <text transform="rotate(-90)" x="${-(pad.top + ph / 2)}" y="16" text-anchor="middle" fill="#334155" font-size="11" font-weight="600">${esc(yAxisTitle)}</text>
      </svg>
    `;
  }

  /**
   * Renders Colony Equivalent Diameter (mm) histogram across colonies.
   */
  function renderColonySizeHistSvg(colonies) {
    const W = 520;
    const H = 195;
    const pad = { top: 18, right: 18, bottom: 40, left: 46 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    if (!colonies || !colonies.length) {
      return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#64748b" font-size="12">No discrete colonies detected with current filter settings.</text></svg>`;
    }

    const diams = colonies.map((c) => c.equivDiameterMm).filter((d) => Number.isFinite(d) && d > 0);
    diams.sort((a, b) => a - b);
    const maxD = Math.max(1, diams[diams.length - 1] * 1.05);
    const nBins = 20;
    const counts = new Uint32Array(nBins);
    for (const d of diams) {
      const b = Math.min(nBins - 1, Math.floor((d / maxD) * nBins));
      counts[b]++;
    }
    const maxC = Math.max(1, ...counts);
    const barW = pw / nBins;

    let bars = '';
    for (let i = 0; i < nBins; i++) {
      if (!counts[i]) continue;
      const bh = (counts[i] / maxC) * ph;
      const x = pad.left + i * barW;
      const y = pad.top + ph - bh;
      const d0 = (i / nBins) * maxD;
      const d1 = ((i + 1) / nBins) * maxD;
      bars += `<rect x="${(x + 1).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, barW - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="#0f766e" fill-opacity="0.78"><title>${d0.toFixed(2)}–${d1.toFixed(2)} mm: ${counts[i]} colonies</title></rect>`;
    }

    const median = diams[Math.floor(diams.length / 2)];
    const medX = pad.left + (median / maxD) * pw;

    let xTicks = '';
    const tickCount = 5;
    for (let i = 0; i <= tickCount; i++) {
      const v = (maxD * i) / tickCount;
      const x = pad.left + (i / tickCount) * pw;
      xTicks += `<line x1="${x.toFixed(1)}" y1="${pad.top + ph}" x2="${x.toFixed(1)}" y2="${pad.top + ph + 4}" stroke="#94a3b8" stroke-width="1"/>`;
      xTicks += `<text x="${x.toFixed(1)}" y="${pad.top + ph + 16}" text-anchor="middle" fill="#64748b" font-size="10" font-family="var(--font-mono)">${v.toFixed(1)}</text>`;
    }

    return `
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Colony equivalent diameter distribution">
        <rect x="${pad.left}" y="${pad.top}" width="${pw}" height="${ph}" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1"/>
        ${bars}
        <line x1="${medX.toFixed(1)}" y1="${pad.top}" x2="${medX.toFixed(1)}" y2="${pad.top + ph}" stroke="#d97706" stroke-width="1.6" stroke-dasharray="4 3"/>
        <text x="${Math.min(W - 92, medX + 5).toFixed(1)}" y="${pad.top + 13}" fill="#b45309" font-size="10" font-weight="700" font-family="var(--font-mono)">Med ${median.toFixed(2)} mm</text>
        ${xTicks}
        <text x="${pad.left + pw / 2}" y="${H - 6}" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600">Colony Equivalent Diameter (mm)</text>
        <text transform="rotate(-90)" x="${-(pad.top + ph / 2)}" y="15" text-anchor="middle" fill="#334155" font-size="10.5" font-weight="600">Count</text>
      </svg>
    `;
  }

  const api = {
    renderWellHistogramSvg,
    renderGroupComparisonSvg,
    renderDoseResponseSvg,
    renderColonySizeHistSvg,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.Charts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
