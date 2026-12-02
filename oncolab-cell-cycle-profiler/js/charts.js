/**
 * OncoLab Studio — High-DPI Canvas & Exportable Vector SVG Scientific Charts
 * Zero external charting CDN dependencies — renders crisp scientific plots offline and in any browser.
 */
(function (root) {
  'use strict';

  const CURVE_PALETTE = ['#0d9488', '#2563eb', '#ea580c', '#9333ea', '#e11d48', '#16a34a'];

  function setupCanvas(canvas, w, h) {
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  function themeColors(dark) {
    return dark
      ? { bg: '#0f172a', fg: '#e2e8f0', muted: '#94a3b8', grid: '#1e293b', axis: '#475569' }
      : { bg: '#ffffff', fg: '#0f172a', muted: '#475569', grid: '#e2e8f0', axis: '#94a3b8' };
  }

  function drawDnaCalibrationChart(canvas, cal, dark) {
    if (!canvas || !cal || !cal.curve) return;
    const W = Math.max(480, canvas.parentElement ? canvas.parentElement.clientWidth - 8 : 680);
    const H = 310;
    const ctx = setupCanvas(canvas, W, H);
    const th = themeColors(dark);
    const pad = { l: 54, r: 22, t: 32, b: 44 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);

    const xs = cal.curve.x;
    const dens = cal.curve.density;
    const kde = cal.curve.kde;
    const g1 = cal.curve.gmmG1;
    const g2 = cal.curve.gmmG2;
    const xMax = xs[xs.length - 1] || 3.2;
    const yMax = Math.max(0.1, ...dens, ...kde, ...g1, ...g2) * 1.12;

    const sx = (x) => pad.l + (x / xMax) * pw;
    const sy = (y) => pad.t + ph - (y / yMax) * ph;

    // Grid & axes
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let t = 0; t <= 3.0; t += 0.5) {
      const gx = sx(t);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(t.toFixed(1), gx, pad.t + ph + 16);
    }

    // Histogram bars
    const bw = pw / xs.length;
    ctx.fillStyle = dark ? 'rgba(148,163,184,0.32)' : 'rgba(148,163,184,0.45)';
    for (let i = 0; i < xs.length; i++) {
      const bx = sx(xs[i]) - bw * 0.45;
      const by = sy(dens[i]);
      ctx.fillRect(bx, by, Math.max(1, bw * 0.9), pad.t + ph - by);
    }

    const drawLine = (arr, color, width, dash) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      for (let i = 0; i < xs.length; i++) {
        const px = sx(xs[i]);
        const py = sy(arr[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    };

    drawLine(kde, dark ? '#f8fafc' : '#0f172a', 2.0);
    drawLine(g1, '#2563eb', 1.8, [5, 3]);
    drawLine(g2, '#ea580c', 1.8, [5, 3]);

    // Vertical peak anchors (G1 = 1.0, G2)
    const drawMarker = (xVal, col, label) => {
      const px = sx(xVal);
      ctx.save();
      ctx.strokeStyle = col;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, pad.t);
      ctx.lineTo(px, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(label, px + 4, pad.t + 14);
      ctx.restore();
    };
    drawMarker(1.0, '#2563eb', 'G0/G1 (1.0)');
    drawMarker(cal.g2ToG1Ratio || 2.0, '#ea580c', `G2/M (${(cal.g2ToG1Ratio || 2.0).toFixed(2)})`);

    // Axis frame & labels
    ctx.strokeStyle = th.axis;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + ph);
    ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    ctx.fillStyle = th.fg;
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Reference-Well Calibrated DNA-Content Distribution (G1 = 1.0)', pad.l, 18);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Calibrated Relative DNA Content (Integrated DAPI / G1 Peak)', pad.l + pw / 2, H - 8);
  }

  function drawBivariateScatter(canvas, cells, opts, dark) {
    if (!canvas || !cells || !cells.length) return;
    const W = Math.max(460, canvas.parentElement ? canvas.parentElement.clientWidth - 8 : 640);
    const H = 340;
    const ctx = setupCanvas(canvas, W, H);
    const th = themeColors(dark);
    const pad = { l: 56, r: 22, t: 30, b: 44 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);

    const colors = (root.OncoLabProfiler && root.OncoLabProfiler.AnalysisEngine && root.OncoLabProfiler.AnalysisEngine.POPULATION_COLORS) || {};
    const yKey = opts.yKey || 'eduT';
    const xKey = opts.xKey || 'dnaNorm';
    const wellFilter = opts.wellFilter || 'ALL';

    const pts = [];
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (!c.qcPassed) continue;
      if (wellFilter !== 'ALL' && c.wellId !== wellFilter) continue;
      const xv = c[xKey];
      const yv = c[yKey];
      if (Number.isFinite(xv) && Number.isFinite(yv)) pts.push({ x: xv, y: yv, phase: c.phase, apop: c.apoptotic });
    }
    if (!pts.length) {
      ctx.fillStyle = th.muted;
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText('No QC-passed cells matching current filter.', pad.l + 20, pad.t + 40);
      return;
    }

    const xMin = xKey === 'dnaNorm' ? 0 : Math.min(...pts.map((p) => p.x));
    const xMax = xKey === 'dnaNorm' ? 3.2 : Math.max(...pts.map((p) => p.x)) * 1.05;
    const yMin = Math.min(0, ...pts.map((p) => p.y));
    const yMax = Math.max(1, ...pts.map((p) => p.y)) * 1.06;

    const sx = (x) => pad.l + ((Math.min(xMax, Math.max(xMin, x)) - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    const sy = (y) => pad.t + ph - ((Math.min(yMax, Math.max(yMin, y)) - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const yy = pad.t + (g / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, yy);
      ctx.lineTo(pad.l + pw, yy);
      ctx.stroke();
      const val = yMax - (g / 4) * (yMax - yMin);
      ctx.fillStyle = th.muted;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(val.toFixed(1), pad.l - 6, yy + 4);
    }
    for (let g = 0; g <= 6; g++) {
      const xx = pad.l + (g / 6) * pw;
      ctx.beginPath();
      ctx.moveTo(xx, pad.t);
      ctx.lineTo(xx, pad.t + ph);
      ctx.stroke();
      const val = xMin + (g / 6) * (xMax - xMin);
      ctx.fillStyle = th.muted;
      ctx.textAlign = 'center';
      ctx.fillText(val.toFixed(1), xx, pad.t + ph + 15);
    }

    // Subsample evenly up to 8,000 cells for crisp interactive 60fps canvas
    const step = Math.max(1, Math.floor(pts.length / 8000));
    ctx.globalAlpha = 0.62;
    for (let i = 0; i < pts.length; i += step) {
      const p = pts[i];
      ctx.fillStyle = opts.colorBy === 'apoptosis' ? (p.apop ? '#e11d48' : '#64748b') : colors[p.phase] || '#0d9488';
      ctx.fillRect(sx(p.x) - 1.4, sy(p.y) - 1.4, 2.8, 2.8);
    }
    ctx.globalAlpha = 1.0;

    // Threshold line overlay
    if (opts.yThreshold != null && Number.isFinite(opts.yThreshold)) {
      const ty = sy(opts.yThreshold);
      ctx.save();
      ctx.strokeStyle = '#e11d48';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, ty);
      ctx.lineTo(pad.l + pw, ty);
      ctx.stroke();
      ctx.fillStyle = '#e11d48';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`Threshold = ${opts.yThreshold.toFixed(2)}`, pad.l + pw - 6, ty - 5);
      ctx.restore();
    }

    // Frame & titles
    ctx.strokeStyle = th.axis;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + ph);
    ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    ctx.fillStyle = th.fg;
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`${opts.title || 'Bivariate Single-Cell Scatter'} (n=${pts.length.toLocaleString()})`, pad.l, 18);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(opts.xLabel || 'Calibrated Relative DNA Content (G1 = 1.0)', pad.l + pw / 2, H - 8);
  }

  function drawPharmacologyChart(canvas, pharm, dark) {
    if (!canvas || !pharm) return;
    const W = Math.max(500, canvas.parentElement ? canvas.parentElement.clientWidth - 8 : 720);
    const H = 340;
    const ctx = setupCanvas(canvas, W, H);
    const th = themeColors(dark);
    const pad = { l: 58, r: 24, t: 34, b: 48 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);

    const fits = (pharm.fits || []).filter((f) => f.fitSucceeded);
    if (!fits.length) {
      ctx.fillStyle = th.muted;
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText('No multi-concentration series (>=4 positive concentrations) available to plot.', pad.l + 10, pad.t + 40);
      return;
    }

    let minLog = Infinity;
    let maxLog = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const f of fits) {
      for (const c of f.curve.conc) {
        const lc = Math.log10(c);
        if (lc < minLog) minLog = lc;
        if (lc > maxLog) maxLog = lc;
      }
      for (const r of f.curve.resp) {
        if (r < yMin) yMin = r;
        if (r > yMax) yMax = r;
      }
      for (const p of f.observedPoints) {
        if (p.resp < yMin) yMin = p.resp;
        if (p.resp > yMax) yMax = p.resp;
      }
    }
    const yPad = Math.max(2, (yMax - yMin) * 0.1);
    yMin = Math.max(0, yMin - yPad);
    yMax = yMax + yPad;

    const sx = (c) => pad.l + ((Math.log10(c) - minLog) / Math.max(1e-6, maxLog - minLog)) * pw;
    const sy = (y) => pad.t + ph - ((y - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const yy = pad.t + (g / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, yy);
      ctx.lineTo(pad.l + pw, yy);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText((yMax - (g / 4) * (yMax - yMin)).toFixed(1), pad.l - 6, yy + 4);
    }
    for (let pwr = Math.ceil(minLog); pwr <= Math.floor(maxLog); pwr++) {
      const xx = sx(Math.pow(10, pwr));
      ctx.beginPath();
      ctx.moveTo(xx, pad.t);
      ctx.lineTo(xx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.pow(10, pwr)} µM`, xx, pad.t + ph + 16);
    }

    fits.forEach((f, idx) => {
      const col = CURVE_PALETTE[idx % CURVE_PALETTE.length];
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      for (let i = 0; i < f.curve.conc.length; i++) {
        const px = sx(f.curve.conc[i]);
        const py = sy(f.curve.resp[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      ctx.fillStyle = col;
      for (const p of f.observedPoints) {
        ctx.beginPath();
        ctx.arc(sx(p.conc), sy(p.resp), 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Legend
    let lx = pad.l;
    fits.slice(0, 6).forEach((f, idx) => {
      const col = CURVE_PALETTE[idx % CURVE_PALETTE.length];
      ctx.fillStyle = col;
      ctx.fillRect(lx, H - 18, 10, 10);
      ctx.fillStyle = th.fg;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      const lbl = `${f.compound} (${f.relativeEc50nM} nM)`;
      ctx.fillText(lbl, lx + 14, H - 9);
      lx += ctx.measureText(lbl).width + 28;
    });

    ctx.strokeStyle = th.axis;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + ph);
    ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    ctx.fillStyle = th.fg;
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Replicate-Aware 4PL Concentration-Response — ${pharm.endpoint} (Unit: Well Replicates)`, pad.l, 18);
  }

  function buildStackedTreatmentSvg(treatments) {
    const colors = (root.OncoLabProfiler && root.OncoLabProfiler.AnalysisEngine && root.OncoLabProfiler.AnalysisEngine.POPULATION_COLORS) || {};
    const rows = (treatments || []).slice(0, 22);
    const W = 920;
    const H = 380;
    const pad = { l: 55, r: 20, t: 44, b: 112 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;
    const barW = Math.max(10, pw / Math.max(1, rows.length) - 6);
    const phases = [
      ['G0/G1', 'meanPctG0G1'],
      ['S', 'meanPctS'],
      ['G2', 'meanPctG2'],
      ['M', 'meanPctM'],
      ['Sub-G1', 'meanPctSubG1'],
      ['Polyploid', 'meanPctPolyploid'],
    ];
    let body = `<rect width="${W}" height="${H}" fill="#ffffff"/>`;
    body += `<text x="${pad.l}" y="22" font-family="system-ui,sans-serif" font-size="14" font-weight="700" fill="#0f172a">Treatment-Level Cell Cycle Distribution (% of Cells)</text>`;

    // Legend
    phases.forEach(([lbl], idx) => {
      const lx = pad.l + idx * 105;
      body += `<rect x="${lx}" y="30" width="10" height="10" fill="${colors[lbl] || '#64748b'}"/>`;
      body += `<text x="${lx + 14}" y="39" font-family="system-ui,sans-serif" font-size="10" fill="#334155">${lbl}</text>`;
    });

    rows.forEach((t, idx) => {
      const x = pad.l + idx * (pw / Math.max(1, rows.length)) + 3;
      let acc = 0;
      for (const [phName, key] of phases) {
        const val = Number(t[key] || 0);
        const h = (val / 100) * ph;
        const y = pad.t + ph - ((acc + val) / 100) * ph;
        body += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${colors[phName] || '#64748b'}"/>`;
        acc += val;
      }
      const lbl = t.concentration != null && t.concentration > 0 ? `${t.compound} ${t.concentration}${t.concentrationUnit}` : t.compound;
      body += `<text transform="translate(${(x + barW / 2).toFixed(1)},${pad.t + ph + 10}) rotate(42)" font-family="system-ui,sans-serif" font-size="9.5" fill="#1e293b">${lbl.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
    });

    body += `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" stroke="#64748b"/>`;
    body += `<line x1="${pad.l}" y1="${pad.t + ph}" x2="${pad.l + pw}" y2="${pad.t + ph}" stroke="#64748b"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${body}</svg>`;
  }

  const api = {
    drawDnaCalibrationChart,
    drawBivariateScatter,
    drawPharmacologyChart,
    buildStackedTreatmentSvg,
  };

  root.OncoLabProfiler = root.OncoLabProfiler || {};
  root.OncoLabProfiler.Charts = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
