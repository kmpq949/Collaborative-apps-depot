/**
 * CrystalPlate — Main Interactive Workbench Controller
 *
 * Orchestrates image ingestion (PNG/JPG/WebP + 8/16-bit TIFF), automatic 6-well & 12-well
 * plate detection, interactive canvas inspection/grid/well dragging, live crystal violet
 * segmentation, Single-Well Inspector, interactive Plate Map, charts, statistics, and exports.
 */
(function (root) {
  'use strict';

  const CP = root.CrystalPlate || {};
  const TiffDecoder = CP.TiffDecoder;
  const PlateGeometry = CP.PlateGeometry;
  const CVEngine = CP.CVEngine;
  const StatsEngine = CP.StatsEngine;
  const DemoGenerator = CP.DemoGenerator;
  const Charts = CP.Charts;
  const Exporter = CP.Exporter;

  const METRIC_META = {
    areaPct: { label: 'Area Covered', unit: '%' },
    colonyIntensityPct: { label: 'Colony Intensity', unit: '%' },
    integratedOD: { label: 'Integrated OD', unit: 'OD·px' },
    normIodSurvivalPct: { label: 'Normalized Survival (IOD)', unit: '%' },
    normAreaSurvivalPct: { label: 'Normalized Survival (Area)', unit: '%' },
    colonyCount: { label: 'Colony Count', unit: 'colonies' },
    survivingFraction: { label: 'Surviving Fraction', unit: 'SF' },
  };

  // Distinct crisp contour colors for split/adjacent colonies
  const COLONY_PALETTE = [
    [16, 185, 129], // emerald
    [6, 182, 212], // cyan
    [245, 158, 11], // amber
    [56, 189, 248], // sky
    [132, 204, 22], // lime
    [251, 146, 60], // orange
  ];

  const state = {
    image: null, // { width, height, data: Uint8ClampedArray }
    imageMeta: null, // { name, width, height, bitDepth }
    demoId: null,
    grid: null,
    params: Object.assign({}, CVEngine.DEFAULT_PARAMS),
    plateMap: {}, // wellId -> { role, condition, dose, doseUnit, cellsSeeded, excluded }
    display: {
      viewMode: 'composite', // 'composite' | 'heatmap' | 'binary' | 'raw'
      maskOpacity: 0.45,
      showBadges: true,
      showContours: true,
      showMargin: true,
    },
    toolMode: 'inspect', // 'inspect' | 'grid' | 'well'
    selectedWellId: 'A1',
    activeTab: 'inspector',
    activeMetric: 'areaPct',
    colonyWellFilter: 'ALL',
    zoom: 1,
    panX: 0,
    panY: 0,
    analysis: null,
    stats: null,
    baseCanvas: null,
    overlayCanvas: null,
    drag: null,
  };

  const dom = {};
  let toastTimer = null;
  let analyzeRaf = null;

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmt(v, d) {
    if (v == null || !Number.isFinite(v)) return '—';
    return Number(v).toFixed(d != null ? d : 1);
  }

  function showToast(msg) {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.remove('show'), 2800);
  }

  // Scientific OD heatmap colormap (dark navy -> teal -> amber -> warm white)
  function odToHeatmapRGB(od) {
    const t = Math.max(0, Math.min(1, od / 1.15));
    const stops = [
      [0.0, 14, 23, 38],
      [0.25, 13, 110, 110],
      [0.55, 20, 184, 166],
      [0.8, 245, 158, 11],
      [1.0, 254, 243, 199],
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      if (t >= a[0] && t <= b[0]) {
        const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
        return [
          Math.round(a[1] + (b[1] - a[1]) * f),
          Math.round(a[2] + (b[2] - a[2]) * f),
          Math.round(a[3] + (b[3] - a[3]) * f),
        ];
      }
    }
    return [254, 243, 199];
  }

  function ensurePlateMapForFormat(format, preserveExisting) {
    const ids = PlateGeometry.getWellIds(format);
    const next = {};
    ids.forEach((id, idx) => {
      if (preserveExisting && state.plateMap[id]) {
        next[id] = Object.assign({}, state.plateMap[id]);
      } else {
        next[id] = {
          role: idx === 0 ? 'control' : 'treatment',
          condition: idx === 0 ? 'Control' : `Well ${id}`,
          dose: null,
          doseUnit: '',
          cellsSeeded: null,
          excluded: false,
        };
      }
    });
    state.plateMap = next;
    if (!next[state.selectedWellId]) {
      state.selectedWellId = ids[0];
    }
  }

  function buildBaseImageCanvas() {
    if (!state.image) return;
    const c = document.createElement('canvas');
    c.width = state.image.width;
    c.height = state.image.height;
    const ctx = c.getContext('2d');
    const imgData = new ImageData(new Uint8ClampedArray(state.image.data), state.image.width, state.image.height);
    ctx.putImageData(imgData, 0, 0);
    state.baseCanvas = c;
  }

  /**
   * Pre-renders the pixel-level segmentation overlay (composite mask / OD heatmap / binary)
   * onto an offscreen canvas at image resolution so pan/zoom/hover stays 60fps.
   */
  function rebuildOverlayCanvas() {
    if (!state.image || !state.analysis) {
      state.overlayCanvas = null;
      return;
    }

    const { width, height } = state.image;
    const mode = state.display.viewMode;
    if (mode === 'raw') {
      state.overlayCanvas = null;
      return;
    }

    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    const outData = ctx.createImageData(width, height);
    const out = outData.data;

    const maskAlpha = Math.round(state.display.maskOpacity * 255);
    const showContours = state.display.showContours;

    for (const w of state.analysis.wells) {
      const { x0, y0, bw, bh } = w.bbox;
      const { mask, colonyLabelMap, odMap, roiMask } = w;

      for (let ly = 0; ly < bh; ly++) {
        const gy = y0 + ly;
        const rowLocal = ly * bw;
        const rowGlobal = gy * width;

        for (let lx = 0; lx < bw; lx++) {
          const lIdx = rowLocal + lx;
          if (!roiMask[lIdx]) continue;
          const gIdx = (rowGlobal + (x0 + lx)) * 4;

          if (mode === 'heatmap') {
            const [r, g, b] = odToHeatmapRGB(odMap[lIdx]);
            out[gIdx] = r;
            out[gIdx + 1] = g;
            out[gIdx + 2] = b;
            out[gIdx + 3] = 235;
          } else if (mode === 'binary') {
            const fg = mask[lIdx] === 1;
            if (fg) {
              const lbl = colonyLabelMap[lIdx];
              const isEdge =
                showContours &&
                lbl > 0 &&
                (lx === 0 ||
                  lx === bw - 1 ||
                  ly === 0 ||
                  ly === bh - 1 ||
                  colonyLabelMap[lIdx - 1] !== lbl ||
                  colonyLabelMap[lIdx + 1] !== lbl ||
                  colonyLabelMap[lIdx - bw] !== lbl ||
                  colonyLabelMap[lIdx + bw] !== lbl);
              if (isEdge) {
                out[gIdx] = 20;
                out[gIdx + 1] = 184;
                out[gIdx + 2] = 166;
                out[gIdx + 3] = 255;
              } else {
                out[gIdx] = 248;
                out[gIdx + 1] = 250;
                out[gIdx + 2] = 252;
                out[gIdx + 3] = 255;
              }
            } else {
              out[gIdx] = 15;
              out[gIdx + 1] = 23;
              out[gIdx + 2] = 36;
              out[gIdx + 3] = 245;
            }
          } else {
            // 'composite'
            if (mask[lIdx] === 1) {
              const lbl = colonyLabelMap[lIdx];
              const col = lbl > 0 ? COLONY_PALETTE[(lbl - 1) % COLONY_PALETTE.length] : [16, 185, 129];
              const isEdge =
                showContours &&
                (lx === 0 ||
                  lx === bw - 1 ||
                  ly === 0 ||
                  ly === bh - 1 ||
                  colonyLabelMap[lIdx - 1] !== lbl ||
                  colonyLabelMap[lIdx + 1] !== lbl ||
                  colonyLabelMap[lIdx - bw] !== lbl ||
                  colonyLabelMap[lIdx + bw] !== lbl);

              if (isEdge) {
                out[gIdx] = col[0];
                out[gIdx + 1] = col[1];
                out[gIdx + 2] = col[2];
                out[gIdx + 3] = 245;
              } else if (maskAlpha > 0) {
                out[gIdx] = 16;
                out[gIdx + 1] = 185;
                out[gIdx + 2] = 129;
                out[gIdx + 3] = maskAlpha;
              }
            }
          }
        }
      }
    }

    ctx.putImageData(outData, 0, 0);
    state.overlayCanvas = c;
  }

  /**
   * Draws the whole plate canvas (image + segmentation overlay + well rings + badges).
   */
  function drawPlateToContext(ctx, canvasW, canvasH, forExport) {
    ctx.save();
    ctx.clearRect(0, 0, canvasW, canvasH);

    if (!state.image || !state.baseCanvas) {
      ctx.restore();
      return;
    }

    if (!forExport) {
      ctx.translate(canvasW / 2 + state.panX, canvasH / 2 + state.panY);
      ctx.scale(state.zoom, state.zoom);
      ctx.translate(-state.image.width / 2, -state.image.height / 2);
    }

    ctx.drawImage(state.baseCanvas, 0, 0);
    if (state.overlayCanvas) {
      ctx.drawImage(state.overlayCanvas, 0, 0);
    }

    const wells = state.stats ? state.stats.wells : state.grid ? PlateGeometry.computeWells(state.grid) : [];
    const invScale = forExport ? 1 : 1 / Math.max(0.25, state.zoom);

    for (const w of wells) {
      const isSelected = !forExport && w.id === state.selectedWellId;
      const meta = state.plateMap[w.id] || {};
      const isExcluded = Boolean(meta.excluded);

      // Outer well boundary ring
      ctx.beginPath();
      ctx.arc(w.cx, w.cy, w.outerRadius, 0, Math.PI * 2);
      ctx.lineWidth = (isSelected ? 2.8 : 1.7) * invScale;
      if (isExcluded) {
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.85)';
      } else if (isSelected) {
        ctx.strokeStyle = '#f59e0b';
      } else if (meta.role === 'control') {
        ctx.strokeStyle = 'rgba(20, 184, 166, 0.92)';
      } else if (meta.role === 'blank') {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.9)';
      } else {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
      }
      ctx.stroke();

      // Inner rim-exclusion margin ring
      if (state.display.showMargin && w.innerRadius < w.outerRadius - 1) {
        ctx.save();
        ctx.setLineDash([5 * invScale, 4 * invScale]);
        ctx.beginPath();
        ctx.arc(w.cx, w.cy, w.innerRadius, 0, Math.PI * 2);
        ctx.lineWidth = 1.2 * invScale;
        ctx.strokeStyle = isSelected ? 'rgba(251, 191, 36, 0.85)' : 'rgba(255, 255, 255, 0.58)';
        ctx.stroke();
        ctx.restore();
      }

      // Crosshair center handle in Move Well or Adjust Grid mode
      if (!forExport && (state.toolMode === 'well' || state.toolMode === 'grid')) {
        const ch = 6 * invScale;
        ctx.beginPath();
        ctx.moveTo(w.cx - ch, w.cy);
        ctx.lineTo(w.cx + ch, w.cy);
        ctx.moveTo(w.cx, w.cy - ch);
        ctx.lineTo(w.cx, w.cy + ch);
        ctx.lineWidth = 1.4 * invScale;
        ctx.strokeStyle = isSelected ? '#f59e0b' : 'rgba(255,255,255,0.8)';
        ctx.stroke();
      }

      // Excluded diagonal strike
      if (isExcluded) {
        const d = w.outerRadius * 0.65;
        ctx.beginPath();
        ctx.moveTo(w.cx - d, w.cy - d);
        ctx.lineTo(w.cx + d, w.cy + d);
        ctx.moveTo(w.cx + d, w.cy - d);
        ctx.lineTo(w.cx - d, w.cy + d);
        ctx.lineWidth = 2.2 * invScale;
        ctx.strokeStyle = 'rgba(220, 38, 38, 0.72)';
        ctx.stroke();
      }

      // Floating Well Metric Badge
      if (state.display.showBadges && w.areaPct != null) {
        const badgeText = isExcluded
          ? `${w.id} · EXCL`
          : `${w.id} · ${w.areaPct.toFixed(1)}% · ${w.colonyCount}`;
        const fontSize = Math.max(10, Math.min(14, w.outerRadius * 0.145));
        ctx.font = `700 ${fontSize}px 'JetBrains Mono', ui-monospace, monospace`;
        const tw = ctx.measureText(badgeText).width;
        const padX = fontSize * 0.55;
        const bh = fontSize * 1.6;
        const bx = w.cx - (tw + padX * 2) / 2;
        const by = w.cy - w.outerRadius - bh * 0.35;

        ctx.fillStyle = isSelected ? 'rgba(180, 83, 9, 0.94)' : 'rgba(15, 23, 42, 0.86)';
        ctx.beginPath();
        const rad = 4;
        ctx.roundRect(bx, by, tw + padX * 2, bh, rad);
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, w.cx, by + bh / 2 + 0.5);
      }
    }

    ctx.restore();
  }

  function renderPlateCanvas() {
    if (!dom.plateCanvas || !dom.canvasViewport) return;
    const rect = dom.canvasViewport.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(300, Math.floor(rect.width));
    const ch = Math.max(240, Math.floor(rect.height));

    if (dom.plateCanvas.width !== Math.floor(cw * dpr) || dom.plateCanvas.height !== Math.floor(ch * dpr)) {
      dom.plateCanvas.width = Math.floor(cw * dpr);
      dom.plateCanvas.height = Math.floor(ch * dpr);
      dom.plateCanvas.style.width = `${cw}px`;
      dom.plateCanvas.style.height = `${ch}px`;
    }

    const ctx = dom.plateCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPlateToContext(ctx, cw, ch, false);

    if (dom.zoomLabel) {
      dom.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    }
  }

  function fitPlateToViewport() {
    if (!state.image || !dom.canvasViewport) return;
    const rect = dom.canvasViewport.getBoundingClientRect();
    const vw = Math.max(300, rect.width - 28);
    const vh = Math.max(240, rect.height - 28);
    state.zoom = Math.min(vw / state.image.width, vh / state.image.height, 2.5);
    state.panX = 0;
    state.panY = 0;
    renderPlateCanvas();
  }

  /**
   * Converts viewport pointer coordinates to image pixel coordinates.
   */
  function clientToImageCoords(clientX, clientY) {
    const rect = dom.plateCanvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cw = rect.width;
    const ch = rect.height;
    const ix = (sx - (cw / 2 + state.panX)) / state.zoom + state.image.width / 2;
    const iy = (sy - (ch / 2 + state.panY)) / state.zoom + state.image.height / 2;
    return { x: ix, y: iy };
  }

  /**
   * Runs full segmentation + normalization + statistics and refreshes every view.
   */
  function runAnalysis() {
    if (!state.image || !state.grid) return;

    const wells = PlateGeometry.computeWells(state.grid);
    const calibration = PlateGeometry.getCalibration(state.grid);
    state.analysis = CVEngine.analyzePlate(state.image, wells, state.plateMap, calibration, state.params);
    state.stats = StatsEngine.computeStatistics(state.analysis, state.activeMetric);

    rebuildOverlayCanvas();
    renderPlateCanvas();
    renderStatusAndKPIs();
    renderWellInspector();
    renderPlateMap();
    renderResultsTable();
    renderChartsAndGroupStats();
    renderColonyCatalog();
  }

  function scheduleAnalysis() {
    if (analyzeRaf) cancelAnimationFrame(analyzeRaf);
    analyzeRaf = requestAnimationFrame(() => {
      analyzeRaf = null;
      runAnalysis();
    });
  }

  function syncSidebarControlsFromState() {
    if (!state.grid) return;
    const fmtId = state.grid.format;
    dom.plateFormatSelect.value = fmtId;
    dom.orientationSelect.value = state.grid.orientation;
    dom.topFormatToggle.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.format === fmtId);
    });

    const maxR = state.image ? Math.round(Math.min(state.image.width, state.image.height) * 0.42) : 420;
    dom.sliderWellRadius.max = String(Math.max(100, maxR));
    dom.sliderWellRadius.value = String(Math.round(state.grid.wellRadius));
    dom.valWellRadius.textContent = `${Math.round(state.grid.wellRadius)} px`;

    dom.sliderMarginPct.value = String(Math.round(state.grid.marginPct));
    dom.valMarginPct.textContent = `${Math.round(state.grid.marginPct)}%`;

    const avgPitch = (state.grid.pitchX + state.grid.pitchY) / 2;
    const maxP = state.image ? Math.round(Math.max(state.image.width, state.image.height) * 0.7) : 900;
    dom.sliderPitchScale.max = String(Math.max(200, maxP));
    dom.sliderPitchScale.value = String(Math.round(avgPitch));
    dom.valPitchScale.textContent = `${Math.round(avgPitch)} px`;

    dom.sliderAngleDeg.value = String(state.grid.angleDeg || 0);
    dom.valAngleDeg.textContent = `${Number(state.grid.angleDeg || 0).toFixed(1)}°`;
    dom.inputWellDiameterMm.value = String(state.grid.wellDiameterMm);

    // Segmentation params
    dom.opticalModeSelect.value = state.params.opticalMode;
    dom.bgModeSelect.value = state.params.bgMode;
    dom.thresholdMethodSelect.value = state.params.thresholdMethod;
    const isManual = state.params.thresholdMethod === 'manual';
    dom.manualThresholdGroup.style.display = isManual ? 'block' : 'none';
    dom.offsetThresholdGroup.style.display = isManual ? 'none' : 'block';

    dom.sliderManualThreshold.value = String(state.params.manualThreshold);
    dom.valManualThreshold.textContent = Number(state.params.manualThreshold).toFixed(2);
    dom.sliderThresholdOffset.value = String(state.params.thresholdOffset);
    dom.valThresholdOffset.textContent =
      (state.params.thresholdOffset >= 0 ? '+' : '') + Number(state.params.thresholdOffset).toFixed(2);

    dom.sliderMinAreaMm2.value = String(state.params.minColonyAreaMm2);
    dom.valMinAreaMm2.textContent = `${Number(state.params.minColonyAreaMm2).toFixed(2)} mm²`;
    dom.chkDespeckle.checked = Boolean(state.params.despeckle);
    dom.chkSplitColonies.checked = Boolean(state.params.splitColonies);
    dom.watershedSensGroup.style.display = state.params.splitColonies ? 'block' : 'none';
    dom.sliderWatershedSens.value = String(state.params.watershedSensitivity);
    dom.valWatershedSens.textContent = String(state.params.watershedSensitivity);

    // Display overlay
    dom.viewModeBar.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.display.viewMode);
    });
    dom.sliderMaskOpacity.value = String(Math.round(state.display.maskOpacity * 100));
    dom.valMaskOpacity.textContent = `${Math.round(state.display.maskOpacity * 100)}%`;
    dom.chkShowBadges.checked = state.display.showBadges;
    dom.chkShowContours.checked = state.display.showContours;
    dom.chkShowMargin.checked = state.display.showMargin;
  }

  function renderStatusAndKPIs() {
    if (!state.analysis || !state.stats) return;
    const a = state.analysis;
    const s = state.stats;
    const spec = PlateGeometry.getPlateSpec(state.grid.format);

    dom.plateStatusBadge.textContent = `${spec.id.toUpperCase()} · ${a.mmPerPx.toFixed(3)} mm/px · T=${a.thresholdUsed.toFixed(2)} OD`;

    dom.kpiActiveWells.textContent = `${a.summary.includedWells} / ${a.summary.totalWells}`;
    dom.kpiCalibration.textContent = `Scale: ${a.mmPerPx.toFixed(3)} mm/px (Ø ${state.grid.wellDiameterMm} mm)`;

    dom.kpiMeanArea.textContent = `${a.summary.meanAreaPct.toFixed(1)}%`;
    dom.kpiThresholdSub.textContent = `${state.params.thresholdMethod.toUpperCase()} T = ${a.thresholdUsed.toFixed(3)} OD`;

    dom.kpiTotalColonies.textContent = String(a.summary.totalColonies);
    const diams = a.colonies.map((c) => c.equivDiameterMm).sort((x, y) => x - y);
    const medD = diams.length ? diams[Math.floor(diams.length / 2)] : 0;
    dom.kpiColonyDiamSub.textContent = diams.length ? `Median Ø: ${medD.toFixed(2)} mm` : 'No discrete colonies';

    if (s.baselines.ctrlIODRaw != null) {
      dom.kpiCtrlIod.textContent = Math.round(s.baselines.ctrlIODRaw).toLocaleString();
      dom.kpiCtrlAreaSub.textContent = `Control Area: ${s.baselines.ctrlAreaRaw.toFixed(1)}%`;
    } else {
      dom.kpiCtrlIod.textContent = '—';
      dom.kpiCtrlAreaSub.textContent = 'Assign a Control well';
    }

    if (s.doseResponse) {
      const ic = s.doseResponse.ic50;
      const icStr = ic >= 100 ? ic.toFixed(1) : ic >= 10 ? ic.toFixed(2) : ic.toFixed(3);
      dom.kpiIc50.textContent = `${icStr} ${s.doseUnit || ''}`.trim();
      dom.kpiIc50Sub.textContent = `4PL R² = ${s.doseResponse.r2.toFixed(3)} · Hill = ${s.doseResponse.hillSlope.toFixed(2)}`;
    } else {
      dom.kpiIc50.textContent = '—';
      dom.kpiIc50Sub.textContent = 'Assign ≥3 numeric doses';
    }
  }

  function renderWellInspector() {
    if (!state.stats || !state.stats.wells.length) return;
    let well = state.stats.wells.find((w) => w.id === state.selectedWellId);
    if (!well) {
      well = state.stats.wells[0];
      state.selectedWellId = well.id;
    }

    const rolePillClass =
      well.role === 'control' ? 'pill-control' : well.role === 'blank' ? 'pill-blank' : 'pill-treatment';
    dom.inspWellTitle.className = `well-role-pill ${rolePillClass}`;
    dom.inspWellTitle.textContent = `${well.id} · ${well.condition}`;

    dom.btnToggleExcludeWell.textContent = well.excluded ? 'Include Well' : 'Exclude Well';
    dom.btnToggleExcludeWell.className = well.excluded ? 'btn btn-sm btn-teal-soft' : 'btn btn-sm btn-danger-soft';

    // Draw zoomed single-well canvas
    const canvas = dom.wellInspectorCanvas;
    const ctx = canvas.getContext('2d');
    const S = canvas.width;
    ctx.clearRect(0, 0, S, S);

    if (state.baseCanvas) {
      const padR = well.outerRadius * 1.15;
      const sx = well.cx - padR;
      const sy = well.cy - padR;
      const sw = padR * 2;
      ctx.drawImage(state.baseCanvas, sx, sy, sw, sw, 0, 0, S, S);
      if (state.overlayCanvas) {
        ctx.drawImage(state.overlayCanvas, sx, sy, sw, sw, 0, 0, S, S);
      }

      const scale = S / sw;
      // Outer ring
      ctx.beginPath();
      ctx.arc(S / 2, S / 2, well.outerRadius * scale, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = well.excluded ? '#ef4444' : '#f59e0b';
      ctx.stroke();

      // Inner rim-exclusion margin ring
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(S / 2, S / 2, well.innerRadius * scale, 0, Math.PI * 2);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
      ctx.stroke();
      ctx.restore();
    }

    // Metrics grid
    const survStr =
      well.normIodSurvivalPct != null ? `${well.normIodSurvivalPct.toFixed(1)}%` : '—';
    const peSfStr =
      well.platingEfficiencyPct != null
        ? `${well.platingEfficiencyPct.toFixed(1)}%${well.survivingFraction != null ? ` / SF ${well.survivingFraction.toFixed(2)}` : ''}`
        : '—';

    dom.inspMetricsGrid.innerHTML = `
      <div class="insp-metric"><div class="lbl">Area Covered</div><div class="val">${well.areaPct.toFixed(2)}%</div></div>
      <div class="insp-metric"><div class="lbl">Colony Intensity</div><div class="val">${well.colonyIntensityPct.toFixed(2)}%</div></div>
      <div class="insp-metric"><div class="lbl">Integrated OD</div><div class="val">${Math.round(well.integratedOD).toLocaleString()}</div></div>
      <div class="insp-metric"><div class="lbl">Colony Count</div><div class="val">${well.colonyCount}</div></div>
      <div class="insp-metric"><div class="lbl">Norm. Survival</div><div class="val">${survStr}</div></div>
      <div class="insp-metric"><div class="lbl">PE / SF</div><div class="val">${peSfStr}</div></div>
    `;

    // OD histogram
    dom.wellHistContainer.innerHTML = Charts.renderWellHistogramSvg(well, state.analysis.thresholdUsed);

    // Sync metadata inputs
    const meta = state.plateMap[well.id] || {};
    dom.inspRole.value = meta.role || 'treatment';
    dom.inspCondition.value = meta.condition || '';
    dom.inspDose.value = meta.dose != null ? String(meta.dose) : '';
    dom.inspDoseUnit.value = meta.doseUnit || '';
    dom.inspCellsSeeded.value = meta.cellsSeeded != null ? String(meta.cellsSeeded) : '';
  }

  function renderPlateMap() {
    if (!state.stats || !state.grid) return;
    const spec = PlateGeometry.getPlateSpec(state.grid.format);
    dom.plateMapGrid.className = `plate-map-grid cols-${spec.cols}`;
    dom.plateMapGrid.innerHTML = state.stats.wells
      .map((w) => {
        const sel = w.id === state.selectedWellId ? 'selected' : '';
        const excl = w.excluded ? 'excluded' : '';
        const roleCls = `role-${w.role || 'treatment'}`;
        const pillCls =
          w.role === 'control' ? 'pill-control' : w.role === 'blank' ? 'pill-blank' : 'pill-treatment';
        const doseTxt = w.dose != null ? ` · ${w.dose}${w.doseUnit ? ' ' + w.doseUnit : ''}` : '';
        return `
          <button type="button" class="well-tile ${roleCls} ${sel} ${excl}" data-well-id="${esc(w.id)}">
            <span class="well-tile-id">${esc(w.id)}</span>
            <span class="well-role-pill ${pillCls}">${esc(w.role)}</span>
            <span class="well-tile-cond" title="${esc(w.condition + doseTxt)}">${esc(w.condition)}${esc(doseTxt)}</span>
            <span class="well-tile-stat">${w.areaPct.toFixed(1)}% · ${w.colonyCount} col</span>
          </button>
        `;
      })
      .join('');

    dom.plateMapGrid.querySelectorAll('.well-tile').forEach((tile) => {
      tile.addEventListener('click', () => {
        state.selectedWellId = tile.dataset.wellId;
        renderPlateCanvas();
        renderWellInspector();
        renderPlateMap();
        renderResultsTable();
      });
    });
  }

  function renderResultsTable() {
    if (!state.stats) return;
    dom.resultsTableBody.innerHTML = state.stats.wells
      .map((w) => {
        const rowCls = `${w.id === state.selectedWellId ? 'selected-row' : ''} ${w.excluded ? 'excluded-row' : ''}`;
        const pillCls =
          w.role === 'control' ? 'pill-control' : w.role === 'blank' ? 'pill-blank' : 'pill-treatment';
        const doseStr = w.dose != null ? `${w.dose} ${w.doseUnit || ''}`.trim() : '—';
        const survStr = w.normIodSurvivalPct != null ? `${w.normIodSurvivalPct.toFixed(1)}%` : '—';
        const peStr =
          w.platingEfficiencyPct != null
            ? `${w.platingEfficiencyPct.toFixed(1)}%${w.survivingFraction != null ? ` / ${w.survivingFraction.toFixed(2)}` : ''}`
            : '—';
        const qcHtml = (w.qcFlags || []).length
          ? w.qcFlags
              .map(
                (f) =>
                  `<span class="well-role-pill ${f === 'Excluded' ? 'pill-danger' : 'pill-warn'}">${esc(f)}</span>`
              )
              .join(' ')
          : '<span style="color: var(--ok); font-weight: 600;">OK</span>';

        return `
          <tr class="${rowCls}" data-well-id="${esc(w.id)}" style="cursor: pointer;">
            <td class="mono"><strong>${esc(w.id)}</strong></td>
            <td><span class="well-role-pill ${pillCls}">${esc(w.role)}</span></td>
            <td>${esc(w.condition)}</td>
            <td class="mono">${esc(doseStr)}</td>
            <td>
              <div class="bar-cell">
                <span class="mono" style="min-width: 44px;">${w.areaPct.toFixed(1)}%</span>
                <div class="mini-bar-track"><div class="mini-bar-fill" style="width: ${Math.min(100, w.areaPct).toFixed(1)}%;"></div></div>
              </div>
            </td>
            <td class="mono">${w.colonyIntensityPct.toFixed(1)}%</td>
            <td class="mono">${w.meanStainedOD.toFixed(3)}</td>
            <td class="mono">${Math.round(w.integratedOD).toLocaleString()}</td>
            <td class="mono"><strong>${survStr}</strong></td>
            <td class="mono">${w.colonyCount}</td>
            <td class="mono">${w.medianColonyDiameterMm > 0 ? w.medianColonyDiameterMm.toFixed(2) : '—'}</td>
            <td class="mono">${peStr}</td>
            <td>${qcHtml}</td>
          </tr>
        `;
      })
      .join('');

    dom.resultsTableBody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.selectedWellId = tr.dataset.wellId;
        switchTab('inspector');
        renderPlateCanvas();
        renderWellInspector();
        renderPlateMap();
        renderResultsTable();
      });
    });
  }

  function renderChartsAndGroupStats() {
    if (!state.stats) return;
    const meta = METRIC_META[state.activeMetric] || METRIC_META.areaPct;
    dom.groupChartContainer.innerHTML = Charts.renderGroupComparisonSvg(
      state.stats,
      state.activeMetric,
      meta.label,
      meta.unit
    );
    dom.doseChartContainer.innerHTML = Charts.renderDoseResponseSvg(state.stats);

    dom.groupStatsTableBody.innerHTML = state.stats.groups
      .map((g) => {
        const pillCls = g.role === 'control' ? 'pill-control' : 'pill-treatment';
        const pStr =
          g.welch && g.welch.pValue != null
            ? g.welch.pValue < 0.0001
              ? '< 0.0001'
              : g.welch.pValue.toFixed(4)
            : '—';
        const survStr =
          g.normIodSurvivalMean != null
            ? `${g.normIodSurvivalMean.toFixed(1)}%${g.normIodSurvivalSD != null ? ` ± ${g.normIodSurvivalSD.toFixed(1)}` : ''}`
            : '—';
        return `
          <tr>
            <td><strong>${esc(g.condition)}</strong></td>
            <td><span class="well-role-pill ${pillCls}">${esc(g.role)}</span></td>
            <td class="mono">${g.n}</td>
            <td class="mono">${esc(g.wellIds.join(', '))}</td>
            <td class="mono">${g.areaPctMean.toFixed(1)}% ± ${g.areaPctSD.toFixed(1)}</td>
            <td class="mono">${g.areaPctCV != null ? g.areaPctCV.toFixed(1) + '%' : '—'}</td>
            <td class="mono">${Math.round(g.integratedODMean).toLocaleString()}</td>
            <td class="mono"><strong>${survStr}</strong></td>
            <td class="mono">${g.colonyCountMean.toFixed(1)} ± ${g.colonyCountSD.toFixed(1)}</td>
            <td class="mono">${pStr}</td>
            <td class="mono"><strong>${esc(g.welch ? g.welch.stars : '—')}</strong></td>
          </tr>
        `;
      })
      .join('');
  }

  function renderColonyCatalog() {
    if (!state.analysis || !state.stats) return;
    const wells = state.stats.wells;
    const prevVal = state.colonyWellFilter;

    dom.colonyWellFilter.innerHTML =
      `<option value="ALL">All Active Wells (${state.analysis.colonies.length})</option>` +
      wells
        .map(
          (w) =>
            `<option value="${esc(w.id)}">${esc(w.id)} — ${esc(w.condition)} (${w.colonyCount})</option>`
        )
        .join('');

    if (prevVal === 'ALL' || wells.some((w) => w.id === prevVal)) {
      dom.colonyWellFilter.value = prevVal;
    } else {
      state.colonyWellFilter = 'ALL';
      dom.colonyWellFilter.value = 'ALL';
    }

    const condByWell = new Map(wells.map((w) => [w.id, w.condition]));
    const filtered =
      state.colonyWellFilter === 'ALL'
        ? state.analysis.colonies
        : state.analysis.colonies.filter((c) => c.wellId === state.colonyWellFilter);

    dom.colonyCountSummary.textContent = `${filtered.length} ${filtered.length === 1 ? 'colony' : 'colonies'}`;
    dom.colonyHistContainer.innerHTML = Charts.renderColonySizeHistSvg(filtered);

    const capped = filtered.slice(0, 400);
    dom.colonyTableBody.innerHTML = capped.length
      ? capped
          .map(
            (c) => `
            <tr>
              <td class="mono">${c.id}</td>
              <td class="mono"><strong>${esc(c.wellId)}</strong></td>
              <td>${esc(condByWell.get(c.wellId) || c.wellId)}</td>
              <td class="mono">${c.cx.toFixed(0)}, ${c.cy.toFixed(0)}</td>
              <td class="mono">${c.areaMm2.toFixed(2)}</td>
              <td class="mono">${c.equivDiameterMm.toFixed(2)}</td>
              <td class="mono">${c.meanOD.toFixed(3)}</td>
              <td class="mono">${c.integratedOD.toFixed(1)}</td>
              <td class="mono">${c.circularity.toFixed(2)}</td>
              <td>${c.wasSplit ? '<span class="well-role-pill pill-control">Split</span>' : '—'}</td>
            </tr>
          `
          )
          .join('')
      : `<tr><td colspan="10" style="text-align:center; color: var(--muted); padding: 18px;">No discrete colonies in current selection.</td></tr>`;
  }

  function switchTab(tabId) {
    state.activeTab = tabId;
    dom.workspaceTabs.querySelectorAll('.tab-btn').forEach((btn) => {
      const isAct = btn.dataset.tab === tabId;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `tab-${tabId}`);
    });
  }

  /**
   * Loads an RGBA image buffer into the workbench and runs Auto Well Detection.
   */
  function loadImageBuffer(width, height, rgba, meta, options) {
    const opts = options || {};
    state.image = { width, height, data: rgba };
    state.imageMeta = Object.assign({ name: 'plate.png', width, height, bitDepth: 8 }, meta || {});
    state.demoId = opts.demoId || null;

    dom.emptyDropZone.classList.add('hidden');
    buildBaseImageCanvas();

    const targetFormat = opts.format || (state.grid ? state.grid.format : '6-well');
    if (opts.plateMap) {
      state.plateMap = JSON.parse(JSON.stringify(opts.plateMap));
      state.selectedWellId = PlateGeometry.getWellIds(targetFormat)[0];
    } else {
      ensurePlateMapForFormat(targetFormat, false);
    }

    if (opts.params) {
      state.params = Object.assign({}, CVEngine.DEFAULT_PARAMS, opts.params);
    }

    if (opts.grid) {
      state.grid = JSON.parse(JSON.stringify(opts.grid));
    } else {
      const detected = PlateGeometry.autoDetectPlateGrid(rgba, width, height, targetFormat, {
        marginPct: state.grid ? state.grid.marginPct : 9,
        refinePerWell: dom.chkRefinePerWell ? dom.chkRefinePerWell.checked : false,
      });
      state.grid = detected.grid;
      if (detected.detected) {
        showToast(`Auto-detected ${targetFormat} plate grid (${Math.round(detected.confidence * 100)}% rim match).`);
      } else {
        showToast(`Loaded ${width}×${height} image — adjust grid overlay to match your plate.`);
      }
    }

    syncSidebarControlsFromState();
    fitPlateToViewport();
    runAnalysis();
  }

  /**
   * Decodes user-selected PNG, JPG, WebP, or 8/16-bit TIFF image completely client-side.
   */
  async function handleImageFile(file) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const lower = (file.name || '').toLowerCase();

      if (TiffDecoder.isTiffBuffer(buf) || lower.endsWith('.tif') || lower.endsWith('.tiff')) {
        const decoded = await TiffDecoder.decodeTiff(buf);
        const { width, height, rgba } = downsampleIfHuge(decoded.width, decoded.height, decoded.rgba, 1800);
        loadImageBuffer(width, height, rgba, {
          name: file.name,
          width,
          height,
          bitDepth: decoded.bitsPerSample || 8,
        });
        return;
      }

      const blobUrl = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image file.'));
        el.src = blobUrl;
      });
      URL.revokeObjectURL(blobUrl);

      const maxDim = 1800;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(16, Math.round(img.naturalWidth * scale));
      const h = Math.max(16, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);

      loadImageBuffer(w, h, imgData.data, {
        name: file.name,
        width: w,
        height: h,
        bitDepth: 8,
      });
    } catch (err) {
      showToast(`Error loading image: ${err.message || err}`);
    }
  }

  function downsampleIfHuge(width, height, rgba, maxDim) {
    if (Math.max(width, height) <= maxDim) return { width, height, rgba };
    const scale = maxDim / Math.max(width, height);
    const nw = Math.round(width * scale);
    const nh = Math.round(height * scale);
    const srcC = document.createElement('canvas');
    srcC.width = width;
    srcC.height = height;
    srcC.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    const dstC = document.createElement('canvas');
    dstC.width = nw;
    dstC.height = nh;
    dstC.getContext('2d').drawImage(srcC, 0, 0, nw, nh);
    return { width: nw, height: nh, rgba: dstC.getContext('2d').getImageData(0, 0, nw, nh).data };
  }

  function loadDemo(demoKey) {
    const demo =
      demoKey === '12-well-survival'
        ? DemoGenerator.generateTwelveWellSurvivalDemo()
        : DemoGenerator.generateSixWellClonogenicDemo();

    // Run real auto-detection on the synthetic demo so users see authentic auto-alignment!
    loadImageBuffer(
      demo.width,
      demo.height,
      demo.rgba,
      { name: `${demo.id}.png`, width: demo.width, height: demo.height, bitDepth: 8 },
      {
        demoId: demo.id,
        format: demo.format,
        plateMap: demo.plateMap,
        params: demo.recommendedParams,
      }
    );
    showToast(`Loaded ${demo.title}`);
  }

  function setPlateFormat(newFormat) {
    if (!state.image) {
      dom.plateFormatSelect.value = newFormat;
      dom.topFormatToggle.querySelectorAll('button').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.format === newFormat);
      });
      return;
    }

    const spec = PlateGeometry.getPlateSpec(newFormat);
    ensurePlateMapForFormat(newFormat, false);
    const detected = PlateGeometry.autoDetectPlateGrid(state.image.data, state.image.width, state.image.height, newFormat, {
      marginPct: state.grid ? state.grid.marginPct : 9,
      wellDiameterMm: spec.wellDiameterMm,
      refinePerWell: dom.chkRefinePerWell.checked,
    });
    state.grid = detected.grid;
    syncSidebarControlsFromState();
    runAnalysis();
    showToast(`Switched to ${spec.label}`);
  }

  function applyPlatePreset(preset) {
    if (!state.grid) return;
    const spec = PlateGeometry.getPlateSpec(state.grid.format);
    const ids = PlateGeometry.getWellIds(state.grid.format);

    if (preset === 'rows') {
      const rowNames = spec.rows === 2 ? ['Control', 'Treatment'] : ['Control', 'Treatment A', 'Treatment B'];
      for (let r = 0; r < spec.rows; r++) {
        for (let c = 0; c < spec.cols; c++) {
          const id = `${spec.rowLabels[r]}${spec.colLabels[c]}`;
          state.plateMap[id] = {
            role: r === 0 ? 'control' : 'treatment',
            condition: rowNames[r] || `Row ${spec.rowLabels[r]}`,
            dose: r === 0 ? 0 : null,
            doseUnit: '',
            cellsSeeded: state.plateMap[id]?.cellsSeeded ?? null,
            excluded: false,
          };
        }
      }
      showToast('Applied Row Replicates plate map.');
    } else if (preset === 'cols') {
      const doses = spec.cols === 3 ? [0, 10, 100] : [0, 10, 50, 250];
      for (let r = 0; r < spec.rows; r++) {
        for (let c = 0; c < spec.cols; c++) {
          const id = `${spec.rowLabels[r]}${spec.colLabels[c]}`;
          const d = doses[c];
          state.plateMap[id] = {
            role: c === 0 ? 'control' : 'treatment',
            condition: c === 0 ? 'Vehicle (0 nM)' : `${d} nM`,
            dose: d,
            doseUnit: 'nM',
            cellsSeeded: state.plateMap[id]?.cellsSeeded ?? null,
            excluded: false,
          };
        }
      }
      showToast('Applied Column Dose–Response plate map.');
    } else if (preset === 'last-blank') {
      const lastId = ids[ids.length - 1];
      state.plateMap[lastId] = {
        role: 'blank',
        condition: 'Blank (Media)',
        dose: null,
        doseUnit: state.plateMap[lastId]?.doseUnit || '',
        cellsSeeded: null,
        excluded: false,
      };
      showToast(`Marked well ${lastId} as Blank.`);
    } else if (preset === 'clear') {
      ensurePlateMapForFormat(state.grid.format, false);
      showToast('Reset plate map labels.');
    }

    runAnalysis();
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function getExportStem() {
    const base = (state.imageMeta?.name || 'crystalplate').replace(/\.[^.]+$/, '');
    return base.replace(/[^a-zA-Z0-9_-]+/g, '_');
  }

  function setupCanvasPointerEvents() {
    const canvas = dom.plateCanvas;

    canvas.addEventListener('pointerdown', (e) => {
      if (!state.image || !state.grid) return;
      canvas.setPointerCapture(e.pointerId);
      const pt = clientToImageCoords(e.clientX, e.clientY);
      const wells = PlateGeometry.computeWells(state.grid);
      const hit = PlateGeometry.hitTestWell(wells, pt.x, pt.y, true);

      if (state.toolMode === 'inspect') {
        if (hit) {
          state.selectedWellId = hit.id;
          renderPlateCanvas();
          renderWellInspector();
          renderPlateMap();
          renderResultsTable();
        } else {
          // Pan canvas when dragging background in inspect mode
          state.drag = {
            kind: 'pan',
            startClientX: e.clientX,
            startClientY: e.clientY,
            origPanX: state.panX,
            origPanY: state.panY,
          };
        }
        return;
      }

      if (state.toolMode === 'grid') {
        state.drag = {
          kind: e.shiftKey ? 'scale-grid' : 'move-grid',
          startImgX: pt.x,
          startImgY: pt.y,
          origCenterX: state.grid.centerX,
          origCenterY: state.grid.centerY,
          origPitchX: state.grid.pitchX,
          origPitchY: state.grid.pitchY,
          origRadius: state.grid.wellRadius,
        };
        return;
      }

      if (state.toolMode === 'well' && hit) {
        state.selectedWellId = hit.id;
        const dist = Math.hypot(pt.x - hit.cx, pt.y - hit.cy);
        const onRim = dist > hit.outerRadius * 0.78;
        const prevOff = (state.grid.perWellOffsets && state.grid.perWellOffsets[hit.id]) || { dx: 0, dy: 0, dr: 0 };
        state.drag = {
          kind: onRim ? 'resize-well' : 'move-well',
          wellId: hit.id,
          wellCx: hit.cx,
          wellCy: hit.cy,
          startImgX: pt.x,
          startImgY: pt.y,
          startDist: dist,
          origOff: Object.assign({}, prevOff),
        };
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!state.image || !state.grid) return;
      const pt = clientToImageCoords(e.clientX, e.clientY);

      if (state.drag) {
        if (state.drag.kind === 'pan') {
          state.panX = state.drag.origPanX + (e.clientX - state.drag.startClientX);
          state.panY = state.drag.origPanY + (e.clientY - state.drag.startClientY);
          renderPlateCanvas();
          return;
        }
        if (state.drag.kind === 'move-grid') {
          state.grid.centerX = state.drag.origCenterX + (pt.x - state.drag.startImgX);
          state.grid.centerY = state.drag.origCenterY + (pt.y - state.drag.startImgY);
          renderPlateCanvas();
          return;
        }
        if (state.drag.kind === 'scale-grid') {
          const factor = Math.max(0.4, Math.min(2.2, 1 + (pt.x - state.drag.startImgX) / 260));
          state.grid.pitchX = state.drag.origPitchX * factor;
          state.grid.pitchY = state.drag.origPitchY * factor;
          state.grid.wellRadius = state.drag.origRadius * factor;
          syncSidebarControlsFromState();
          renderPlateCanvas();
          return;
        }
        if (state.drag.kind === 'move-well') {
          state.grid.perWellOffsets = state.grid.perWellOffsets || {};
          state.grid.perWellOffsets[state.drag.wellId] = {
            dx: state.drag.origOff.dx + (pt.x - state.drag.startImgX),
            dy: state.drag.origOff.dy + (pt.y - state.drag.startImgY),
            dr: state.drag.origOff.dr,
          };
          renderPlateCanvas();
          return;
        }
        if (state.drag.kind === 'resize-well') {
          const newDist = Math.hypot(pt.x - state.drag.wellCx, pt.y - state.drag.wellCy);
          const deltaR = newDist - state.drag.startDist;
          state.grid.perWellOffsets = state.grid.perWellOffsets || {};
          state.grid.perWellOffsets[state.drag.wellId] = {
            dx: state.drag.origOff.dx,
            dy: state.drag.origOff.dy,
            dr: Math.max(-state.grid.wellRadius * 0.4, Math.min(state.grid.wellRadius * 0.4, state.drag.origOff.dr + deltaR)),
          };
          renderPlateCanvas();
          return;
        }
      }

      // Live hover pixel readout
      const ix = Math.floor(pt.x);
      const iy = Math.floor(pt.y);
      if (ix >= 0 && ix < state.image.width && iy >= 0 && iy < state.image.height) {
        const idx = (iy * state.image.width + ix) * 4;
        const r = state.image.data[idx];
        const g = state.image.data[idx + 1];
        const b = state.image.data[idx + 2];
        const wells = state.stats ? state.stats.wells : [];
        const hit = PlateGeometry.hitTestWell(wells, pt.x, pt.y, false);
        if (hit) {
          const bg = hit.bgRGB || { r: 235, g: 235, b: 235 };
          const od = CVEngine.pixelSignal(r, g, b, bg.r, bg.g, bg.b, state.params.opticalMode);
          dom.hoverReadout.textContent = `Well ${hit.id} (${hit.condition}) · (${ix}, ${iy}) · RGB(${r},${g},${b}) · Stain OD ${od.toFixed(3)}`;
        } else {
          dom.hoverReadout.textContent = `(${ix}, ${iy}) · RGB(${r},${g},${b})`;
        }
      }
    });

    const endDrag = () => {
      if (!state.drag) return;
      const wasGridEdit = state.drag.kind !== 'pan';
      state.drag = null;
      if (wasGridEdit) {
        runAnalysis();
      }
    };

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Smooth wheel zoom
    dom.canvasViewport.addEventListener(
      'wheel',
      (e) => {
        if (!state.image) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        state.zoom = Math.max(0.25, Math.min(5, state.zoom * factor));
        renderPlateCanvas();
      },
      { passive: false }
    );
  }

  function bindAllEvents() {
    // Top bar format toggle & sidebar format select
    dom.topFormatToggle.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => setPlateFormat(btn.dataset.format));
    });
    dom.plateFormatSelect.addEventListener('change', (e) => setPlateFormat(e.target.value));

    dom.orientationSelect.addEventListener('change', (e) => {
      if (!state.grid) return;
      state.grid.orientation = e.target.value;
      const detected = PlateGeometry.autoDetectPlateGrid(
        state.image.data,
        state.image.width,
        state.image.height,
        state.grid.format,
        { orientation: state.grid.orientation, marginPct: state.grid.marginPct }
      );
      state.grid = detected.grid;
      syncSidebarControlsFromState();
      runAnalysis();
    });

    // File uploads & drag-and-drop
    const openPicker = () => dom.fileInput.click();
    dom.btnUpload.addEventListener('click', openPicker);
    dom.btnEmptyUpload.addEventListener('click', openPicker);
    dom.fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        handleImageFile(e.target.files[0]);
      }
      e.target.value = '';
    });

    dom.canvasViewport.addEventListener('dragover', (e) => {
      e.preventDefault();
      dom.canvasViewport.classList.add('drag-over');
    });
    dom.canvasViewport.addEventListener('dragleave', () => {
      dom.canvasViewport.classList.remove('drag-over');
    });
    dom.canvasViewport.addEventListener('drop', (e) => {
      e.preventDefault();
      dom.canvasViewport.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleImageFile(file);
    });

    // Demos
    dom.btnDemo6.addEventListener('click', () => loadDemo('6-well-clonogenic'));
    dom.btnEmptyDemo6.addEventListener('click', () => loadDemo('6-well-clonogenic'));
    dom.btnDemo12.addEventListener('click', () => loadDemo('12-well-survival'));
    dom.btnEmptyDemo12.addEventListener('click', () => loadDemo('12-well-survival'));

    // Grid controls
    dom.btnAutoDetect.addEventListener('click', () => {
      if (!state.image || !state.grid) return;
      const res = PlateGeometry.autoDetectPlateGrid(
        state.image.data,
        state.image.width,
        state.image.height,
        state.grid.format,
        {
          orientation: state.grid.orientation,
          marginPct: state.grid.marginPct,
          wellDiameterMm: state.grid.wellDiameterMm,
          refinePerWell: dom.chkRefinePerWell.checked,
        }
      );
      state.grid = res.grid;
      syncSidebarControlsFromState();
      runAnalysis();
      showToast(
        res.detected
          ? `Re-detected ${state.grid.format} wells (${Math.round(res.confidence * 100)}% confidence).`
          : 'Could not lock onto strong circular rims — centered default grid applied.'
      );
    });

    dom.btnResetGrid.addEventListener('click', () => {
      if (!state.image || !state.grid) return;
      state.grid = PlateGeometry.createDefaultGrid(state.image.width, state.image.height, state.grid.format, {
        orientation: state.grid.orientation,
        marginPct: 9,
      });
      syncSidebarControlsFromState();
      runAnalysis();
      showToast('Reset plate grid to centered default.');
    });

    dom.sliderWellRadius.addEventListener('input', (e) => {
      if (!state.grid) return;
      state.grid.wellRadius = Number(e.target.value);
      dom.valWellRadius.textContent = `${Math.round(state.grid.wellRadius)} px`;
      scheduleAnalysis();
    });

    dom.sliderMarginPct.addEventListener('input', (e) => {
      if (!state.grid) return;
      state.grid.marginPct = Number(e.target.value);
      dom.valMarginPct.textContent = `${Math.round(state.grid.marginPct)}%`;
      scheduleAnalysis();
    });

    dom.sliderPitchScale.addEventListener('input', (e) => {
      if (!state.grid) return;
      const newPitch = Number(e.target.value);
      const ratio = state.grid.pitchX > 0 ? state.grid.pitchY / state.grid.pitchX : 1;
      state.grid.pitchX = newPitch;
      state.grid.pitchY = newPitch * ratio;
      dom.valPitchScale.textContent = `${Math.round(newPitch)} px`;
      scheduleAnalysis();
    });

    dom.sliderAngleDeg.addEventListener('input', (e) => {
      if (!state.grid) return;
      state.grid.angleDeg = Number(e.target.value);
      dom.valAngleDeg.textContent = `${state.grid.angleDeg.toFixed(1)}°`;
      scheduleAnalysis();
    });

    dom.inputWellDiameterMm.addEventListener('change', (e) => {
      if (!state.grid) return;
      const v = Number(e.target.value);
      if (v >= 5 && v <= 60) {
        state.grid.wellDiameterMm = v;
        runAnalysis();
      }
    });

    // Stain & Segmentation controls
    dom.opticalModeSelect.addEventListener('change', (e) => {
      state.params.opticalMode = e.target.value;
      runAnalysis();
    });

    dom.bgModeSelect.addEventListener('change', (e) => {
      state.params.bgMode = e.target.value;
      runAnalysis();
    });

    dom.thresholdMethodSelect.addEventListener('change', (e) => {
      state.params.thresholdMethod = e.target.value;
      const isManual = state.params.thresholdMethod === 'manual';
      dom.manualThresholdGroup.style.display = isManual ? 'block' : 'none';
      dom.offsetThresholdGroup.style.display = isManual ? 'none' : 'block';
      if (isManual && state.analysis) {
        state.params.manualThreshold = Number(state.analysis.thresholdUsed.toFixed(2));
        dom.sliderManualThreshold.value = String(state.params.manualThreshold);
        dom.valManualThreshold.textContent = state.params.manualThreshold.toFixed(2);
      }
      runAnalysis();
    });

    dom.sliderManualThreshold.addEventListener('input', (e) => {
      state.params.manualThreshold = Number(e.target.value);
      dom.valManualThreshold.textContent = state.params.manualThreshold.toFixed(2);
      scheduleAnalysis();
    });

    dom.sliderThresholdOffset.addEventListener('input', (e) => {
      state.params.thresholdOffset = Number(e.target.value);
      dom.valThresholdOffset.textContent =
        (state.params.thresholdOffset >= 0 ? '+' : '') + state.params.thresholdOffset.toFixed(2);
      scheduleAnalysis();
    });

    dom.sliderMinAreaMm2.addEventListener('input', (e) => {
      state.params.minColonyAreaMm2 = Number(e.target.value);
      dom.valMinAreaMm2.textContent = `${state.params.minColonyAreaMm2.toFixed(2)} mm²`;
      scheduleAnalysis();
    });

    dom.chkDespeckle.addEventListener('change', (e) => {
      state.params.despeckle = e.target.checked;
      runAnalysis();
    });

    dom.chkSplitColonies.addEventListener('change', (e) => {
      state.params.splitColonies = e.target.checked;
      dom.watershedSensGroup.style.display = state.params.splitColonies ? 'block' : 'none';
      runAnalysis();
    });

    dom.sliderWatershedSens.addEventListener('input', (e) => {
      state.params.watershedSensitivity = Number(e.target.value);
      dom.valWatershedSens.textContent = String(state.params.watershedSensitivity);
      scheduleAnalysis();
    });

    // Display overlay controls
    dom.viewModeBar.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.display.viewMode = btn.dataset.view;
        dom.viewModeBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        rebuildOverlayCanvas();
        renderPlateCanvas();
        renderWellInspector();
      });
    });

    dom.sliderMaskOpacity.addEventListener('input', (e) => {
      state.display.maskOpacity = Number(e.target.value) / 100;
      dom.valMaskOpacity.textContent = `${Math.round(state.display.maskOpacity * 100)}%`;
      rebuildOverlayCanvas();
      renderPlateCanvas();
      renderWellInspector();
    });

    dom.chkShowBadges.addEventListener('change', (e) => {
      state.display.showBadges = e.target.checked;
      renderPlateCanvas();
    });

    dom.chkShowContours.addEventListener('change', (e) => {
      state.display.showContours = e.target.checked;
      rebuildOverlayCanvas();
      renderPlateCanvas();
      renderWellInspector();
    });

    dom.chkShowMargin.addEventListener('change', (e) => {
      state.display.showMargin = e.target.checked;
      renderPlateCanvas();
      renderWellInspector();
    });

    // Stage tool mode & zoom
    dom.toolModeBar.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.toolMode = btn.dataset.tool;
        dom.toolModeBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        dom.plateCanvas.style.cursor = state.toolMode === 'inspect' ? 'crosshair' : 'move';
        renderPlateCanvas();
      });
    });

    dom.btnZoomIn.addEventListener('click', () => {
      state.zoom = Math.min(5, state.zoom * 1.2);
      renderPlateCanvas();
    });
    dom.btnZoomOut.addEventListener('click', () => {
      state.zoom = Math.max(0.25, state.zoom / 1.2);
      renderPlateCanvas();
    });
    dom.btnZoomFit.addEventListener('click', fitPlateToViewport);

    // Workspace tabs
    dom.workspaceTabs.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Single-well inspector navigation & inline editing
    dom.btnPrevWell.addEventListener('click', () => {
      if (!state.grid) return;
      const ids = PlateGeometry.getWellIds(state.grid.format);
      const idx = ids.indexOf(state.selectedWellId);
      state.selectedWellId = ids[(idx - 1 + ids.length) % ids.length];
      renderPlateCanvas();
      renderWellInspector();
      renderPlateMap();
      renderResultsTable();
    });

    dom.btnNextWell.addEventListener('click', () => {
      if (!state.grid) return;
      const ids = PlateGeometry.getWellIds(state.grid.format);
      const idx = ids.indexOf(state.selectedWellId);
      state.selectedWellId = ids[(idx + 1) % ids.length];
      renderPlateCanvas();
      renderWellInspector();
      renderPlateMap();
      renderResultsTable();
    });

    dom.btnToggleExcludeWell.addEventListener('click', () => {
      const meta = state.plateMap[state.selectedWellId];
      if (!meta) return;
      meta.excluded = !meta.excluded;
      runAnalysis();
    });

    const updateSelectedMeta = () => {
      const meta = state.plateMap[state.selectedWellId];
      if (!meta) return;
      meta.role = dom.inspRole.value;
      meta.condition = dom.inspCondition.value.trim() || state.selectedWellId;
      meta.dose = dom.inspDose.value !== '' ? Number(dom.inspDose.value) : null;
      meta.doseUnit = dom.inspDoseUnit.value.trim();
      meta.cellsSeeded = dom.inspCellsSeeded.value !== '' ? Number(dom.inspCellsSeeded.value) : null;
      runAnalysis();
    };

    dom.inspRole.addEventListener('change', updateSelectedMeta);
    dom.inspCondition.addEventListener('change', updateSelectedMeta);
    dom.inspDose.addEventListener('change', updateSelectedMeta);
    dom.inspDoseUnit.addEventListener('change', updateSelectedMeta);
    dom.inspCellsSeeded.addEventListener('change', updateSelectedMeta);

    // Plate map presets
    dom.btnPresetRows.addEventListener('click', () => applyPlatePreset('rows'));
    dom.btnPresetCols.addEventListener('click', () => applyPlatePreset('cols'));
    dom.btnPresetLastBlank.addEventListener('click', () => applyPlatePreset('last-blank'));
    dom.btnPresetClear.addEventListener('click', () => applyPlatePreset('clear'));

    // Charts metric & colony filter
    dom.chartMetricSelect.addEventListener('change', (e) => {
      state.activeMetric = e.target.value;
      if (state.analysis) {
        state.stats = StatsEngine.computeStatistics(state.analysis, state.activeMetric);
        renderChartsAndGroupStats();
      }
    });

    dom.colonyWellFilter.addEventListener('change', (e) => {
      state.colonyWellFilter = e.target.value;
      renderColonyCatalog();
    });

    // Session save & load
    dom.btnSaveSession.addEventListener('click', () => {
      if (!state.grid) return;
      const json = Exporter.serializeSession(state);
      downloadBlob(new Blob([json], { type: 'application/json' }), `${getExportStem()}_session.json`);
      showToast('Saved CrystalPlate JSON session.');
    });

    dom.btnLoadSession.addEventListener('click', () => dom.sessionInput.click());
    dom.sessionInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const session = Exporter.parseSession(text);
        if (session.demoId && !state.image) {
          loadDemo(session.demoId);
        } else if (session.demoId && state.demoId !== session.demoId) {
          loadDemo(session.demoId);
        }
        if (session.grid) state.grid = session.grid;
        if (session.params) state.params = Object.assign({}, CVEngine.DEFAULT_PARAMS, session.params);
        if (session.plateMap) state.plateMap = session.plateMap;
        if (session.display) state.display = Object.assign(state.display, session.display);
        if (session.activeMetric) {
          state.activeMetric = session.activeMetric;
          dom.chartMetricSelect.value = state.activeMetric;
        }
        syncSidebarControlsFromState();
        runAnalysis();
        showToast('Restored CrystalPlate session.');
      } catch (err) {
        showToast(`Session error: ${err.message || err}`);
      }
    });

    // Exports
    dom.btnExportXlsx.addEventListener('click', () => {
      if (!state.stats) return;
      const bytes = Exporter.buildXlsxWorkbook(state);
      downloadBlob(
        new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `${getExportStem()}_crystal_violet_results.xlsx`
      );
      showToast('Exported 4-sheet Excel (.xlsx) workbook.');
    });

    dom.btnExportCsv.addEventListener('click', () => {
      if (!state.stats) return;
      const csv = Exporter.buildWellCsv(state);
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${getExportStem()}_well_results.csv`);
      showToast('Exported Well Results CSV.');
    });

    dom.btnExportPng.addEventListener('click', () => {
      if (!state.image) return;
      const outC = document.createElement('canvas');
      outC.width = state.image.width;
      outC.height = state.image.height;
      const ctx = outC.getContext('2d');
      drawPlateToContext(ctx, outC.width, outC.height, true);
      outC.toBlob((blob) => {
        if (blob) {
          downloadBlob(blob, `${getExportStem()}_segmented_overlay.png`);
          showToast('Exported annotated plate PNG.');
        }
      }, 'image/png');
    });

    dom.btnPrint.addEventListener('click', () => window.print());

    window.addEventListener('resize', () => {
      if (state.image) renderPlateCanvas();
    });
  }

  function cacheDom() {
    const ids = [
      'topFormatToggle',
      'fileInput',
      'btnUpload',
      'btnDemo6',
      'btnDemo12',
      'sessionInput',
      'btnSaveSession',
      'btnLoadSession',
      'btnExportXlsx',
      'btnExportCsv',
      'btnExportPng',
      'btnPrint',
      'btnResetGrid',
      'plateFormatSelect',
      'orientationSelect',
      'btnAutoDetect',
      'chkRefinePerWell',
      'sliderWellRadius',
      'valWellRadius',
      'sliderMarginPct',
      'valMarginPct',
      'sliderPitchScale',
      'valPitchScale',
      'sliderAngleDeg',
      'valAngleDeg',
      'inputWellDiameterMm',
      'opticalModeSelect',
      'bgModeSelect',
      'thresholdMethodSelect',
      'manualThresholdGroup',
      'sliderManualThreshold',
      'valManualThreshold',
      'offsetThresholdGroup',
      'sliderThresholdOffset',
      'valThresholdOffset',
      'sliderMinAreaMm2',
      'valMinAreaMm2',
      'chkDespeckle',
      'chkSplitColonies',
      'watershedSensGroup',
      'sliderWatershedSens',
      'valWatershedSens',
      'viewModeBar',
      'sliderMaskOpacity',
      'valMaskOpacity',
      'chkShowBadges',
      'chkShowContours',
      'chkShowMargin',
      'toolModeBar',
      'btnZoomOut',
      'zoomLabel',
      'btnZoomIn',
      'btnZoomFit',
      'plateStatusBadge',
      'canvasViewport',
      'plateCanvas',
      'emptyDropZone',
      'btnEmptyUpload',
      'btnEmptyDemo6',
      'btnEmptyDemo12',
      'hoverReadout',
      'kpiActiveWells',
      'kpiCalibration',
      'kpiMeanArea',
      'kpiThresholdSub',
      'kpiTotalColonies',
      'kpiColonyDiamSub',
      'kpiCtrlIod',
      'kpiCtrlAreaSub',
      'kpiIc50',
      'kpiIc50Sub',
      'workspaceTabs',
      'inspWellTitle',
      'btnPrevWell',
      'btnNextWell',
      'btnToggleExcludeWell',
      'wellInspectorCanvas',
      'inspMetricsGrid',
      'wellHistContainer',
      'inspRole',
      'inspCondition',
      'inspDose',
      'inspDoseUnit',
      'inspCellsSeeded',
      'btnPresetRows',
      'btnPresetCols',
      'btnPresetLastBlank',
      'btnPresetClear',
      'plateMapGrid',
      'resultsTableBody',
      'chartMetricSelect',
      'groupChartContainer',
      'doseChartContainer',
      'groupStatsTableBody',
      'colonyWellFilter',
      'colonyCountSummary',
      'colonyHistContainer',
      'colonyTableBody',
      'toast',
    ];
    for (const id of ids) {
      dom[id] = $(id);
    }
  }

  function init() {
    cacheDom();
    bindAllEvents();
    setupCanvasPointerEvents();
    // Auto-load the 6-well clonogenic demo immediately so the live site opens ready to explore
    loadDemo('6-well-clonogenic');
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
