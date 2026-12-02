/**
 * OncoLab Studio — Browser Edition Main Controller
 * Wires all 8 workflow tabs, interactive 96/384-well plate designer, QC/DNA calibration,
 * thresholding/classification, plate heatmap + well inspector, pharmacology, 3D organoids,
 * read-only scientific brief, and offline Excel/CSV/SVG/JSON/PDF exports.
 */
(function () {
  'use strict';

  const HP = window.OncoLabProfiler.HarmonyParser;
  const DG = window.OncoLabProfiler.DemoGenerator;
  const AE = window.OncoLabProfiler.AnalysisEngine;
  const PH = window.OncoLabProfiler.Pharmacology;
  const CH = window.OncoLabProfiler.Charts;
  const EX = window.OncoLabProfiler.Exporter;

  const state = {
    darkMode: false,
    datasetName: '',
    plateFormat: 96,
    parsed: null,
    mapping: null,
    plateMap: {},
    selectedWells: new Set(),
    lastSelectedWell: null,
    qc: null,
    dnaCalibration: null,
    thresholdEstimates: {},
    thresholds: {},
    classification: null,
    summaries: null,
    pharmacology: null,
    organoid3d: null,
    brief: null,
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function switchTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabId);
    });
    document.querySelectorAll('.panel').forEach((p) => {
      p.classList.toggle('active', p.id === `panel-${tabId}`);
    });
    // Redraw visible canvases on tab switch
    if (tabId === 'qc' && state.dnaCalibration) {
      CH.drawDnaCalibrationChart($('canvasDnaCal'), state.dnaCalibration, state.darkMode);
    } else if (tabId === 'gating' && state.classification) {
      renderScatter();
    } else if (tabId === 'pharmacology' && state.pharmacology) {
      CH.drawPharmacologyChart($('canvasPharm'), state.pharmacology, state.darkMode);
    }
  }

  function populateSelect(el, columns, selectedVal) {
    const opts = ['<option value="">(Unmapped)</option>'].concat(
      (columns || []).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`)
    );
    el.innerHTML = opts.join('');
    el.value = selectedVal || '';
  }

  function loadParsedDataset(name, parsed, plateMap, t0Suggestion) {
    state.datasetName = name;
    state.parsed = parsed;
    state.plateFormat = parsed.inferredPlateFormat || 96;
    state.mapping = Object.assign({}, parsed.suggestedMapping);
    state.plateMap = plateMap || {};
    state.selectedWells.clear();

    $('datasetBadge').textContent = `${name} (${parsed.rows.length.toLocaleString()} cells)`;
    $('kpiTotalCells').textContent = parsed.rows.length.toLocaleString();
    $('kpiPlateFmt').textContent = `${state.plateFormat}-well`;
    $('kpiDataLevel').textContent = parsed.dataLevel;
    $('selPlateFormat').value = String(state.plateFormat);

    const statusEl = $('importStatus');
    statusEl.classList.remove('hidden');
    statusEl.textContent = `Loaded "${name}" — ${parsed.rows.length.toLocaleString()} single-cell records (${parsed.columns.length} columns, delimiter: ${parsed.delimiter === '\t' ? 'TAB' : parsed.delimiter}, ${parsed.lineEnding}).`;

    const warnEl = $('importWarnings');
    if (parsed.warnings && parsed.warnings.length) {
      warnEl.classList.remove('hidden');
      warnEl.innerHTML = parsed.warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
    } else {
      warnEl.classList.add('hidden');
    }

    // Populate mapping dropdowns
    const cols = parsed.columns;
    populateSelect($('mapDapiSum'), cols, state.mapping.dapiSum);
    populateSelect($('mapDapiMean'), cols, state.mapping.dapiMean);
    populateSelect($('mapEdu'), cols, state.mapping.edu);
    populateSelect($('mapPh3'), cols, state.mapping.ph3);
    populateSelect($('mapCc3'), cols, state.mapping.cc3);
    populateSelect($('mapArea'), cols, state.mapping.area);
    $('mapAreaUnit').value = state.mapping.areaUnit || 'px';
    populateSelect($('mapCirc'), cols, state.mapping.circularity);
    populateSelect($('mapWell'), cols, state.mapping.well);
    populateSelect($('mapRow'), cols, state.mapping.row);
    populateSelect($('mapCol'), cols, state.mapping.col);
    populateSelect($('mapOrg'), cols, state.mapping.organoidId);
    populateSelect($('mapX'), cols, state.mapping.xPos);
    populateSelect($('mapY'), cols, state.mapping.yPos);
    populateSelect($('mapZ'), cols, state.mapping.zPos);
    $('chkReconstructPx').checked = Boolean(state.mapping.reconstructFromPxArea);
    $('chkAllowMeanDapi').checked = Boolean(state.mapping.allowMeanDapiFallback);
    $('chk3dProj').checked = Boolean(state.mapping.is3dProjection);
    if (t0Suggestion != null) {
      $('pharmT0').placeholder = `Optional (e.g., ${t0Suggestion} for demo)`;
    }

    renderPlateDesigner();
    runFullPipeline(false);
  }

  function readMappingFromForm() {
    state.mapping = {
      dapiSum: $('mapDapiSum').value,
      dapiMean: $('mapDapiMean').value,
      edu: $('mapEdu').value,
      ph3: $('mapPh3').value,
      cc3: $('mapCc3').value,
      area: $('mapArea').value,
      areaUnit: $('mapAreaUnit').value,
      circularity: $('mapCirc').value,
      well: $('mapWell').value,
      row: $('mapRow').value,
      col: $('mapCol').value,
      organoidId: $('mapOrg').value,
      xPos: $('mapX').value,
      yPos: $('mapY').value,
      zPos: $('mapZ').value,
      reconstructFromPxArea: $('chkReconstructPx').checked,
      allowMeanDapiFallback: $('chkAllowMeanDapi').checked,
      is3dProjection: $('chk3dProj').checked,
    };
    state.plateFormat = Number($('selPlateFormat').value) || 96;
    const val = HP.validateMapping(state.mapping);
    $('kpiDnaStrategy').textContent = val.dnaStrategy;
    const alertEl = $('mappingAlert');
    alertEl.classList.remove('hidden');
    if (!val.valid) {
      alertEl.className = 'banner-err';
      alertEl.innerHTML = val.errors.map((e) => `<div>✖ ${esc(e)}</div>`).join('');
    } else if (val.warnings.length) {
      alertEl.className = 'banner-ruo';
      alertEl.innerHTML =
        `<div><strong>✓ Mapping valid (${esc(val.dnaStrategy)})</strong></div>` +
        val.warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
    } else {
      alertEl.className = 'banner-ok';
      alertEl.textContent = `✓ Mapping valid — DNA content strategy: ${val.dnaStrategy}.`;
    }
    return val.valid;
  }

  function runFullPipeline(navigateToPlate) {
    if (!state.parsed) return;
    if (!readMappingFromForm()) return;

    runQcAndCalibration();
    estimateAllThresholds();
    runClassificationAndDownstream();
    if (navigateToPlate) switchTab('plate');
  }

  function runQcAndCalibration() {
    if (!state.parsed || !state.mapping) return;
    const qcCfg = {
      flagDoublets: $('qcFlagDoublets').checked,
      doubletAreaIqrFactor: Number($('qcDoubletIqr').value) || 3.0,
      flagFragments: $('qcFlagFragments').checked,
      minCircularity: Number($('qcMinCirc').value) || 0.35,
      minCellsPerWell: Number($('qcMinCellsWell').value) || 25,
    };
    state.qc = AE.evaluateQC(state.parsed.rows, state.mapping, state.plateMap, qcCfg);

    const s = state.qc.summary;
    $('qcMetricsGrid').innerHTML = `
      <div class="kpi"><div class="kpi-lbl">Total Cells</div><div class="kpi-val">${s.totalCells.toLocaleString()}</div></div>
      <div class="kpi"><div class="kpi-lbl">QC-Passed</div><div class="kpi-val">${s.qcPassedCells.toLocaleString()} (${s.qcPassRatePct}%)</div></div>
      <div class="kpi"><div class="kpi-lbl">Edge / Inner Ratio</div><div class="kpi-val">${s.edgeToInnerRatio ?? 'N/A'}</div></div>
    `;
    const reasonsTxt = Object.keys(s.reasonCounts).length
      ? 'Flagged reasons: ' + Object.entries(s.reasonCounts).map(([k, v]) => `${k}: ${v}`).join(' · ')
      : 'No cells flagged by QC filters.';
    $('qcReasonsBox').textContent = `${reasonsTxt} | Low-cell wells (<${qcCfg.minCellsPerWell}): ${s.lowCellWells.length}`;

    const manualG1 = $('calManualG1').value !== '' ? Number($('calManualG1').value) : null;
    const manualG2 = $('calManualG2').value !== '' ? Number($('calManualG2').value) : null;
    state.dnaCalibration = AE.calibrateDNA(state.qc.records, state.plateMap, { manualG1, manualG2 });

    const cal = state.dnaCalibration;
    $('dnaDiagBox').innerHTML = `
      <div class="kpi"><div class="kpi-lbl">Ref Cells</div><div class="kpi-val">${(cal.referenceCellCount || 0).toLocaleString()}</div></div>
      <div class="kpi"><div class="kpi-lbl">G1 Peak (→1.0)</div><div class="kpi-val">${cal.g1PeakRaw ? cal.g1PeakRaw.toLocaleString() : 'N/A'}</div></div>
      <div class="kpi"><div class="kpi-lbl">G2/G1 Ratio</div><div class="kpi-val">${cal.g2ToG1Ratio ?? 'N/A'}</div></div>
      <div class="kpi"><div class="kpi-lbl">G1 CV / Fit R²</div><div class="kpi-val">${cal.g1CvPct ?? '—'}% / ${cal.histogramR2 ?? '—'}</div></div>
    `;
    const dw = $('dnaWarnings');
    if (cal.warnings && cal.warnings.length) {
      dw.classList.remove('hidden');
      dw.innerHTML = cal.warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
    } else {
      dw.classList.add('hidden');
    }
    CH.drawDnaCalibrationChart($('canvasDnaCal'), cal, state.darkMode);
  }

  function estimateAllThresholds() {
    if (!state.qc) return;
    const transform = $('selTransform').value || 'arcsinh';
    const cofactor = 150;
    for (const m of ['edu', 'ph3', 'cc3']) {
      const est = AE.estimateMarkerThreshold(state.qc.records, m, state.plateMap, { transform, cofactor });
      state.thresholdEstimates[m] = est;
      const methodSel = $(`${m}Method`);
      const method = methodSel.value || est.recommendedMethod;
      const cand = est.candidates[method] || est.candidates[est.recommendedMethod];
      $(`${m}Thresh`).value = String(cand.thresholdTransformed);
      $(`${m}RawLbl`).textContent = `Raw intensity: ${cand.thresholdRaw}`;
      state.thresholds[m] = {
        marker: m,
        method,
        transform,
        cofactor,
        thresholdTransformed: cand.thresholdTransformed,
        thresholdRaw: cand.thresholdRaw,
      };
    }
  }

  function syncManualThreshold(m) {
    const transform = $('selTransform').value || 'arcsinh';
    const cofactor = 150;
    const val = Number($(`${m}Thresh`).value);
    if (!Number.isFinite(val)) return;
    const raw = Math.round(AE.inverseTransform(val, transform, cofactor) * 10) / 10;
    $(`${m}RawLbl`).textContent = `Raw intensity: ${raw}`;
    state.thresholds[m] = {
      marker: m,
      method: $(`${m}Method`).value,
      transform,
      cofactor,
      thresholdTransformed: val,
      thresholdRaw: raw,
    };
  }

  function runClassificationAndDownstream() {
    if (!state.qc || !state.dnaCalibration) return;
    ['edu', 'ph3', 'cc3'].forEach(syncManualThreshold);
    const subdivideS = $('chkSubdivideS').checked;
    state.classification = AE.classifyCells(state.qc.records, state.dnaCalibration, state.thresholds, { subdivideS });

    // Populate well filter dropdown for scatter
    const wellsPresent = Array.from(new Set(state.classification.cells.map((c) => c.wellId))).sort();
    const curFilter = $('selScatterWell').value || 'ALL';
    $('selScatterWell').innerHTML =
      '<option value="ALL">All Wells (Plate-Wide)</option>' +
      wellsPresent
        .map((w) => {
          const ann = state.plateMap[w];
          const lbl = ann && ann.compound ? `${w} — ${ann.compound} ${ann.concentration ?? ''}${ann.concentrationUnit || ''}` : w;
          return `<option value="${esc(w)}">${esc(lbl)}</option>`;
        })
        .join('');
    if (wellsPresent.includes(curFilter)) $('selScatterWell').value = curFilter;

    // Classification summary cards
    const p = state.classification.percentages;
    const c = state.classification.counts;
    const sPct = subdivideS
      ? Math.round(((p['Early S'] || 0) + (p['Mid S'] || 0) + (p['Late S'] || 0)) * 100) / 100
      : p.S || 0;
    $('classSummaryBar').innerHTML = `
      <div class="kpi"><div class="kpi-lbl">G0/G1 (QC-Passed)</div><div class="kpi-val" style="color:#2563eb">${p['G0/G1'] || 0}% <span class="muted">(${(c['G0/G1'] || 0).toLocaleString()})</span></div></div>
      <div class="kpi"><div class="kpi-lbl">S Phase (EdU+)</div><div class="kpi-val" style="color:#16a34a">${sPct}%</div></div>
      <div class="kpi"><div class="kpi-lbl">G2 / Mitotic (M)</div><div class="kpi-val" style="color:#9333ea">${p.G2 || 0}% / ${p.M || 0}%</div></div>
      <div class="kpi"><div class="kpi-lbl">Apoptotic (CC3+)</div><div class="kpi-val" style="color:#e11d48">${p['Apoptotic (CC3+)'] || 0}% <span class="muted">(${(c['Apoptotic (CC3+)'] || 0).toLocaleString()})</span></div></div>
    `;

    renderScatter();
    refreshSummariesAndHeatmap();
    runPharmacology();
    runOrganoids3D();
    renderScientificBrief();
  }

  function renderScatter() {
    if (!state.classification) return;
    const mode = $('selScatterPlot').value;
    const wellFilter = $('selScatterWell').value || 'ALL';
    const meta = {
      edu: { yKey: 'eduT', title: 'DNA Content vs EdU', thr: state.thresholds.edu && state.thresholds.edu.thresholdTransformed, colorBy: 'phase' },
      ph3: { yKey: 'ph3T', title: 'DNA Content vs Phospho-H3', thr: state.thresholds.ph3 && state.thresholds.ph3.thresholdTransformed, colorBy: 'phase' },
      cc3: { yKey: 'cc3T', title: 'DNA Content vs Cleaved Caspase-3', thr: state.thresholds.cc3 && state.thresholds.cc3.thresholdTransformed, colorBy: 'apoptosis' },
    }[mode];

    CH.drawBivariateScatter(
      $('canvasScatter'),
      state.classification.cells,
      {
        xKey: 'dnaNorm',
        yKey: meta.yKey,
        title: meta.title,
        yThreshold: meta.thr,
        wellFilter,
        colorBy: meta.colorBy,
      },
      state.darkMode
    );

    const legendKeys = meta.colorBy === 'apoptosis' ? ['Apoptotic (CC3+)', 'Sub-G1'] : ['G0/G1', 'S', 'G2', 'M', 'Sub-G1', 'Polyploid', 'Marker_Conflict'];
    $('scatterLegend').innerHTML = legendKeys
      .map((k) => `<span class="legend-item"><span class="swatch" style="background:${AE.POPULATION_COLORS[k] || '#64748b'}"></span>${esc(k === 'Sub-G1' && meta.colorBy === 'apoptosis' ? 'Non-Apoptotic (CC3-)' : k)}</span>`)
      .join('');
  }

  function refreshSummariesAndHeatmap() {
    if (!state.classification) return;
    const denom = $('selDenominator').value || 'qc_passed';
    state.summaries = AE.summarizeWellsAndTreatments(state.classification.cells, state.plateMap, denom);
    renderPlateHeatmap();
    renderTreatmentTableAndSvg();
  }

  function colorForRole(role) {
    const map = {
      vehicle: 'rgba(37, 99, 235, 0.16)',
      untreated: 'rgba(100, 116, 139, 0.18)',
      g1_control: 'rgba(13, 148, 136, 0.2)',
      g2_control: 'rgba(234, 88, 12, 0.2)',
      mitotic_control: 'rgba(147, 51, 234, 0.2)',
      apoptosis_control: 'rgba(225, 29, 72, 0.2)',
      excluded: 'rgba(148, 163, 184, 0.38)',
    };
    return map[role] || 'rgba(13, 148, 136, 0.08)';
  }

  function renderPlateDesigner() {
    const rows = state.plateFormat === 384 ? 16 : 8;
    const cols = state.plateFormat === 384 ? 24 : 12;
    const grid = $('plateDesignerGrid');
    grid.style.gridTemplateColumns = `24px repeat(${cols}, minmax(0, 1fr))`;
    grid.innerHTML = '';

    const corner = document.createElement('div');
    corner.className = 'plate-hdr';
    corner.textContent = 'All';
    corner.onclick = () => {
      for (let r = 0; r < rows; r++) {
        for (let c = 1; c <= cols; c++) state.selectedWells.add(HP.ROW_LETTERS[r] + String(c).padStart(2, '0'));
      }
      renderPlateDesigner();
    };
    grid.appendChild(corner);

    for (let c = 1; c <= cols; c++) {
      const ch = document.createElement('div');
      ch.className = 'plate-hdr';
      ch.textContent = String(c);
      ch.onclick = () => {
        for (let r = 0; r < rows; r++) state.selectedWells.add(HP.ROW_LETTERS[r] + String(c).padStart(2, '0'));
        renderPlateDesigner();
      };
      grid.appendChild(ch);
    }

    for (let r = 0; r < rows; r++) {
      const rl = HP.ROW_LETTERS[r];
      const rh = document.createElement('div');
      rh.className = 'plate-hdr';
      rh.textContent = rl;
      rh.onclick = () => {
        for (let c = 1; c <= cols; c++) state.selectedWells.add(rl + String(c).padStart(2, '0'));
        renderPlateDesigner();
      };
      grid.appendChild(rh);

      for (let c = 1; c <= cols; c++) {
        const wid = rl + String(c).padStart(2, '0');
        const ann = state.plateMap[wid];
        const cell = document.createElement('div');
        cell.className = `well-cell ${state.plateFormat === 384 ? 'compact' : ''} ${state.selectedWells.has(wid) ? 'selected' : ''}`;
        if (ann) cell.style.background = colorForRole(ann.controlType);
        cell.title = ann ? `${wid}: ${ann.compound || ann.controlType} ${ann.concentration ?? ''}${ann.concentrationUnit || ''} (${ann.cellLine})` : `${wid}: Unmapped`;
        cell.innerHTML = `<span class="mono" style="font-weight:700">${wid}</span>${
          state.plateFormat === 96 && ann
            ? `<span style="max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc((ann.compound || ann.controlType).slice(0, 7))}</span>`
            : ''
        }`;
        cell.onclick = (e) => {
          if (e.shiftKey && state.lastSelectedWell) {
            const a = HP.wellIdToRowCol(state.lastSelectedWell);
            const b = HP.wellIdToRowCol(wid);
            if (a && b) {
              for (let rr = Math.min(a.row, b.row); rr <= Math.max(a.row, b.row); rr++) {
                for (let cc = Math.min(a.col, b.col); cc <= Math.max(a.col, b.col); cc++) {
                  state.selectedWells.add(HP.ROW_LETTERS[rr - 1] + String(cc).padStart(2, '0'));
                }
              }
            }
          } else if (e.ctrlKey || e.metaKey) {
            if (state.selectedWells.has(wid)) state.selectedWells.delete(wid);
            else state.selectedWells.add(wid);
          } else {
            state.selectedWells.clear();
            state.selectedWells.add(wid);
          }
          state.lastSelectedWell = wid;
          renderPlateDesigner();
        };
        grid.appendChild(cell);
      }
    }
    $('selectedWellCount').textContent = String(state.selectedWells.size);
  }

  function lerpHeat(norm) {
    const t = Math.max(0, Math.min(1, norm));
    // Viridis-inspired teal/navy ramp
    const r = Math.round(240 - t * 215);
    const g = Math.round(249 - t * 115);
    const b = Math.round(255 - t * 90);
    return `rgb(${r},${g},${b})`;
  }

  function renderPlateHeatmap() {
    if (!state.summaries) return;
    const rows = state.plateFormat === 384 ? 16 : 8;
    const cols = state.plateFormat === 384 ? 24 : 12;
    const metric = $('selHeatmapMetric').value;
    const wellLookup = {};
    for (const w of state.summaries.wells) wellLookup[w.wellId] = w;

    const vals = state.summaries.wells.map((w) => Number(w[metric])).filter(Number.isFinite);
    const minV = vals.length ? Math.min(...vals) : 0;
    const maxV = vals.length ? Math.max(...vals) : 100;

    const grid = $('plateHeatmapGrid');
    grid.style.gridTemplateColumns = `22px repeat(${cols}, minmax(0, 1fr))`;
    grid.innerHTML = '<div class="plate-hdr"></div>';
    for (let c = 1; c <= cols; c++) {
      const ch = document.createElement('div');
      ch.className = 'plate-hdr';
      ch.textContent = String(c);
      grid.appendChild(ch);
    }

    for (let r = 0; r < rows; r++) {
      const rl = HP.ROW_LETTERS[r];
      const rh = document.createElement('div');
      rh.className = 'plate-hdr';
      rh.textContent = rl;
      grid.appendChild(rh);

      for (let c = 1; c <= cols; c++) {
        const wid = rl + String(c).padStart(2, '0');
        const w = wellLookup[wid];
        const cell = document.createElement('div');
        cell.className = `well-cell ${state.plateFormat === 384 ? 'compact' : ''}`;
        if (w) {
          if (metric === 'stacked') {
            cell.innerHTML = `<span class="mono" style="font-weight:700">${wid}</span><div class="well-bar">
              <div style="width:${w.pctG0G1}%;background:${AE.POPULATION_COLORS['G0/G1']}"></div>
              <div style="width:${w.pctS}%;background:${AE.POPULATION_COLORS.S}"></div>
              <div style="width:${w.pctG2}%;background:${AE.POPULATION_COLORS.G2}"></div>
              <div style="width:${w.pctM}%;background:${AE.POPULATION_COLORS.M}"></div>
              <div style="width:${w.pctSubG1}%;background:${AE.POPULATION_COLORS['Sub-G1']}"></div>
            </div>`;
          } else {
            const v = Number(w[metric]);
            const norm = maxV > minV ? (v - minV) / (maxV - minV) : 0.5;
            cell.style.background = lerpHeat(norm);
            cell.style.color = norm > 0.6 ? '#ffffff' : '#0f172a';
            cell.innerHTML = `<span class="mono" style="font-weight:700">${wid}</span>${
              state.plateFormat === 96 ? `<span class="mono">${Number.isFinite(v) ? v.toFixed(1) : '—'}</span>` : ''
            }`;
          }
          cell.title = `${wid} (${w.compound} ${w.concentration ?? ''}${w.concentrationUnit}): n=${w.qcPassedCells}/${w.totalCells} QC-passed`;
          cell.onclick = () => showWellInspector(w);
        } else {
          cell.innerHTML = `<span class="muted">${wid}</span>`;
        }
        grid.appendChild(cell);
      }
    }
    if (state.summaries.wells.length) showWellInspector(state.summaries.wells[0]);
  }

  function showWellInspector(w) {
    $('wellInspectorBox').innerHTML = `
      <h3>Well Inspector — ${esc(w.wellId)} (${esc(w.compound)}${w.concentration != null ? ` ${w.concentration} ${esc(w.concentrationUnit)}` : ''})</h3>
      <p class="muted">Model: <strong>${esc(w.cellLine)}</strong> · Role: <strong>${esc(w.controlType)}</strong> · Denominator: <strong>${esc(state.summaries.denominator)}</strong> (n=${w.denominatorCount})</p>
      <div class="grid-3" style="margin-top:8px;">
        <div>Total / QC-Passed: <strong class="mono">${w.totalCells} / ${w.qcPassedCells}</strong> (${w.qcPassRatePct}%)</div>
        <div>G0/G1: <strong style="color:#2563eb">${w.pctG0G1}%</strong> (${w.countG0G1})</div>
        <div>S Phase: <strong style="color:#16a34a">${w.pctS}%</strong> (${w.countS})</div>
        <div>G2 Phase: <strong style="color:#ea580c">${w.pctG2}%</strong> (${w.countG2})</div>
        <div>M Phase: <strong style="color:#9333ea">${w.pctM}%</strong> (${w.countM})</div>
        <div>Apoptotic (CC3+): <strong style="color:#e11d48">${w.pctApoptotic}%</strong> (${w.countApoptotic})</div>
        <div>Sub-G1: <strong>${w.pctSubG1}%</strong> (${w.countSubG1})</div>
        <div>Polyploid (&gt;4C): <strong>${w.pctPolyploid}%</strong> (${w.countPolyploid})</div>
        <div>Mean Rel. DNA: <strong class="mono">${w.meanDnaNorm}</strong></div>
      </div>
    `;
  }

  function renderTreatmentTableAndSvg() {
    if (!state.summaries) return;
    const tbody = $('treatmentTableBody');
    tbody.innerHTML = state.summaries.treatments
      .map(
        (t) => `<tr>
          <td>${esc(t.cellLine)}</td>
          <td><strong>${esc(t.compound)}</strong></td>
          <td class="num">${t.concentration != null ? `${t.concentration} ${esc(t.concentrationUnit)}` : '—'}</td>
          <td>${esc(t.controlType)}</td>
          <td class="num">${t.nWells}</td>
          <td class="num">${t.meanQcPassedCells}</td>
          <td class="num">${t.meanPctG0G1}% ± ${t.sdPctG0G1}</td>
          <td class="num">${t.meanPctS}% ± ${t.sdPctS}</td>
          <td class="num">${t.meanPctG2}% ± ${t.sdPctG2}</td>
          <td class="num">${t.meanPctM}% ± ${t.sdPctM}</td>
          <td class="num">${t.meanPctApoptotic}% ± ${t.sdPctApoptotic}</td>
        </tr>`
      )
      .join('');
    $('stackedSvgContainer').innerHTML = CH.buildStackedTreatmentSvg(state.summaries.treatments);
  }

  function runPharmacology() {
    if (!state.summaries) return;
    const t0Raw = $('pharmT0').value.trim();
    state.pharmacology = PH.runPharmacologyAnalysis(state.summaries.wells, {
      endpoint: $('pharmEndpoint').value,
      model: $('pharmModel').value,
      direction: $('pharmDirection').value,
      t0BaselineCount: t0Raw !== '' ? Number(t0Raw) : null,
    });

    $('pharmPolicyBanner').textContent = state.pharmacology.gi50Policy;
    CH.drawPharmacologyChart($('canvasPharm'), state.pharmacology, state.darkMode);

    $('pharmTableBody').innerHTML = state.pharmacology.fits
      .map((f) => {
        const ci =
          typeof f.ec50Ci95LowuM === 'number' && typeof f.ec50Ci95HighuM === 'number'
            ? `[${f.ec50Ci95LowuM.toExponential(2)}, ${f.ec50Ci95HighuM.toExponential(2)}]`
            : '—';
        return `<tr>
          <td>${esc(f.cellLine)}</td>
          <td><strong>${esc(f.compound)}</strong></td>
          <td>${esc(f.direction || '—')}</td>
          <td class="num">${f.fitSucceeded && typeof f.relativeEc50nM === 'number' ? f.relativeEc50nM.toFixed(1) : 'N/A'}</td>
          <td class="num">${ci}</td>
          <td class="num">${f.gi50uM != null ? f.gi50uM : '—'}</td>
          <td class="num">${f.gr50uM != null ? f.gr50uM : '—'} / ${f.grmax != null ? f.grmax : '—'}</td>
          <td class="num">${f.emaxFitted ?? '—'}</td>
          <td class="num">${f.hillSlope ?? '—'}</td>
          <td class="num">${f.rSquared ?? '—'}</td>
          <td class="num">${f.rmse ?? '—'}</td>
        </tr>`;
      })
      .join('');
  }

  function runOrganoids3D() {
    if (!state.classification) return;
    const res = AE.analyze3DOrganoids(state.classification.cells, state.plateMap);
    state.organoid3d = res;
    if (!res.available) {
      $('organoidStatus').textContent = res.reason;
      $('organoidKpis').innerHTML = '';
      $('organoidZWarning').classList.add('hidden');
      $('organoidTableBody').innerHTML = '';
      return;
    }
    $('organoidStatus').textContent = `Analyzed ${res.organoidCount} 3D organoids (${res.spatialCellCount.toLocaleString()} QC-passed cells with X/Y/Z spatial coordinates).`;
    $('organoidKpis').innerHTML = `
      <div class="kpi"><div class="kpi-lbl">Organoids Profiled</div><div class="kpi-val">${res.organoidCount}</div></div>
      <div class="kpi"><div class="kpi-lbl">Periphery vs Core S%</div><div class="kpi-val">${res.radialSummary.peripheryPctS}% vs ${res.radialSummary.corePctS}%</div></div>
      <div class="kpi"><div class="kpi-lbl">Organoid S-Phase CV%</div><div class="kpi-val">${res.organoidSPhaseCvPct}%</div></div>
      <div class="kpi"><div class="kpi-lbl">Z-Depth vs DAPI r</div><div class="kpi-val">${res.zDepthAttenuation.pearsonR}</div></div>
    `;
    const zw = $('organoidZWarning');
    zw.classList.remove('hidden');
    zw.textContent = res.zDepthAttenuation.warning;

    $('organoidTableBody').innerHTML = res.organoids
      .slice(0, 80)
      .map(
        (o) => `<tr>
          <td class="mono"><strong>${esc(o.organoidId)}</strong></td>
          <td class="mono">${esc(o.wellId)}</td>
          <td>${esc(o.compound)}</td>
          <td class="num">${o.cellCount}</td>
          <td class="num">${o.pctG0G1}%</td>
          <td class="num">${o.pctS}%</td>
          <td class="num">${o.pctM}%</td>
          <td class="num">${o.pctApoptotic}%</td>
        </tr>`
      )
      .join('');
  }

  function renderScientificBrief() {
    if (!state.summaries) return;
    state.brief = AE.generateScientificBrief(
      state.summaries,
      state.pharmacology,
      state.dnaCalibration,
      state.qc && state.qc.summary
    );
    const obsEl = $('briefObservations');
    if (state.brief.observations.length) {
      obsEl.innerHTML = state.brief.observations
        .map(
          (o) => `<div class="kpi" style="margin-bottom:8px;">
            <div><strong>${esc(o.treatment)}</strong> (${esc(o.cellLine)})</div>
            <div style="font-size:12px;margin-top:3px;"><strong>Observed:</strong> ${esc(o.observedShift)}</div>
            <div style="font-size:12px;color:var(--teal-dark);margin-top:2px;"><strong>Tentative Interpretation:</strong> ${esc(o.tentativeInterpretation)}</div>
            <div class="muted" style="margin-top:2px;">Suggested Follow-Up: ${esc(o.recommendedFollowUp)}</div>
          </div>`
        )
        .join('');
    } else {
      obsEl.innerHTML = '<p class="muted">No large shifts detected vs vehicle control, or vehicle control wells are unassigned.</p>';
    }
    $('briefLimitations').innerHTML = state.brief.limitations.map((l) => `<li>${esc(l)}</li>`).join('');
  }

  function wireEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    $('btnDarkMode').addEventListener('click', () => {
      state.darkMode = !state.darkMode;
      document.documentElement.classList.toggle('dark', state.darkMode);
      $('btnDarkMode').textContent = state.darkMode ? 'Light Mode' : 'Dark Mode';
      if (state.dnaCalibration) CH.drawDnaCalibrationChart($('canvasDnaCal'), state.dnaCalibration, state.darkMode);
      if (state.classification) renderScatter();
      if (state.pharmacology) CH.drawPharmacologyChart($('canvasPharm'), state.pharmacology, state.darkMode);
    });

    $('btnDemo96').addEventListener('click', () => {
      const demo = DG.generateSynthetic96Well(202601);
      const parsed = HP.parseHarmonyText(demo.harmonyText);
      loadParsedDataset(demo.name, parsed, demo.plateMap, demo.t0BaselineCount);
    });

    $('btnDemo3D').addEventListener('click', () => {
      const demo = DG.generateSynthetic3DOrganoids(202603);
      const parsed = HP.parseHarmonyText(demo.harmonyText);
      loadParsedDataset(demo.name, parsed, demo.plateMap, null);
      switchTab('organoids');
    });

    $('fileHarmonyInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const parsed = HP.parseHarmonyText(String(reader.result || ''));
        loadParsedDataset(file.name, parsed, {}, null);
      };
      reader.readAsText(file);
    });

    $('btnValidateMapping').addEventListener('click', () => runFullPipeline(true));

    // Plate map designer actions
    $('btnClearSelection').addEventListener('click', () => {
      state.selectedWells.clear();
      renderPlateDesigner();
    });
    $('btnApplyWellAnnot').addEventListener('click', () => {
      if (!state.selectedWells.size) return;
      const concVal = $('pmConc').value.trim();
      for (const wid of state.selectedWells) {
        state.plateMap[wid] = {
          wellId: wid,
          cellLine: $('pmCellLine').value.trim() || 'HCT116',
          compound: $('pmCompound').value.trim(),
          concentration: concVal !== '' ? Number(concVal) : null,
          concentrationUnit: $('pmUnit').value,
          controlType: $('pmRole').value,
          timePoint: '24h',
          bioRep: $('pmBioRep').value.trim() || 'BR1',
        };
      }
      renderPlateDesigner();
      if (state.parsed) runFullPipeline(false);
    });
    $('filePlateMapInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const res = HP.parsePlateMapCsv(String(reader.result || ''));
        state.plateMap = Object.assign({}, state.plateMap, res.wells);
        renderPlateDesigner();
        if (state.parsed) runFullPipeline(false);
      };
      reader.readAsText(file);
    });
    $('btnExportPlateMap').addEventListener('click', () => {
      const csv = HP.serializePlateMapCsv(state.plateMap);
      EX.triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'oncolab_plate_map.csv');
    });

    // QC & DNA Calibration
    $('btnRunQcCal').addEventListener('click', () => {
      runQcAndCalibration();
      runClassificationAndDownstream();
    });

    // Thresholds & Gating
    $('btnAutoThresholds').addEventListener('click', () => {
      estimateAllThresholds();
      runClassificationAndDownstream();
    });
    $('selTransform').addEventListener('change', () => {
      estimateAllThresholds();
      runClassificationAndDownstream();
    });
    ['edu', 'ph3', 'cc3'].forEach((m) => {
      $(`${m}Method`).addEventListener('change', () => {
        const est = state.thresholdEstimates[m];
        const meth = $(`${m}Method`).value;
        if (est && est.candidates[meth]) {
          $(`${m}Thresh`).value = String(est.candidates[meth].thresholdTransformed);
          syncManualThreshold(m);
          runClassificationAndDownstream();
        }
      });
      $(`${m}Thresh`).addEventListener('change', () => {
        $(`${m}Method`).value = 'manual';
        syncManualThreshold(m);
        runClassificationAndDownstream();
      });
    });
    $('btnRunClassify').addEventListener('click', runClassificationAndDownstream);
    $('selScatterPlot').addEventListener('change', renderScatter);
    $('selScatterWell').addEventListener('change', renderScatter);

    // Plate Viewer & Pharmacology & 3D
    $('selDenominator').addEventListener('change', () => {
      refreshSummariesAndHeatmap();
      runPharmacology();
      renderScientificBrief();
    });
    $('selHeatmapMetric').addEventListener('change', renderPlateHeatmap);
    $('btnFitPharm').addEventListener('click', () => {
      runPharmacology();
      renderScientificBrief();
    });
    $('btnRun3d').addEventListener('click', runOrganoids3D);

    // Exports & Session Save/Restore
    $('btnDownloadStackedSvg').addEventListener('click', () => {
      if (!state.summaries) return;
      const svg = CH.buildStackedTreatmentSvg(state.summaries.treatments);
      EX.triggerDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), 'oncolab_cell_cycle_stacked.svg');
    });
    $('btnExportXlsx').addEventListener('click', () => {
      if (!state.summaries) return;
      const bytes = EX.exportFullExcelWorkbook(state);
      EX.triggerDownload(
        new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        'oncolab_cell_cycle_report.xlsx'
      );
    });
    $('btnExportWellCsv').addEventListener('click', () => {
      if (!state.summaries) return;
      const csv = EX.exportWellSummaryCsv(state.summaries.wells);
      EX.triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'oncolab_well_summaries.csv');
    });
    $('btnExportCellCsv').addEventListener('click', () => {
      if (!state.classification) return;
      const csv = EX.exportSingleCellCsv(state.classification.cells);
      EX.triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'oncolab_single_cell_classified.csv');
    });
    $('btnExportPrismCsv').addEventListener('click', () => {
      if (!state.summaries) return;
      const csv = EX.exportPrismCsv(state.summaries.wells, $('pharmEndpoint').value);
      EX.triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `oncolab_prism_${$('pharmEndpoint').value}.csv`);
    });
    $('btnExportSession').addEventListener('click', () => {
      const payload = {
        app: 'OncoLab Studio — Cell Cycle & Apoptosis Profiler',
        version: '1.0',
        savedAt: new Date().toISOString(),
        datasetName: state.datasetName,
        plateFormat: state.plateFormat,
        mapping: state.mapping,
        plateMap: state.plateMap,
        thresholds: state.thresholds,
        dnaCalibration: state.dnaCalibration ? { g1PeakRaw: state.dnaCalibration.g1PeakRaw, g2PeakRaw: state.dnaCalibration.g2PeakRaw, g2ToG1Ratio: state.dnaCalibration.g2ToG1Ratio } : null,
        treatmentSummaries: state.summaries ? state.summaries.treatments : [],
        pharmacologyFits: state.pharmacology ? state.pharmacology.fits : [],
      };
      EX.triggerDownload(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), 'oncolab_session.json');
    });
    $('fileSessionInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const sess = JSON.parse(String(reader.result || '{}'));
          if (sess.plateMap) state.plateMap = sess.plateMap;
          if (sess.plateFormat) state.plateFormat = sess.plateFormat;
          renderPlateDesigner();
          if (state.parsed) runFullPipeline(false);
          $('importStatus').classList.remove('hidden');
          $('importStatus').textContent = `Restored plate map & configuration from session "${file.name}".`;
        } catch (err) {
          alert(`Could not parse session JSON: ${err.message}`);
        }
      };
      reader.readAsText(file);
    });
    $('btnPrintPdf').addEventListener('click', () => window.print());
  }

  document.addEventListener('DOMContentLoaded', () => {
    wireEvents();
    // Auto-load synthetic 96-well demo so first-time visitors see a live interactive assay immediately
    const demo = DG.generateSynthetic96Well(202601);
    const parsed = HP.parseHarmonyText(demo.harmonyText);
    loadParsedDataset(demo.name, parsed, demo.plateMap, demo.t0BaselineCount);
  });
})();
