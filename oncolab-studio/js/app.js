/* OncoLab Studio (Browser Edition) — UI Controller & Interactive SVG Renderer */
(function (root) {
  'use strict';

  var NS = root.OncoLab || {};
  var Pharma = NS.Pharma;
  var Synergy = NS.Synergy;
  var Tools = NS.Tools;
  var Export = NS.Export;

  var PALETTE = ['#0f766e', '#1e3a8a', '#d97706', '#dc2626', '#7c3aed', '#0284c7', '#059669', '#db2777'];
  var state = {
    pharmaRecords: [],
    pharmaResult: null,
    synergyPairs: [],
    plateLayout: null,
  };

  function el(id) {
    return document.getElementById(id);
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // --- Navigation Tabs ---
  function initTabs() {
    var btns = document.querySelectorAll('.nav-btn[data-tab]');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-tab');
        btns.forEach(function (b) { b.classList.toggle('active', b === btn); });
        document.querySelectorAll('.panel').forEach(function (p) {
          p.classList.toggle('active', p.id === 'panel-' + target);
        });
      });
    });
  }

  // --- SVG Plot Helper: Dose-Response Curves ---
  function renderDoseResponseSvg(result) {
    var W = 560, H = 310, padL = 54, padR = 16, padT = 20, padB = 46;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var allLogX = [], allY = [];
    result.series.forEach(function (s) {
      s.concs.forEach(function (c) { if (c > 0) allLogX.push(Math.log10(c)); });
      s.ys.forEach(function (y) { if (Number.isFinite(y)) allY.push(y); });
    });
    if (!allLogX.length) return '<p class="muted">No concentration-response points available.</p>';

    var xMin = Math.min.apply(null, allLogX) - 0.15;
    var xMax = Math.max.apply(null, allLogX) + 0.15;
    var yMin = Math.min(0, Math.min.apply(null, allY) - 8);
    var yMax = Math.max(110, Math.max.apply(null, allY) + 8);

    function sx(lx) { return padL + ((lx - xMin) / Math.max(xMax - xMin, 1e-6)) * plotW; }
    function sy(y) { return padT + plotH - ((y - yMin) / Math.max(yMax - yMin, 1e-6)) * plotH; }

    var svg = '<svg id="pharmaSvgPlot" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '">';
    svg += '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="transparent"/>';

    // Gridlines & Y ticks
    for (var yi = 0; yi <= 4; yi++) {
      var yv = yMin + (yi / 4) * (yMax - yMin);
      var yy = sy(yv);
      svg += '<line x1="' + padL + '" y1="' + yy + '" x2="' + (W - padR) + '" y2="' + yy + '" stroke="#cbd5e1" stroke-dasharray="3,3" stroke-opacity="0.5"/>';
      svg += '<text x="' + (padL - 8) + '" y="' + (yy + 4) + '" text-anchor="end" font-size="10" fill="#64748b">' + Math.round(yv) + '</text>';
    }
    // Reference 50% line
    if (50 >= yMin && 50 <= yMax) {
      svg += '<line x1="' + padL + '" y1="' + sy(50) + '" x2="' + (W - padR) + '" y2="' + sy(50) + '" stroke="#94a3b8" stroke-dasharray="5,4"/>';
    }
    // Axes
    svg += '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (H - padB) + '" stroke="#64748b"/>';
    svg += '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="#64748b"/>';

    // X ticks (integer log10 decades)
    for (var dec = Math.ceil(xMin); dec <= Math.floor(xMax); dec++) {
      var xx = sx(dec);
      var lbl = dec < 0 ? Math.pow(10, dec).toFixed(Math.abs(dec)) : String(Math.pow(10, dec));
      svg += '<text x="' + xx + '" y="' + (H - padB + 15) + '" text-anchor="middle" font-size="10" fill="#64748b">' + lbl + '</text>';
    }
    svg += '<text x="' + (padL + plotW / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">Concentration (µM, log10 scale)</text>';

    // Series curves & scatter points
    result.series.slice(0, 8).forEach(function (s, idx) {
      var col = PALETTE[idx % PALETTE.length];
      if (s.fit && s.fit.converged && s.fit.curveX) {
        var pts = s.fit.curveX.map(function (cx, k) {
          return sx(Math.log10(cx)).toFixed(1) + ',' + sy(s.fit.curveY[k]).toFixed(1);
        }).join(' ');
        svg += '<polyline fill="none" stroke="' + col + '" stroke-width="2.2" points="' + pts + '"/>';
      }
      for (var p = 0; p < s.concs.length; p++) {
        if (s.concs[p] > 0) {
          svg += '<circle cx="' + sx(Math.log10(s.concs[p])).toFixed(1) + '" cy="' + sy(s.ys[p]).toFixed(1) + '" r="2.7" fill="' + col + '" fill-opacity="0.72"/>';
        }
      }
    });

    svg += '</svg>';
    // Legend
    svg += '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:11px;">';
    result.series.slice(0, 8).forEach(function (s, idx) {
      var col = PALETTE[idx % PALETTE.length];
      svg += '<span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:10px;height:10px;border-radius:50%;background:' + col + ';display:inline-block;"></span>' + esc(s.seriesId) + '</span>';
    });
    svg += '</div>';
    return svg;
  }

  function renderPharmacology() {
    if (!state.pharmaRecords.length) return;
    var normMode = el('selectNormMode').value;
    var res = Pharma.analyzePharmacology(state.pharmaRecords, { normalization: normMode, subtractBlank: true });
    state.pharmaResult = res;

    var plateIds = Object.keys(res.plateQcs);
    var convCount = res.series.filter(function (s) { return s.fit && s.fit.converged; }).length;
    var firstQc = plateIds.length ? res.plateQcs[plateIds[0]] : null;

    el('pharmaKpis').innerHTML =
      '<div class="kpi"><div class="kpi-label">Series Evaluated</div><div class="kpi-val">' + res.series.length + '</div><div class="kpi-sub">' + convCount + ' converged 4PL fits</div></div>' +
      '<div class="kpi"><div class="kpi-label">Plates Analyzed</div><div class="kpi-val">' + plateIds.length + '</div><div class="kpi-sub">' + state.pharmaRecords.length + ' raw wells</div></div>' +
      '<div class="kpi"><div class="kpi-label">Primary Plate Z&apos;</div><div class="kpi-val">' + (firstQc && firstQc.zPrime !== null ? firstQc.zPrime : 'N/A') + '</div><div class="kpi-sub">Vehicle %CV: ' + (firstQc ? firstQc.vehicleCvPct + '%' : '—') + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Normalization</div><div class="kpi-val" style="font-size:14px">' + esc(normMode) + '</div><div class="kpi-sub">Raw retained · Unclipped</div></div>';

    el('pharmaSvgContainer').innerHTML = renderDoseResponseSvg(res);

    var qcHtml = '<table><thead><tr><th>Plate</th><th>Z&apos;</th><th>Veh %CV</th><th>S/B</th><th>T0 Mean</th><th>Status</th></tr></thead><tbody>';
    plateIds.forEach(function (pid) {
      var q = res.plateQcs[pid];
      var bCls = q.status === 'pass' ? 'badge-pass' : q.status === 'warning' ? 'badge-warn' : 'badge-fail';
      qcHtml += '<tr><td class="mono">' + esc(pid) + '</td><td class="mono">' + (q.zPrime !== null ? q.zPrime : 'N/A') + '</td><td class="mono">' + q.vehicleCvPct + '%</td><td class="mono">' + (q.signalToBackground || 'N/A') + '</td><td class="mono">' + (q.t0Mean !== null ? q.t0Mean : 'None') + '</td><td><span class="badge ' + bCls + '">' + q.status.toUpperCase() + '</span></td></tr>';
    });
    el('pharmaQcTable').innerHTML = qcHtml + '</tbody></table>';

    var mHtml = '<table><thead><tr><th>Compound</th><th>Model</th><th>Rel IC50</th><th>Abs IC50</th><th>GR50</th><th>GRmax</th><th>Emax Obs (%)</th><th>Hill</th><th>R²</th><th>Phenotype</th></tr></thead><tbody>';
    res.series.forEach(function (s) {
      var f = s.fit;
      mHtml += '<tr><td><strong>' + esc(s.compound) + '</strong></td><td>' + esc(s.cellLine) + '</td>' +
        '<td class="mono">' + esc(f.relativeIc50 ? f.relativeIc50.display : 'N/A') + '</td>' +
        '<td class="mono">' + esc(f.absoluteIc50 ? f.absoluteIc50.display : 'N/A') + '</td>' +
        '<td class="mono">' + esc(s.gr50Display) + '</td>' +
        '<td class="mono">' + (s.grmax !== null ? s.grmax : '—') + '</td>' +
        '<td class="mono">' + (f.emaxObserved !== undefined ? f.emaxObserved : '—') + '</td>' +
        '<td class="mono">' + (f.hill !== undefined ? f.hill : '—') + '</td>' +
        '<td class="mono">' + (f.rSquared !== undefined ? f.rSquared : '—') + '</td>' +
        '<td><span class="badge badge-pass">' + esc(s.phenotype) + '</span></td></tr>';
    });
    el('pharmaMetricsTable').innerHTML = mHtml + '</tbody></table>';
  }

  // --- Synergy Renderer ---
  function colorForDelta(val) {
    var clamped = Math.max(-35, Math.min(35, val));
    var t = Math.abs(clamped) / 35;
    if (clamped >= 0) return 'rgba(15, 118, 110, ' + (0.08 + 0.65 * t).toFixed(2) + ')';
    return 'rgba(220, 38, 38, ' + (0.08 + 0.65 * t).toFixed(2) + ')';
  }

  function renderSynergy() {
    if (!state.synergyPairs.length) return;
    var idx = Number(el('selectSynergyPair').value) || 0;
    var model = el('selectSynergyModel').value || 'bliss';
    var pair = state.synergyPairs[idx] || state.synergyPairs[0];

    var bCls = pair.classification === 'SYNERGISTIC' ? 'badge-pass' : pair.classification === 'ANTAGONISTIC' ? 'badge-fail' : 'badge-warn';
    el('synergyKpis').innerHTML =
      '<div class="kpi"><div class="kpi-label">Classification</div><div class="kpi-val" style="font-size:16px"><span class="badge ' + bCls + '">' + pair.classification + '</span></div></div>' +
      '<div class="kpi"><div class="kpi-label">Mean Bliss Δ</div><div class="kpi-val">' + pair.meanBliss + '%</div></div>' +
      '<div class="kpi"><div class="kpi-label">Mean Loewe Δ</div><div class="kpi-val">' + pair.meanLoewe + '%</div></div>' +
      '<div class="kpi"><div class="kpi-label">Mean HSA Δ</div><div class="kpi-val">' + pair.meanHsa + '%</div></div>';

    el('synergyHeatTitle').textContent = model.toUpperCase() + ' Excess Landscape (%): ' + pair.drugA + ' × ' + pair.drugB;
    var mat = pair.matrices[model];
    var h = '<table><thead><tr><th>' + esc(pair.drugA) + ' \\ ' + esc(pair.drugB) + '</th>' + pair.concsB.map(function (c) { return '<th>' + c + ' µM</th>'; }).join('') + '</tr></thead><tbody>';
    for (var i = 0; i < pair.concsA.length; i++) {
      h += '<tr><th>' + pair.concsA[i] + ' µM</th>';
      for (var j = 0; j < pair.concsB.length; j++) {
        var v = mat[i][j];
        h += '<td class="heat-cell" style="background:' + colorForDelta(v) + '">' + (v > 0 ? '+' : '') + v + '</td>';
      }
      h += '</tr>';
    }
    el('synergyHeatmap').innerHTML = h + '</tbody></table>';

    var obsH = '<table><thead><tr><th>' + esc(pair.drugA) + ' \\ ' + esc(pair.drugB) + '</th>' + pair.concsB.map(function (c) { return '<th>' + c + ' µM</th>'; }).join('') + '</tr></thead><tbody>';
    for (var i2 = 0; i2 < pair.concsA.length; i2++) {
      obsH += '<tr><th>' + pair.concsA[i2] + ' µM</th>';
      for (var j2 = 0; j2 < pair.concsB.length; j2++) {
        var ov = pair.observedInhibitionPct[i2][j2];
        obsH += '<td class="heat-cell" style="background:rgba(30,58,138,' + (0.06 + 0.55 * (ov / 100)).toFixed(2) + ')">' + ov + '%</td>';
      }
      obsH += '</tr>';
    }
    el('synergyObsHeatmap').innerHTML = obsH + '</tbody></table>';
  }

  // --- Plate Designer ---
  function renderPlate() {
    var layout = Tools.generatePlateLayout({
      format: Number(el('plateFormat').value),
      compound: el('plateCompound').value,
      topConc: Number(el('plateTopConc').value),
      fold: Number(el('plateFold').value),
      stockMm: Number(el('plateStockMm').value),
      maxDmsoPct: Number(el('plateMaxDmso').value),
    });
    state.plateLayout = layout;

    el('plateAlertBanner').innerHTML = layout.dmsoAlerts.length
      ? '<span class="badge badge-fail">DMSO Safety Alert: ' + layout.dmsoAlerts.length + ' well(s) exceed max DMSO %</span>'
      : '<span class="badge badge-pass">DMSO Safety Passed: All ' + layout.wells.length + ' wells within solvent limit</span>';

    var gridHtml = '<div class="plate-grid" style="grid-template-columns: repeat(' + layout.cols + ', minmax(42px, 1fr));">';
    layout.wells.forEach(function (w) {
      var lbl = w.role === 'treatment' ? w.concentration_uM : (w.compound || '');
      gridHtml += '<div class="well-cell well-' + w.role + '" title="' + esc(w.well + ': ' + w.compound + ' ' + w.concentration_uM + ' µM (DMSO ' + w.dmso_pct + '%)') + '"><div>' + w.well + '</div><div>' + esc(lbl) + '</div></div>';
    });
    el('plateGridContainer').innerHTML = gridHtml + '</div>';
  }

  // --- Lab Calculator ---
  function updateCalculators() {
    var m = Tools.calcMolarity(Number(el('calcMw').value), Number(el('calcStockMm').value), Number(el('calcVolMl').value));
    el('calcMassOut').textContent = m.massMg + ' mg';
    var d = Tools.calcSerialDilution(Number(el('calcC1').value), Number(el('calcC2').value), Number(el('calcV2').value));
    el('calcDilOut').textContent = d.stockUl + ' µL stock + ' + d.diluentUl + ' µL buffer';
    var td = Tools.calcDoublingTime(Number(el('calcN0').value), Number(el('calcN1').value), Number(el('calcHours').value));
    el('calcTdOut').textContent = td.doublingTimeH ? td.doublingTimeH + ' h (k=' + td.growthRatePerH + ')' : 'N1 must exceed N0';
  }

  // --- Experimental Planner (Power) ---
  function renderPower() {
    var d = Number(el('powerD').value) || 1.5;
    var alpha = Number(el('powerAlpha').value) || 0.05;
    var target = Number(el('powerTarget').value) || 0.80;
    var pw = Tools.computePowerCurve(d, alpha, target);

    el('powerKpis').innerHTML =
      '<div class="kpi"><div class="kpi-label">Required Bio-Replicates / Group</div><div class="kpi-val">n = ' + pw.requiredBioReplicatesPerGroup + '</div><div class="kpi-sub">Independent passages/donors</div></div>' +
      '<div class="kpi"><div class="kpi-label">Achieved Power</div><div class="kpi-val">' + (pw.achievedPower * 100).toFixed(1) + '%</div><div class="kpi-sub">Target ' + (target * 100).toFixed(0) + '% at α=' + alpha + '</div></div>';

    var W = 540, H = 220, pL = 46, pR = 16, pT = 16, pB = 34;
    var pts = pw.curve.map(function (c) {
      var x = pL + ((c.n - 2) / 28) * (W - pL - pR);
      var y = pT + (1 - c.power) * (H - pT - pB);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var ty = pT + (1 - target) * (H - pT - pB);
    el('powerSvgContainer').innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '"><line x1="' + pL + '" y1="' + ty + '" x2="' + (W - pR) + '" y2="' + ty + '" stroke="#dc2626" stroke-dasharray="5,4"/>' +
      '<polyline fill="none" stroke="#0f766e" stroke-width="2.5" points="' + pts + '"/>' +
      '<text x="' + (W / 2) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="11" fill="#475569">Biological Replicates per Group (n = 2..30)</text></svg>';
  }

  // --- Antibody Panel Designer ---
  function renderAntibodyPanel(entries) {
    var res = Tools.evaluateAntibodyPanel(entries);
    el('panelWarnings').innerHTML = res.warnings.length
      ? res.warnings.map(function (w) { return '<span class="badge badge-fail" style="margin-right:6px">' + esc(w) + '</span>'; }).join('')
      : '<span class="badge badge-pass">Panel Optimal — Zero Channel Collisions</span>';

    var W = 520, H = 230, pL = 36, pR = 12, pT = 16, pB = 34;
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '">';
    res.spectra.forEach(function (sp) {
      var pts = sp.curve.map(function (v, idx) {
        var x = pL + (idx / (res.wavelengths.length - 1)) * (W - pL - pR);
        var y = pT + (1 - v) * (H - pT - pB);
        return x.toFixed(1) + ',' + y.toFixed(1);
      }).join(' ');
      svg += '<polyline fill="none" stroke="' + sp.color + '" stroke-width="2.2" points="' + pts + '"/>';
    });
    svg += '<text x="' + (W / 2) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="11" fill="#475569">Emission Wavelength (380 – 840 nm)</text></svg>';
    el('panelSvgContainer').innerHTML = svg;

    var tbl = '<table><thead><tr><th>Donor \\ Detector</th>' + res.spectra.map(function (s) { return '<th>' + esc(s.label) + '</th>'; }).join('') + '</tr></thead><tbody>';
    res.matrix.forEach(function (row, i) {
      tbl += '<tr><th>' + esc(res.spectra[i].label) + '</th>' + row.map(function (v, j) {
        var bg = i === j ? 'rgba(15,118,110,0.2)' : v >= 45 ? 'rgba(220,38,38,0.35)' : v >= 15 ? 'rgba(217,119,6,0.22)' : 'transparent';
        return '<td class="heat-cell" style="background:' + bg + '">' + v + '%</td>';
      }).join('') + '</tr>';
    });
    el('panelMatrixTable').innerHTML = tbl + '</tbody></table>';
  }

  // --- Western Blot PROTAC & Flow Compensation ---
  function renderWesternDemo() {
    var demoLanes = [
      { lane: 1, concentration_uM: 0, target_iod: 42000, loading_iod: 40500 },
      { lane: 2, concentration_uM: 0.001, target_iod: 40100, loading_iod: 41000 },
      { lane: 3, concentration_uM: 0.003, target_iod: 35800, loading_iod: 39800 },
      { lane: 4, concentration_uM: 0.01, target_iod: 27400, loading_iod: 40200 },
      { lane: 5, concentration_uM: 0.03, target_iod: 15200, loading_iod: 41100 },
      { lane: 6, concentration_uM: 0.1, target_iod: 7400, loading_iod: 39900 },
      { lane: 7, concentration_uM: 0.3, target_iod: 4600, loading_iod: 40600 },
      { lane: 8, concentration_uM: 1.0, target_iod: 3700, loading_iod: 40400 },
    ];
    var res = Tools.analyzeWesternProtac(demoLanes);
    el('westernKpis').innerHTML =
      '<div class="kpi"><div class="kpi-label">4PL Degradation DC50</div><div class="kpi-val">' + esc(res.dc50Display) + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Observed Dmax</div><div class="kpi-val">' + res.dmaxObservedPct + '%</div></div>';
    var h = '<table><thead><tr><th>Lane</th><th>Conc (µM)</th><th>Remaining (%)</th><th>Degradation (%)</th></tr></thead><tbody>';
    res.lanes.forEach(function (l) {
      h += '<tr><td>#' + l.lane + '</td><td class="mono">' + l.concentration_uM + '</td><td class="mono">' + l.remaining_pct + '%</td><td class="mono">' + l.degradation_pct + '%</td></tr>';
    });
    el('westernTable').innerHTML = h + '</tbody></table>';
  }

  function renderFlowCompDemo() {
    var spill = (Number(el('inputFlowSpill').value) || 20) / 100;
    var fTrue = Number(el('inputFlowFitc').value) || 10000;
    var pTrue = Number(el('inputFlowPe').value) || 120;
    var spillMat = [[1.0, spill], [0.02, 1.0]];
    var measFitc = fTrue * spillMat[0][0] + pTrue * spillMat[1][0];
    var measPe = fTrue * spillMat[0][1] + pTrue * spillMat[1][1];
    var unmixed = Tools.compensate2x2([[measFitc, measPe]], spillMat)[0];

    el('flowKpis').innerHTML =
      '<div class="kpi"><div class="kpi-label">Uncompensated PE (Bleed)</div><div class="kpi-val" style="color:var(--rose)">' + Math.round(measPe) + '</div><div class="kpi-sub">True PE was ' + pTrue + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Compensated PE (Recovered)</div><div class="kpi-val" style="color:var(--emerald)">' + unmixed[1].toFixed(1) + '</div><div class="kpi-sub">Exact S⁻¹ unmixing</div></div>' +
      '<div class="kpi"><div class="kpi-label">Compensated FITC</div><div class="kpi-val">' + unmixed[0].toFixed(1) + '</div><div class="kpi-sub">True FITC was ' + fTrue + '</div></div>';
  }

  // --- Wire Events ---
  document.addEventListener('DOMContentLoaded', function () {
    initTabs();

    el('btnToggleTheme').addEventListener('click', function () {
      document.body.classList.toggle('dark');
      el('btnToggleTheme').textContent = document.body.classList.contains('dark') ? 'Light Mode' : 'Dark Mode';
    });
    el('btnPrintReport').addEventListener('click', function () { window.print(); });

    el('btnSaveSession').addEventListener('click', function () {
      Export.triggerDownload(JSON.stringify({ version: '1.0.0', pharmaRecords: state.pharmaRecords }, null, 2), 'oncolab_session.json', 'application/json');
    });
    el('inputLoadSession').addEventListener('change', function (e) {
      var file = e.target.files[0];
      if (!file) return;
      var rdr = new FileReader();
      rdr.onload = function () {
        var parsed = JSON.parse(String(rdr.result));
        if (parsed.pharmaRecords) {
          state.pharmaRecords = parsed.pharmaRecords;
          renderPharmacology();
        }
      };
      rdr.readAsText(file);
    });

    // Pharmacology events
    el('btnLoadPharmaDemo').addEventListener('click', function () {
      state.pharmaRecords = Pharma.generateSyntheticOncologyStudy();
      renderPharmacology();
    });
    el('selectNormMode').addEventListener('change', renderPharmacology);
    el('inputPharmaCsv').addEventListener('change', function (e) {
      var file = e.target.files[0];
      if (!file) return;
      var rdr = new FileReader();
      rdr.onload = function () {
        state.pharmaRecords = Pharma.parseAssayCsv(String(rdr.result));
        renderPharmacology();
      };
      rdr.readAsText(file);
    });
    el('btnExportPharmaCsv').addEventListener('click', function () {
      if (!state.pharmaResult) return;
      var headers = ['Compound', 'Model', 'Rel_IC50', 'Abs_IC50', 'GR50', 'GRmax', 'Emax_Pct', 'Hill', 'R2', 'Phenotype'];
      var rows = state.pharmaResult.series.map(function (s) {
        return [s.compound, s.cellLine, s.fit.relativeIc50.display, s.fit.absoluteIc50.display, s.gr50Display, s.grmax, s.fit.emaxObserved, s.fit.hill, s.fit.rSquared, s.phenotype];
      });
      Export.triggerDownload(Export.toCsv(headers, rows), 'oncolab_pharmacology_metrics.csv', 'text/csv');
    });
    el('btnExportPharmaXls').addEventListener('click', function () {
      if (!state.pharmaResult) return;
      var headers = ['Compound', 'Model', 'Rel_IC50', 'Abs_IC50', 'GR50', 'GRmax', 'Emax_Pct', 'Hill', 'R2', 'Phenotype'];
      var rows = state.pharmaResult.series.map(function (s) {
        return [s.compound, s.cellLine, s.fit.relativeIc50.display, s.fit.absoluteIc50.display, s.gr50Display, s.grmax || '', s.fit.emaxObserved || '', s.fit.hill || '', s.fit.rSquared || '', s.phenotype];
      });
      var xml = Export.toMultiSheetExcelXml([{ name: 'Pharmacology_Metrics', headers: headers, rows: rows }]);
      Export.triggerDownload(xml, 'oncolab_pharmacology_report.xls', 'application/vnd.ms-excel');
    });
    el('btnExportPharmaSvg').addEventListener('click', function () {
      var svgEl = el('pharmaSvgPlot');
      if (!svgEl) return;
      Export.triggerDownload(svgEl.outerHTML, 'oncolab_dose_response.svg', 'image/svg+xml');
    });

    // Synergy events
    el('btnRunSynergyDemo').addEventListener('click', function () {
      state.synergyPairs = Synergy.generateSyntheticSynergyPairs();
      el('selectSynergyPair').innerHTML = state.synergyPairs.map(function (p, i) {
        return '<option value="' + i + '">' + esc(p.name) + '</option>';
      }).join('');
      renderSynergy();
    });
    el('selectSynergyPair').addEventListener('change', renderSynergy);
    el('selectSynergyModel').addEventListener('change', renderSynergy);
    el('btnExportSynergyCsv').addEventListener('click', function () {
      if (!state.synergyPairs.length) return;
      var pair = state.synergyPairs[Number(el('selectSynergyPair').value) || 0];
      var model = el('selectSynergyModel').value || 'bliss';
      var headers = [pair.drugA + '_uM'].concat(pair.concsB.map(function (c) { return pair.drugB + '_' + c + 'uM'; }));
      var rows = pair.concsA.map(function (ca, i) { return [ca].concat(pair.matrices[model][i]); });
      Export.triggerDownload(Export.toCsv(headers, rows), 'oncolab_synergy_' + model + '.csv', 'text/csv');
    });

    // Plate designer events
    el('btnBuildPlate').addEventListener('click', renderPlate);
    el('btnExportPlateCsv').addEventListener('click', function () {
      if (!state.plateLayout) renderPlate();
      var headers = ['well', 'role', 'compound', 'concentration_uM', 'dmso_pct'];
      var rows = state.plateLayout.wells.map(function (w) { return [w.well, w.role, w.compound, w.concentration_uM, w.dmso_pct]; });
      Export.triggerDownload(Export.toCsv(headers, rows), 'oncolab_plate_map.csv', 'text/csv');
    });
    el('btnExportEchoCsv').addEventListener('click', function () {
      if (!state.plateLayout) renderPlate();
      var headers = ['Destination Well', 'Compound', 'Transfer Volume (nL)'];
      var rows = state.plateLayout.wells.filter(function (w) { return w.echo_nl > 0; }).map(function (w) { return [w.well, w.compound, w.echo_nl]; });
      Export.triggerDownload(Export.toCsv(headers, rows), 'oncolab_echo_picklist.csv', 'text/csv');
    });

    // Lab calculator live updates
    ['calcMw', 'calcStockMm', 'calcVolMl', 'calcC1', 'calcC2', 'calcV2', 'calcN0', 'calcN1', 'calcHours'].forEach(function (id) {
      el(id).addEventListener('input', updateCalculators);
    });

    // Power, Antibody Panel, Western & Flow buttons
    el('btnRunPower').addEventListener('click', renderPower);
    el('btnRunPanelClean').addEventListener('click', function () {
      renderAntibodyPanel([
        { target: 'DNA / Nuclei', fluorophore: 'DAPI' },
        { target: 'γH2AX', fluorophore: 'AF488' },
        { target: 'Caspase-3', fluorophore: 'PE' },
        { target: 'HER2 / ADC', fluorophore: 'AF647' },
      ]);
    });
    el('btnRunPanelConflict').addEventListener('click', function () {
      renderAntibodyPanel([
        { target: 'Marker A', fluorophore: 'FITC' },
        { target: 'Marker B', fluorophore: 'AF488' },
        { target: 'Marker C', fluorophore: 'PE' },
      ]);
    });
    el('btnRunWesternDemo').addEventListener('click', renderWesternDemo);
    el('btnRunFlowDemo').addEventListener('click', renderFlowCompDemo);

    // Boot with live interactive demo data immediately visible
    state.pharmaRecords = Pharma.generateSyntheticOncologyStudy();
    renderPharmacology();
    state.synergyPairs = Synergy.generateSyntheticSynergyPairs();
    el('selectSynergyPair').innerHTML = state.synergyPairs.map(function (p, i) {
      return '<option value="' + i + '">' + esc(p.name) + '</option>';
    }).join('');
    renderSynergy();
    renderPlate();
    updateCalculators();
    renderPower();
    renderAntibodyPanel([
      { target: 'DNA / Nuclei', fluorophore: 'DAPI' },
      { target: 'γH2AX', fluorophore: 'AF488' },
      { target: 'Caspase-3', fluorophore: 'PE' },
      { target: 'HER2 / ADC', fluorophore: 'AF647' },
    ]);
    renderWesternDemo();
    renderFlowCompDemo();
  });
})(typeof window !== 'undefined' ? window : globalThis);
