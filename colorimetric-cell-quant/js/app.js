/**
 * ChromaQuant — Main Application Controller
 *
 * Orchestrates:
 *  - Local EVOS M7000 image loading (8/16-bit TIFF, PNG, JPEG; single stitched or multi-field)
 *  - Realistic 96-well Sirius Red demo plate loading & sample EVOS .TIF download
 *  - Interactive 96-well Plate View (Heatmap / Thumbnails / Roles) & Well QC Inspector
 *  - Interactive 96-well Plate Map Designer (click-drag selection, serial dilution, CSV I/O)
 *  - Live Standard Curve & Residual View with click-to-exclude standard/sample replicates
 *  - Offline multi-sheet .xlsx, CSV, printable PDF report, and .json session save/restore
 */
(function () {
  'use strict';

  const CQ = window.ChromaQuant;
  const FP = CQ.FilenameParser;
  const TD = CQ.TiffDecoder;
  const IP = CQ.ImageProcessor;
  const CE = CQ.CurveEngine;
  const PM = CQ.PlateMap;
  const CH = CQ.Charts;
  const DG = CQ.DemoGenerator;
  const XE = CQ.XlsxExporter;

  const state = {
    plateName: 'SiriusRed_EVOS7000_Plate',
    concUnit: 'µg/mL',
    activeView: 'analyze',
    plateDisplayMode: 'heatmap', // 'heatmap' | 'thumbnails' | 'roles'
    plateMetric: 'integrated', // 'integrated' | 'mean' | 'conc' | 'area'
    inspectorOverlay: 'mask-overlay', // 'original' | 'mask-overlay' | 'signal-heatmap' | 'background' | 'split'
    showRoiRing: true,
    selectedWellId: 'A01',

    analysisParams: { ...IP.DEFAULT_PARAMS },
    curveConfig: {
      model: '4pl',
      metricKey: 'wholeCellIntegratedIntensity',
      subtractBlank: true,
      useLogX: true,
      residualMode: 'raw', // 'raw' | 'pct-error'
    },
    barChartMetric: 'conc', // 'conc' | 'integrated' | 'mean'
    sampleFilter: '',

    plateMap: PM.createSiriusRedDemoTemplate(),
    // Per-well runtime store: wellId -> { filename, images: [{rgba,width,height}], thumbUrl, analysis, excluded, excludeReason }
    wellData: new Map(),
    // Cached computed results from CurveEngine.computePlateResults
    results: null,

    // Plate map designer drag-selection state
    mapSelected: new Set(),
    isDraggingMap: false,
    dragStartCoord: null,
    dragBaseSelection: new Set(),
  };

  let toastTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg, durationMs) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), durationMs || 3400);
  }

  function setProgress(visible, text, done, total) {
    const banner = $('progressBanner');
    if (!visible) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    $('progressText').textContent = text;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    $('progressFill').style.width = `${pct}%`;
    $('progressCount').textContent = `${done} / ${total}`;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmt(val, digits) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return Number(val).toFixed(digits);
  }

  function scaleUnit() {
    return state.analysisParams.signalScale === 'au' ? 'AU' : 'OD';
  }

  function createThumbnailDataUrl(rgba, width, height) {
    const size = 56;
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = width;
    srcCanvas.height = height;
    const sctx = srcCanvas.getContext('2d');
    const imgData = sctx.createImageData(width, height);
    imgData.data.set(rgba);
    sctx.putImageData(imgData, 0, 0);

    const dstCanvas = document.createElement('canvas');
    dstCanvas.width = size;
    dstCanvas.height = size;
    const dctx = dstCanvas.getContext('2d');
    dctx.drawImage(srcCanvas, 0, 0, size, size);
    return dstCanvas.toDataURL('image/jpeg', 0.78);
  }

  /**
   * Decodes a File (EVOS 8/16-bit TIFF or PNG/JPEG/BMP/WebP) into { rgba, width, height }.
   */
  async function decodeImageFile(file) {
    const buf = await file.arrayBuffer();
    if (TD.isTiffBuffer(buf)) {
      const decoded = await TD.decodeTiff(buf);
      return { rgba: decoded.rgba, width: decoded.width, height: decoded.height };
    }

    // Native browser image decode (PNG, JPEG, WebP, BMP)
    const blob = new Blob([buf], { type: file.type || 'image/png' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error(`Unable to decode ${file.name}`));
        im.src = url;
      });
      // Downscale giant native images directly onto canvas to keep memory light
      const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
      const limit = 640;
      const scale = maxDim > limit ? limit / maxDim : 1;
      const w = Math.max(16, Math.round(img.naturalWidth * scale));
      const h = Math.max(16, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      return { rgba: data.data, width: w, height: h };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * Builds canonical 96-well records array combining plateMap annotations with analyzed image metrics.
   */
  function buildWellRecords() {
    return FP.ALL_WELL_IDS.map((wellId) => {
      const meta = state.plateMap[wellId] || PM.createEmptyWellMeta(wellId);
      const wd = state.wellData.get(wellId);
      return {
        wellId,
        role: meta.role || 'empty',
        group: meta.group || '',
        conc: meta.conc,
        dilution: meta.dilution ?? 1,
        notes: meta.notes || '',
        hasImage: Boolean(wd && wd.analysis),
        filename: wd ? wd.filename : '',
        excluded: Boolean(wd && wd.excluded),
        excludeReason: wd ? wd.excludeReason || '' : '',
        metrics: wd && wd.analysis ? wd.analysis : null,
        qcFlags: wd && wd.analysis ? wd.analysis.qcFlags || [] : [],
      };
    });
  }

  /**
   * Recomputes standard curve, residuals, sample interpolations, and group statistics,
   * then refreshes all visible UI components.
   */
  function recomputeAndRender() {
    const records = buildWellRecords();
    state.results = CE.computePlateResults(records, {
      model: state.curveConfig.model,
      metricKey: state.curveConfig.metricKey,
      subtractBlank: state.curveConfig.subtractBlank,
    });

    if (state.wellData.size > 0) {
      $('onboardingStrip').classList.add('hidden');
    }

    renderPlateOverview();
    renderWellInspector();
    renderPlateMapDesigner();
    renderStandardCurveView();
    renderResultsAndReport();
  }

  /**
   * Re-runs image analysis across all loaded wells using current analysisParams.
   */
  async function reanalyzeAllWells() {
    const entries = [...state.wellData.entries()];
    if (entries.length === 0) {
      showToast('Load EVOS M7000 images or the Sirius Red Demo first.');
      return;
    }

    setProgress(true, 'Re-quantifying whole-cell signal across plate…', 0, entries.length);
    for (let i = 0; i < entries.length; i++) {
      const [wellId, wd] = entries[i];
      if (wd.images && wd.images.length > 0) {
        const fieldRes = wd.images.map((img) => IP.analyzeWellImage(img, state.analysisParams));
        wd.analysis = IP.aggregateMultiFieldResults(fieldRes);
      }
      if (i % 6 === 0 || i === entries.length - 1) {
        setProgress(true, `Analyzing well ${wellId}…`, i + 1, entries.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    setProgress(false);
    recomputeAndRender();
    showToast(`Re-analyzed ${entries.length} wells with updated background & segmentation settings.`);
  }

  /**
   * Loads user-selected EVOS M7000 image files (supports multi-field captures per well!).
   */
  async function handleImageFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) =>
      /\.(tif|tiff|png|jpe?g|webp|bmp)$/i.test(f.name)
    );
    if (files.length === 0) {
      showToast('No supported image files (.tif, .tiff, .png, .jpg) found.');
      return;
    }

    const { fieldsByWell, multiFieldWells, unmatched } = FP.mapFilesToPlate(files);
    const wellEntries = [...fieldsByWell.entries()];
    if (wellEntries.length === 0) {
      showToast('Could not parse 96-well IDs (e.g., A01..H12) from filenames.');
      return;
    }

    setProgress(true, 'Decoding EVOS M7000 images & quantifying whole-cell signal…', 0, wellEntries.length);
    let loaded = 0;
    let failed = 0;

    for (let i = 0; i < wellEntries.length; i++) {
      const [wellId, fieldItems] = wellEntries[i];
      try {
        const decodedImgs = [];
        for (const item of fieldItems) {
          decodedImgs.push(await decodeImageFile(item.file));
        }
        const fieldRes = decodedImgs.map((img) => IP.analyzeWellImage(img, state.analysisParams));
        const aggregated = IP.aggregateMultiFieldResults(fieldRes);
        const primary = decodedImgs[0];
        const prev = state.wellData.get(wellId);

        state.wellData.set(wellId, {
          filename:
            fieldItems.length > 1
              ? `${fieldItems[0].file.name} (+${fieldItems.length - 1} FOVs)`
              : fieldItems[0].file.name,
          images: decodedImgs,
          thumbUrl: createThumbnailDataUrl(aggregated.workingRGBA, aggregated.width, aggregated.height),
          analysis: aggregated,
          excluded: prev ? prev.excluded : false,
          excludeReason: prev ? prev.excludeReason : '',
        });
        loaded++;
      } catch (err) {
        console.error(`Failed well ${wellId}:`, err);
        failed++;
      }

      if (i % 3 === 0 || i === wellEntries.length - 1) {
        setProgress(true, `Processing ${wellId} (${loaded} loaded)…`, i + 1, wellEntries.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    setProgress(false);
    if (wellEntries.length > 0 && !state.wellData.has(state.selectedWellId)) {
      state.selectedWellId = wellEntries[0][0];
    }
    recomputeAndRender();

    let msg = `Loaded & analyzed ${loaded} wells`;
    if (multiFieldWells > 0) msg += ` (${multiFieldWells} multi-field wells averaged)`;
    if (unmatched.length > 0) msg += ` · ${unmatched.length} unmatched files skipped`;
    if (failed > 0) msg += ` · ${failed} decode errors`;
    showToast(msg, 4500);
  }

  /**
   * Loads the realistic 96-well Sirius Red EVOS M7000 demo dataset.
   */
  async function loadDemoPlate() {
    state.plateMap = PM.createSiriusRedDemoTemplate();
    state.plateName = 'SiriusRed_LX2_Fibrosis_EVOS7000_Demo';
    state.concUnit = 'µg/mL';
    $('plateNameInput').value = state.plateName;
    $('concUnitInput').value = state.concUnit;

    // Reset to Sirius Red optimal defaults
    state.analysisParams = { ...IP.DEFAULT_PARAMS, stainPreset: 'sirius-red-deconv', signalScale: 'od' };
    syncAnalysisControlsFromState();

    state.wellData.clear();
    const demo = DG.generateDemoPlate(state.plateMap, 160);

    setProgress(true, 'Generating realistic 96-well Sirius Red EVOS M7000 brightfield plate…', 0, demo.wells.length);

    for (let i = 0; i < demo.wells.length; i++) {
      const dw = demo.wells[i];
      const analysis = IP.analyzeWellImage(dw.image, state.analysisParams);
      state.wellData.set(dw.wellId, {
        filename: dw.filename,
        images: [dw.image],
        thumbUrl: createThumbnailDataUrl(analysis.workingRGBA, analysis.width, analysis.height),
        analysis,
        excluded: false,
        excludeReason: dw.artifactNote || '',
      });

      if (i % 8 === 0 || i === demo.wells.length - 1) {
        setProgress(true, `Quantifying Sirius Red well ${dw.wellId}…`, i + 1, demo.wells.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    setProgress(false);
    state.selectedWellId = 'C02'; // Focus the simulated bubble-artifact standard outlier so user sees it right away!
    recomputeAndRender();
    showToast(
      'Loaded 96-well Sirius Red demo! Tip: Inspect outlier C02 (bubble) or open Tab 3 to click-exclude it and watch R² jump to >0.996.',
      6000
    );
  }

  /**
   * Toggles exclusion state for any well (Standard or Sample replicate) and updates live everywhere.
   */
  function toggleWellExclusion(wellId, customReason) {
    const wd = state.wellData.get(wellId);
    if (!wd) return;
    wd.excluded = !wd.excluded;
    if (wd.excluded && customReason) {
      wd.excludeReason = customReason;
    } else if (wd.excluded && !wd.excludeReason) {
      wd.excludeReason = 'Excluded during interactive QC';
    }
    state.selectedWellId = wellId;
    recomputeAndRender();
    showToast(
      wd.excluded
        ? `Excluded ${wellId} — standard curve & group stats recalculated live.`
        : `Restored ${wellId} into active analysis.`,
      2500
    );
  }

  // =========================================================================
  // RENDER VIEW 1: 96-WELL PLATE OVERVIEW & WELL INSPECTOR
  // =========================================================================
  function getPlateHeatmapValue(well) {
    if (!well || !well.hasImage) return null;
    if (state.plateMetric === 'mean') return well.netMeanIntensity;
    if (state.plateMetric === 'conc') return well.interpolatedConc;
    if (state.plateMetric === 'area') return well.metrics.wholeCellAreaPct;
    return well.netIntegratedIntensity;
  }

  function heatmapColor(t) {
    // Clean Sirius Rose ramp: #fff5f5 -> #fecdd3 -> #e11d48 -> #881337
    const stops = [
      [255, 245, 245],
      [254, 205, 211],
      [225, 29, 72],
      [136, 19, 55],
    ];
    const clamped = Math.max(0, Math.min(1, t));
    const scaled = clamped * (stops.length - 1);
    const idx = Math.min(stops.length - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const c0 = stops[idx];
    const c1 = stops[idx + 1];
    const r = Math.round(c0[0] + (c1[0] - c0[0]) * frac);
    const g = Math.round(c0[1] + (c1[1] - c0[1]) * frac);
    const b = Math.round(c0[2] + (c1[2] - c0[2]) * frac);
    const textDark = clamped < 0.55;
    return { bg: `rgb(${r},${g},${b})`, fg: textDark ? '#0f172a' : '#ffffff' };
  }

  function renderPlateOverview() {
    const grid = $('plateGrid');
    const wells = state.results ? state.results.wells : buildWellRecords();
    const wellMap = new Map(wells.map((w) => [w.wellId, w]));

    const loadedCount = wells.filter((w) => w.hasImage).length;
    const excludedCount = wells.filter((w) => w.hasImage && w.excluded).length;
    $('plateStatusBadge').textContent = `${loadedCount} / 96 loaded`;
    const qcBadge = $('plateQcBadge');
    if (loadedCount > 0) {
      qcBadge.classList.remove('hidden');
      qcBadge.textContent = `${excludedCount} excluded`;
      qcBadge.className = `badge ${excludedCount > 0 ? 'badge-flagged' : 'badge-valid'}`;
    } else {
      qcBadge.classList.add('hidden');
    }

    const activeVals = wells
      .filter((w) => w.hasImage && !w.excluded)
      .map(getPlateHeatmapValue)
      .filter((v) => v !== null && Number.isFinite(v));
    const minVal = activeVals.length > 0 ? Math.min(0, ...activeVals) : 0;
    const maxVal = activeVals.length > 0 ? Math.max(1e-4, ...activeVals) : 1;

    $('rampMinLabel').textContent = CH.fmtAxis(minVal);
    $('rampMaxLabel').textContent = CH.fmtAxis(maxVal);

    const frag = document.createDocumentFragment();
    const corner = document.createElement('div');
    corner.className = 'plate-corner';
    frag.appendChild(corner);

    for (let c = 1; c <= 12; c++) {
      const ch = document.createElement('div');
      ch.className = 'plate-col-hdr';
      ch.textContent = String(c);
      frag.appendChild(ch);
    }

    for (const r of FP.ROWS) {
      const rh = document.createElement('div');
      rh.className = 'plate-row-hdr';
      rh.textContent = r;
      frag.appendChild(rh);

      for (let c = 1; c <= 12; c++) {
        const wellId = `${r}${String(c).padStart(2, '0')}`;
        const w = wellMap.get(wellId);
        const wd = state.wellData.get(wellId);
        const cell = document.createElement('div');
        cell.className = 'well-cell';
        if (wellId === state.selectedWellId) cell.classList.add('selected');
        if (w.excluded) cell.classList.add('excluded');

        const roleInfo = PM.ROLES[w.role] || PM.ROLES.empty;
        const val = getPlateHeatmapValue(w);
        const hasFlag = (w.qcFlags || []).length > 0;

        let displayVal = '—';
        if (val !== null && Number.isFinite(val)) {
          if (state.plateMetric === 'mean') displayVal = val.toFixed(2);
          else if (state.plateMetric === 'area') displayVal = `${val.toFixed(0)}%`;
          else if (state.plateMetric === 'conc') displayVal = val >= 100 ? val.toFixed(0) : val.toFixed(1);
          else displayVal = val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val.toFixed(0);
        }

        if (state.plateDisplayMode === 'thumbnails' && wd && wd.thumbUrl) {
          cell.innerHTML = `
            <img class="well-thumb-img" src="${wd.thumbUrl}" alt="${wellId}" />
            <span class="well-id-tiny" style="color:#fff;text-shadow:0 1px 2px #000">${wellId}</span>
            <span class="well-thumb-label">${esc(displayVal)}</span>
          `;
        } else if (state.plateDisplayMode === 'roles') {
          cell.style.background = roleInfo.bg;
          cell.style.borderColor = roleInfo.border;
          cell.style.color = roleInfo.color;
          const sub =
            w.role === 'standard' && w.conc !== null ? `${w.conc}` : w.group ? w.group.slice(0, 8) : roleInfo.short;
          cell.innerHTML = `
            <span class="well-id-tiny">${wellId}</span>
            <span class="well-val-main">${esc(roleInfo.short)}</span>
            <span class="well-sub-tiny">${esc(sub)}</span>
          `;
        } else {
          // Heatmap mode
          if (w.hasImage && val !== null && Number.isFinite(val)) {
            const t = (val - minVal) / Math.max(maxVal - minVal, 1e-6);
            const col = heatmapColor(t);
            cell.style.background = col.bg;
            cell.style.color = col.fg;
          }
          cell.innerHTML = `
            <span class="well-id-tiny">${wellId}</span>
            <span class="well-val-main">${esc(displayVal)}</span>
            <span class="well-sub-tiny">${esc(w.role === 'standard' && w.conc !== null ? `S:${w.conc}` : roleInfo.short)}</span>
          `;
        }

        if (w.excluded) {
          const ex = document.createElement('span');
          ex.className = 'well-excl-mark';
          ex.textContent = '×';
          cell.appendChild(ex);
        } else if (hasFlag) {
          const dot = document.createElement('span');
          dot.className = 'well-flag-dot';
          dot.title = w.qcFlags.map((f) => f.label).join(', ');
          cell.appendChild(dot);
        }

        cell.title = `${wellId} · ${roleInfo.label}${w.group ? ` (${w.group})` : ''}${w.hasImage ? ` | Mean: ${fmt(w.netMeanIntensity, 3)} | IntDen: ${fmt(w.netIntegratedIntensity, 1)}` : ' | No image'}`;

        cell.addEventListener('click', (e) => {
          if (e.shiftKey && w.hasImage) {
            toggleWellExclusion(wellId);
          } else {
            state.selectedWellId = wellId;
            renderPlateOverview();
            renderWellInspector();
          }
        });

        cell.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (w.hasImage) toggleWellExclusion(wellId);
        });

        frag.appendChild(cell);
      }
    }

    grid.innerHTML = '';
    grid.appendChild(frag);
  }

  function renderWellInspector() {
    const wellId = state.selectedWellId || 'A01';
    const wells = state.results ? state.results.wells : buildWellRecords();
    const w = wells.find((item) => item.wellId === wellId);
    const wd = state.wellData.get(wellId);

    $('inspectorWellId').textContent = wellId;
    const roleInfo = PM.ROLES[w.role] || PM.ROLES.empty;
    const roleBadge = $('inspectorRoleBadge');
    roleBadge.textContent = roleInfo.label;
    roleBadge.className = `role-pill role-${w.role}`;

    const statusBadge = $('inspectorStatusBadge');
    const exBtn = $('btnToggleExcludeWell');
    const canvas = $('inspectorCanvas');
    const ctx = canvas.getContext('2d');

    if (!w || !w.hasImage || !wd || !wd.analysis) {
      statusBadge.textContent = 'No image';
      statusBadge.className = 'badge badge-neutral';
      exBtn.disabled = true;
      exBtn.textContent = 'Exclude Well';
      $('inspectorMetaLine').textContent = `No EVOS M7000 image loaded for ${wellId}. Load images or try the Sirius Red Demo.`;
      $('kpiMeanInt').textContent = '—';
      $('kpiMeanSub').textContent = 'Net: —';
      $('kpiIntDen').textContent = '—';
      $('kpiIntSub').textContent = 'Net: —';
      $('kpiAreaPct').textContent = '—';
      $('kpiAreaPx').textContent = '— px';
      $('kpiConc').textContent = '—';
      $('kpiRange').textContent = '—';
      $('excludeReasonInput').value = '';
      $('inspectorFlagsBox').innerHTML = '';
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`Well ${wellId} — Empty`, canvas.width / 2, canvas.height / 2);
      return;
    }

    exBtn.disabled = false;
    if (w.excluded) {
      statusBadge.textContent = 'Excluded';
      statusBadge.className = 'badge badge-excluded';
      exBtn.textContent = 'Restore Well';
      exBtn.className = 'btn btn-sm btn-success';
    } else if ((w.qcFlags || []).length > 0) {
      statusBadge.textContent = 'Flagged QC';
      statusBadge.className = 'badge badge-flagged';
      exBtn.textContent = 'Exclude Well';
      exBtn.className = 'btn btn-sm btn-danger';
    } else {
      statusBadge.textContent = 'Valid';
      statusBadge.className = 'badge badge-valid';
      exBtn.textContent = 'Exclude Well';
      exBtn.className = 'btn btn-sm btn-danger';
    }

    const a = wd.analysis;
    const rgbaOut = IP.renderInspectorView(a, state.inspectorOverlay, state.showRoiRing);
    canvas.width = a.width;
    canvas.height = a.height;
    const imgData = ctx.createImageData(a.width, a.height);
    imgData.data.set(rgbaOut);
    ctx.putImageData(imgData, 0, 0);

    const u = scaleUnit();
    $('inspectorMetaLine').textContent = `${w.group || roleInfo.label}${w.conc !== null ? ` · Nominal ${w.conc} ${state.concUnit}` : ''} · File: ${w.filename} · Bg I₀: ${a.backgroundRGB.lum.toFixed(0)} · Thresh: ${a.thresholdUsed.toFixed(3)} ${u}`;

    $('kpiMeanInt').textContent = `${fmt(a.wholeCellMeanIntensity, 3)} ${u}`;
    $('kpiMeanSub').textContent = `Net: ${fmt(w.netMeanIntensity, 3)} ${u}`;

    $('kpiIntDen').textContent = fmt(a.wholeCellIntegratedIntensity, 1);
    $('kpiIntSub').textContent = `Net: ${fmt(w.netIntegratedIntensity, 1)} ${u}·px`;

    $('kpiAreaPct').textContent = `${fmt(a.wholeCellAreaPct, 1)}%`;
    $('kpiAreaPx').textContent = `${a.wholeCellAreaPx.toLocaleString()} / ${a.roiAreaPx.toLocaleString()} px`;

    $('kpiConc').textContent = w.interpolatedConc !== null ? `${fmt(w.interpolatedConc, 1)} ${state.concUnit}` : '—';
    $('kpiRange').textContent = w.rangeStatus;

    $('excludeReasonInput').value = w.excludeReason || '';

    const flagsEl = $('inspectorFlagsBox');
    const flags = w.qcFlags || [];
    if (flags.length === 0) {
      flagsEl.innerHTML = `<span class="badge badge-valid">Optical QC: Clean brightfield well</span>`;
    } else {
      flagsEl.innerHTML = flags
        .map((f) => `<span class="badge ${f.severity === 'warning' ? 'badge-flagged' : 'badge-neutral'}">⚠ ${esc(f.label)}</span>`)
        .join('');
    }
  }

  // =========================================================================
  // RENDER VIEW 2: INTERACTIVE 96-WELL PLATE MAP DESIGNER
  // =========================================================================
  function selectRectangle(start, end, baseSet) {
    const r0 = Math.min(start.row, end.row);
    const r1 = Math.max(start.row, end.row);
    const c0 = Math.min(start.col, end.col);
    const c1 = Math.max(start.col, end.col);
    const next = new Set(baseSet);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        next.add(`${FP.ROWS[r]}${String(c + 1).padStart(2, '0')}`);
      }
    }
    state.mapSelected = next;
  }

  function populateEditorFromSingleWell(wellId) {
    const m = state.plateMap[wellId];
    if (!m) return;
    $('mapRoleSelect').value = m.role || 'sample';
    $('mapGroupInput').value = m.group || '';
    $('mapConcInput').value = m.conc === null || m.conc === undefined ? '' : String(m.conc);
    $('mapDilutionInput').value = String(m.dilution ?? 1);
  }

  function renderPlateMapDesigner() {
    const grid = $('plateMapGrid');
    $('mapSelectionBadge').textContent = `${state.mapSelected.size} wells selected`;

    const frag = document.createDocumentFragment();
    const corner = document.createElement('div');
    corner.className = 'plate-corner';
    corner.textContent = '⊞';
    corner.title = 'Click to select all 96 wells';
    corner.style.cursor = 'pointer';
    corner.addEventListener('click', () => {
      state.mapSelected = new Set(FP.ALL_WELL_IDS);
      renderPlateMapDesigner();
    });
    frag.appendChild(corner);

    for (let c = 1; c <= 12; c++) {
      const ch = document.createElement('div');
      ch.className = 'plate-col-hdr';
      ch.textContent = String(c);
      ch.title = `Select Column ${c}`;
      ch.addEventListener('click', (e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) state.mapSelected.clear();
        for (const r of FP.ROWS) state.mapSelected.add(`${r}${String(c).padStart(2, '0')}`);
        renderPlateMapDesigner();
      });
      frag.appendChild(ch);
    }

    for (let rIdx = 0; rIdx < 8; rIdx++) {
      const r = FP.ROWS[rIdx];
      const rh = document.createElement('div');
      rh.className = 'plate-row-hdr';
      rh.textContent = r;
      rh.title = `Select Row ${r}`;
      rh.addEventListener('click', (e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) state.mapSelected.clear();
        for (let c = 1; c <= 12; c++) state.mapSelected.add(`${r}${String(c).padStart(2, '0')}`);
        renderPlateMapDesigner();
      });
      frag.appendChild(rh);

      for (let cIdx = 0; cIdx < 12; cIdx++) {
        const wellId = `${r}${String(cIdx + 1).padStart(2, '0')}`;
        const m = state.plateMap[wellId] || PM.createEmptyWellMeta(wellId);
        const roleInfo = PM.ROLES[m.role] || PM.ROLES.empty;

        const cell = document.createElement('div');
        cell.className = 'well-cell';
        if (state.mapSelected.has(wellId)) cell.classList.add('map-selected');
        cell.style.background = roleInfo.bg;
        cell.style.borderColor = state.mapSelected.has(wellId) ? 'var(--accent)' : roleInfo.border;
        cell.style.color = roleInfo.color;

        const mainTxt = m.role === 'standard' && m.conc !== null ? String(m.conc) : roleInfo.short;
        const subTxt = m.group ? m.group.slice(0, 9) : '';

        cell.innerHTML = `
          <span class="well-id-tiny">${wellId}</span>
          <span class="well-val-main">${esc(mainTxt)}</span>
          <span class="well-sub-tiny">${esc(subTxt)}</span>
        `;
        cell.title = `${wellId}: ${roleInfo.label} · ${m.group || 'Unnamed'}${m.conc !== null ? ` · ${m.conc} ${state.concUnit}` : ''} · Dil ${m.dilution}×`;

        cell.addEventListener('mousedown', (e) => {
          e.preventDefault();
          state.isDraggingMap = true;
          state.dragStartCoord = { row: rIdx, col: cIdx };
          state.dragBaseSelection = e.ctrlKey || e.metaKey || e.shiftKey ? new Set(state.mapSelected) : new Set();
          selectRectangle(state.dragStartCoord, state.dragStartCoord, state.dragBaseSelection);
          populateEditorFromSingleWell(wellId);
          renderPlateMapDesigner();
        });

        cell.addEventListener('mouseenter', () => {
          if (!state.isDraggingMap || !state.dragStartCoord) return;
          selectRectangle(state.dragStartCoord, { row: rIdx, col: cIdx }, state.dragBaseSelection);
          renderPlateMapDesigner();
        });

        frag.appendChild(cell);
      }
    }

    grid.innerHTML = '';
    grid.appendChild(frag);
  }

  // =========================================================================
  // RENDER VIEW 3: LIVE STANDARD CURVE & RESIDUAL VIEW
  // =========================================================================
  function bindInteractiveChartPoints(containerEl) {
    containerEl.querySelectorAll('.chart-point[data-well-id]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const wid = el.getAttribute('data-well-id');
        if (wid) toggleWellExclusion(wid);
      });
    });
  }

  function renderStandardCurveView() {
    if (!state.results) return;
    const { curve, controls } = state.results;
    const metricDef = CE.RESPONSE_METRICS[curve.metricKey] || CE.RESPONSE_METRICS.wholeCellIntegratedIntensity;
    const yUnit = state.analysisParams.signalScale === 'au' ? metricDef.unitAU : metricDef.unitOD;
    const yLabel = `${metricDef.shortLabel} (${yUnit})${curve.subtractBlank ? ' [Blank-Sub]' : ''}`;

    $('curveKpiR2').textContent = curve.valid ? curve.r2.toFixed(4) : '—';
    $('curveKpiAdjR2').textContent = curve.valid ? `Adj R²: ${curve.adjR2.toFixed(4)}` : 'Need ≥2 standards';
    $('curveKpiRmse').textContent = curve.valid ? CH.fmtAxis(curve.rmse) : '—';
    $('curveKpiSyx').textContent = curve.valid ? `Sy.x: ${CH.fmtAxis(curve.syx)}` : '—';
    $('curveKpiPass').textContent = curve.valid ? `${curve.recoveryPassCount} / ${curve.recoveryEvalCount}` : '—';
    $('curveKpiIncluded').textContent = `${curve.includedCount} included · ${curve.excludedCount} excluded`;
    $('curveKpiZPrime').textContent = controls.zPrime !== null ? controls.zPrime.toFixed(3) : '—';
    $('curveKpiSB').textContent =
      controls.signalToBackground !== null ? `Pos/Neg S/B: ${controls.signalToBackground.toFixed(2)}×` : 'Assign Pos & Neg Ctrls';
    $('curveKpiRange').textContent = curve.valid ? `${curve.lloq}–${curve.uloq} ${state.concUnit}` : '—';
    $('curveKpiBlank').textContent =
      curve.blankBaseline.count > 0
        ? `Blank (${curve.blankBaseline.count}): ${CH.fmtAxis(curve.blankBaseline.values[curve.metricKey])}`
        : 'No blank wells';
    $('curveEquationBadge').textContent = curve.valid ? curve.equation : curve.reason || '—';

    // Render live Standard Curve SVG
    const curveHost = $('stdCurveChartHost');
    curveHost.innerHTML = CH.renderStandardCurveSVG(curve, {
      width: 640,
      height: 315,
      useLogX: state.curveConfig.useLogX,
      concUnit: state.concUnit,
      yLabel,
      selectedWellId: state.selectedWellId,
    });
    bindInteractiveChartPoints(curveHost);

    // Render live Residual View SVG
    const resHost = $('residualChartHost');
    resHost.innerHTML = CH.renderResidualPlotSVG(curve, {
      width: 640,
      height: 220,
      useLogX: state.curveConfig.useLogX,
      residualMode: state.curveConfig.residualMode,
      concUnit: state.concUnit,
      selectedWellId: state.selectedWellId,
    });
    bindInteractiveChartPoints(resHost);

    // Render Standard Replicates Table
    const tbody = $('stdTableBody');
    if (!curve.points || curve.points.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:24px">No standard wells loaded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = curve.points
      .map((pt) => {
        const resVal =
          state.curveConfig.residualMode === 'pct-error'
            ? pt.pctError !== null && pt.pctError !== undefined
              ? `${pt.pctError >= 0 ? '+' : ''}${pt.pctError.toFixed(1)}%`
              : '—'
            : pt.residual !== undefined
              ? `${pt.residual >= 0 ? '+' : ''}${CH.fmtAxis(pt.residual)}`
              : '—';
        const recStr =
          pt.pctRecovery !== null && pt.pctRecovery !== undefined ? `${pt.pctRecovery.toFixed(1)}%` : '—';
        const recClass = pt.excluded
          ? ''
          : pt.conc > 0 && !pt.withinSpec
            ? 'style="color:#b45309;font-weight:700"'
            : 'style="color:#15803d;font-weight:600"';

        return `<tr class="${pt.excluded ? 'row-excluded' : ''}">
          <td class="mono" style="font-weight:700"><a href="#" class="well-jump-link" data-jump-well="${esc(pt.wellId)}" style="color:inherit;text-decoration:underline">${esc(pt.wellId)}</a></td>
          <td class="num">${esc(pt.conc)}</td>
          <td class="num">${esc(CH.fmtAxis(pt.observed))}</td>
          <td class="num">${esc(resVal)}</td>
          <td class="num" ${recClass}>${esc(recStr)}</td>
          <td class="no-strike">
            <button type="button" class="btn btn-sm ${pt.excluded ? 'btn-success' : 'btn-danger'} btn-std-toggle" data-toggle-well="${esc(pt.wellId)}">
              ${pt.excluded ? 'Restore' : 'Exclude'}
            </button>
          </td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('.btn-std-toggle').forEach((btn) => {
      btn.addEventListener('click', () => toggleWellExclusion(btn.getAttribute('data-toggle-well')));
    });
    tbody.querySelectorAll('.well-jump-link').forEach((lnk) => {
      lnk.addEventListener('click', (e) => {
        e.preventDefault();
        state.selectedWellId = lnk.getAttribute('data-jump-well');
        switchView('analyze');
      });
    });
  }

  // =========================================================================
  // RENDER VIEW 4: SAMPLE RESULTS, REPLICATE QC & PRINTABLE PDF REPORT
  // =========================================================================
  function renderResultsAndReport() {
    if (!state.results) return;
    const { curve, wells, groupSummaries, controls } = state.results;
    const u = scaleUnit();

    // 1. Group Bar + Individual Replicate Dot Chart (interactive click-to-exclude!)
    const barYLabel =
      state.barChartMetric === 'mean'
        ? `Whole-Cell Mean Intensity (${u})`
        : state.barChartMetric === 'integrated'
          ? `Whole-Cell Integrated Intensity (${u}·px)`
          : `Interpolated Conc (${state.concUnit})`;
    const barHost = $('groupBarChartHost');
    barHost.innerHTML = CH.renderGroupBarChartSVG(groupSummaries, {
      width: 960,
      height: 310,
      metric: state.barChartMetric,
      yLabel: barYLabel,
    });
    bindInteractiveChartPoints(barHost);

    // 2. Interactive Sample & Control Replicate QC Table
    const q = state.sampleFilter.trim().toLowerCase();
    const sampleWells = wells.filter((w) => {
      if (!w.hasImage || w.role === 'empty' || w.role === 'standard') return false;
      if (!q) return true;
      return (
        w.wellId.toLowerCase().includes(q) ||
        (w.group || '').toLowerCase().includes(q) ||
        w.role.toLowerCase().includes(q)
      );
    });

    const smpTbody = $('sampleReplicateTableBody');
    if (sampleWells.length === 0) {
      smpTbody.innerHTML = `<tr><td colspan="9" class="muted" style="text-align:center;padding:22px">No sample or control wells match your filter.</td></tr>`;
    } else {
      smpTbody.innerHTML = sampleWells
        .map((w) => {
          const flagsStr = (w.qcFlags || []).map((f) => f.label).join(', ');
          const badge = w.excluded
            ? `<span class="badge badge-excluded">Excluded</span>`
            : flagsStr
              ? `<span class="badge badge-flagged">⚠ ${esc(flagsStr)}</span>`
              : `<span class="badge badge-valid">${esc(w.rangeStatus)}</span>`;
          return `<tr class="${w.excluded ? 'row-excluded' : ''}">
            <td class="mono" style="font-weight:700"><a href="#" class="well-jump-link" data-jump-well="${esc(w.wellId)}" style="color:inherit;text-decoration:underline">${esc(w.wellId)}</a></td>
            <td><span class="role-pill role-${esc(w.role)}">${esc((PM.ROLES[w.role] || PM.ROLES.sample).short)}</span></td>
            <td>${esc(w.group)}</td>
            <td class="num">${fmt(w.netMeanIntensity, 3)} ${u}</td>
            <td class="num">${fmt(w.netIntegratedIntensity, 1)}</td>
            <td class="num">${fmt(w.metrics.wholeCellAreaPct, 1)}%</td>
            <td class="num">${w.interpolatedConc !== null ? `${fmt(w.interpolatedConc, 1)} ${esc(state.concUnit)}` : '—'}</td>
            <td class="no-strike">${badge}</td>
            <td class="no-strike">
              <button type="button" class="btn btn-sm ${w.excluded ? 'btn-success' : 'btn-danger'} btn-smp-toggle" data-toggle-well="${esc(w.wellId)}">
                ${w.excluded ? 'Restore' : 'Exclude'}
              </button>
            </td>
          </tr>`;
        })
        .join('');

      smpTbody.querySelectorAll('.btn-smp-toggle').forEach((btn) => {
        btn.addEventListener('click', () => toggleWellExclusion(btn.getAttribute('data-toggle-well')));
      });
      smpTbody.querySelectorAll('.well-jump-link').forEach((lnk) => {
        lnk.addEventListener('click', (e) => {
          e.preventDefault();
          state.selectedWellId = lnk.getAttribute('data-jump-well');
          switchView('analyze');
        });
      });
    }

    // 3. Printable Laboratory Report Section
    const presetInfo = IP.STAIN_PRESETS[state.analysisParams.stainPreset] || IP.STAIN_PRESETS['sirius-red-deconv'];
    $('reportPlateName').textContent = state.plateName;
    $('reportTimestamp').textContent = new Date().toLocaleString();
    $('reportStainSummary').textContent = `${presetInfo.shortName} · ${u} · ${curve.valid ? curve.modelLabel : 'No Fit'}`;

    const loadedCount = wells.filter((w) => w.hasImage).length;
    const excludedCount = wells.filter((w) => w.hasImage && w.excluded).length;
    $('reportKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Wells Analyzed</div><div class="kpi-value">${loadedCount - excludedCount} / ${loadedCount}</div><div class="kpi-sub">${excludedCount} excluded in QC</div></div>
      <div class="kpi-card"><div class="kpi-label">Curve Fit R²</div><div class="kpi-value">${curve.valid ? curve.r2.toFixed(4) : '—'}</div><div class="kpi-sub">${curve.valid ? esc(curve.modelLabel) : 'Not fitted'}</div></div>
      <div class="kpi-card"><div class="kpi-label">Std Recovery Pass</div><div class="kpi-value">${curve.valid ? `${curve.recoveryPassCount}/${curve.recoveryEvalCount}` : '—'}</div><div class="kpi-sub">80–120% accuracy spec</div></div>
      <div class="kpi-card"><div class="kpi-label">Assay Z'-Factor</div><div class="kpi-value">${controls.zPrime !== null ? controls.zPrime.toFixed(3) : '—'}</div><div class="kpi-sub">Pos/Neg S/B: ${controls.signalToBackground !== null ? controls.signalToBackground.toFixed(2) + '×' : '—'}</div></div>
    `;

    const metricDef = CE.RESPONSE_METRICS[curve.metricKey] || CE.RESPONSE_METRICS.wholeCellIntegratedIntensity;
    const yUnit = state.analysisParams.signalScale === 'au' ? metricDef.unitAU : metricDef.unitOD;
    $('reportStdCurveHost').innerHTML = CH.renderStandardCurveSVG(curve, {
      width: 520,
      height: 250,
      useLogX: state.curveConfig.useLogX,
      concUnit: state.concUnit,
      yLabel: `${metricDef.shortLabel} (${yUnit})`,
    });
    $('reportResidualHost').innerHTML = CH.renderResidualPlotSVG(curve, {
      width: 420,
      height: 250,
      useLogX: state.curveConfig.useLogX,
      residualMode: state.curveConfig.residualMode,
      concUnit: state.concUnit,
    });

    $('reportGroupTableBody').innerHTML =
      groupSummaries.length === 0
        ? `<tr><td colspan="11" class="muted" style="text-align:center;padding:18px">No sample groups analyzed yet.</td></tr>`
        : groupSummaries
            .map((g) => {
              const pStr = g.statsTest
                ? g.statsTest.pValue < 0.0001
                  ? '<0.0001 ***'
                  : `${g.statsTest.pValue.toFixed(4)}${g.statsTest.pValue < 0.001 ? ' ***' : g.statsTest.pValue < 0.01 ? ' **' : g.statsTest.pValue < 0.05 ? ' *' : ''}`
                : '—';
              return `<tr>
                <td><span class="role-pill role-${esc(g.role)}">${esc((PM.ROLES[g.role] || PM.ROLES.sample).short)}</span></td>
                <td style="font-weight:600">${esc(g.group)}</td>
                <td class="num">${g.nValid} / ${g.nTotal}</td>
                <td class="num">${fmt(g.meanWholeCellMean, 3)} ± ${fmt(g.sdWholeCellMean, 3)}</td>
                <td class="num">${fmt(g.meanWholeCellInt, 1)} ± ${fmt(g.sdWholeCellInt, 1)}</td>
                <td class="num">${fmt(g.meanAreaPct, 1)}%</td>
                <td class="num" ${g.highCV ? 'style="color:#b45309;font-weight:700"' : ''}>${fmt(g.cvActive, 1)}%</td>
                <td class="num" style="font-weight:700">${g.meanConc !== null ? `${fmt(g.meanConc, 1)} ± ${fmt(g.sdConc, 1)}` : '—'}</td>
                <td class="num">${g.foldVsNeg !== null ? `${fmt(g.foldVsNeg, 2)}×` : '—'}</td>
                <td class="num">${g.pctInhibition !== null ? `${fmt(g.pctInhibition, 1)}%` : '—'}</td>
                <td class="num">${esc(pStr)}</td>
              </tr>`;
            })
            .join('');

    $('reportProvenanceBox').innerHTML = `
      <strong>Stain Channel:</strong> ${esc(presetInfo.name)} &nbsp;|&nbsp;
      <strong>Background:</strong> ${esc(state.analysisParams.backgroundMode)} + Blank Subtraction (${curve.subtractBlank ? 'ON' : 'OFF'}) &nbsp;|&nbsp;
      <strong>Segmentation:</strong> ${esc(state.analysisParams.thresholdMethod)} (${state.analysisParams.thresholdSensitivity}×) &nbsp;|&nbsp;
      <strong>Curve:</strong> ${curve.valid ? esc(curve.equation) : 'N/A'}
    `;

    $('reportStdTableBody').innerHTML =
      !curve.points || curve.points.length === 0
        ? `<tr><td colspan="7" class="muted" style="text-align:center;padding:16px">No standards assigned.</td></tr>`
        : curve.points
            .map(
              (pt) => `<tr class="${pt.excluded ? 'row-excluded' : ''}">
                <td class="mono">${esc(pt.wellId)}</td>
                <td class="num">${esc(pt.conc)} ${esc(state.concUnit)}</td>
                <td class="num">${esc(CH.fmtAxis(pt.observed))}</td>
                <td class="num">${pt.predicted !== undefined ? esc(CH.fmtAxis(pt.predicted)) : '—'}</td>
                <td class="num">${pt.residual !== undefined ? esc(CH.fmtAxis(pt.residual)) : '—'}</td>
                <td class="num">${pt.pctRecovery !== null && pt.pctRecovery !== undefined ? `${pt.pctRecovery.toFixed(1)}%` : '—'}</td>
                <td class="no-strike">${pt.excluded ? 'Excluded' : pt.withinSpec ? 'Pass' : 'Out of Spec'}</td>
              </tr>`
            )
            .join('');
  }

  // =========================================================================
  // EXPORTS & SESSION SAVE/RESTORE
  // =========================================================================
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function safeFilename(base, ext) {
    const clean = String(base || 'ChromaQuant_Plate')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return `${clean || 'ChromaQuant_Plate'}.${ext}`;
  }

  function exportXlsx() {
    if (!state.results) return;
    const { bytes } = XE.buildChromaQuantWorkbook({
      plateName: state.plateName,
      concUnit: state.concUnit,
      analysisParams: state.analysisParams,
      curveConfig: state.curveConfig,
      results: state.results,
    });
    triggerDownload(
      new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      safeFilename(state.plateName, 'xlsx')
    );
    showToast('Downloaded 5-sheet Excel workbook (.xlsx).');
  }

  function exportWellCSV() {
    if (!state.results) return;
    const { wellCSV } = XE.buildChromaQuantWorkbook({
      plateName: state.plateName,
      concUnit: state.concUnit,
      analysisParams: state.analysisParams,
      curveConfig: state.curveConfig,
      results: state.results,
    });
    triggerDownload(new Blob([wellCSV], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_wells`, 'csv'));
    showToast('Downloaded 96-well CSV results.');
  }

  function exportGroupCSV() {
    if (!state.results) return;
    const { groupCSV } = XE.buildChromaQuantWorkbook({
      plateName: state.plateName,
      concUnit: state.concUnit,
      analysisParams: state.analysisParams,
      curveConfig: state.curveConfig,
      results: state.results,
    });
    triggerDownload(new Blob([groupCSV], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_groups`, 'csv'));
    showToast('Downloaded Group Summary CSV.');
  }

  function saveSessionJSON() {
    const wellSnapshots = [];
    for (const [wellId, wd] of state.wellData.entries()) {
      const a = wd.analysis;
      wellSnapshots.push({
        wellId,
        filename: wd.filename,
        thumbUrl: wd.thumbUrl || null,
        excluded: Boolean(wd.excluded),
        excludeReason: wd.excludeReason || '',
        metrics: a
          ? {
              width: a.width,
              height: a.height,
              origWidth: a.origWidth,
              origHeight: a.origHeight,
              signalScale: a.signalScale,
              stainPreset: a.stainPreset,
              roiAreaPx: a.roiAreaPx,
              wholeCellAreaPx: a.wholeCellAreaPx,
              wholeCellAreaPct: a.wholeCellAreaPct,
              wholeCellMeanIntensity: a.wholeCellMeanIntensity,
              wholeCellMedianIntensity: a.wholeCellMedianIntensity,
              wholeCellIntegratedIntensity: a.wholeCellIntegratedIntensity,
              normalizedIntegratedIntensity: a.normalizedIntegratedIntensity,
              wholeCellMaxSignal: a.wholeCellMaxSignal,
              wellMeanIntensity: a.wellMeanIntensity,
              thresholdUsed: a.thresholdUsed,
              backgroundRGB: a.backgroundRGB,
              neutralArtifactPct: a.neutralArtifactPct,
              qcFlags: a.qcFlags,
              fieldCount: a.fieldCount || 1,
            }
          : null,
      });
    }

    const payload = {
      app: 'ChromaQuant',
      version: '1.0.0',
      savedAt: new Date().toISOString(),
      plateName: state.plateName,
      concUnit: state.concUnit,
      analysisParams: state.analysisParams,
      curveConfig: state.curveConfig,
      plateMap: state.plateMap,
      wellSnapshots,
    };

    triggerDownload(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      safeFilename(`${state.plateName}_session`, 'json')
    );
    showToast('Saved shareable .json session (metrics, plate map & QC exclusions).');
  }

  async function restoreSessionFile(file) {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (data.app !== 'ChromaQuant') {
        showToast('Not a valid ChromaQuant session .json file.');
        return;
      }
      state.plateName = data.plateName || state.plateName;
      state.concUnit = data.concUnit || 'µg/mL';
      $('plateNameInput').value = state.plateName;
      $('concUnitInput').value = state.concUnit;
      if (data.analysisParams) {
        state.analysisParams = { ...IP.DEFAULT_PARAMS, ...data.analysisParams };
        syncAnalysisControlsFromState();
      }
      if (data.curveConfig) {
        state.curveConfig = { ...state.curveConfig, ...data.curveConfig };
        syncCurveControlsFromState();
      }
      if (data.plateMap) state.plateMap = data.plateMap;

      state.wellData.clear();
      for (const snap of data.wellSnapshots || []) {
        state.wellData.set(snap.wellId, {
          filename: snap.filename || '',
          images: [],
          thumbUrl: snap.thumbUrl || null,
          analysis: snap.metrics || null,
          excluded: Boolean(snap.excluded),
          excludeReason: snap.excludeReason || '',
        });
      }

      recomputeAndRender();
      showToast(`Restored session "${state.plateName}" (${state.wellData.size} wells).`);
    } catch (err) {
      showToast(`Failed to restore session: ${err.message}`);
    }
  }

  function downloadSampleEvosTiff() {
    const img = DG.generateSiriusRedWellImage({ conc: 85, size: 220, seed: 2026 });
    const tiffBuf = TD.encodeTiffRGB(img.width, img.height, img.rgba);
    triggerDownload(new Blob([tiffBuf], { type: 'image/tiff' }), 'SiriusRed_EVOS7000_p00_0_C04f00d4.tif');
    showToast('Downloaded sample EVOS M7000 Sirius Red brightfield .tif (well C04).');
  }

  // =========================================================================
  // NAVIGATION & CONTROL SYNCHRONIZATION
  // =========================================================================
  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewName);
    });
    document.querySelectorAll('.workspace-view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });
    if (viewName === 'curve') renderStandardCurveView();
    if (viewName === 'report') renderResultsAndReport();
    if (viewName === 'analyze') {
      renderPlateOverview();
      renderWellInspector();
    }
  }

  function syncAnalysisControlsFromState() {
    const p = state.analysisParams;
    $('stainPresetSelect').value = p.stainPreset;
    $('signalScaleSelect').value = p.signalScale;
    $('bgModeSelect').value = p.backgroundMode;
    $('roiModeSelect').value = p.roiMode;
    $('roiMarginSlider').value = String(p.roiMarginPct);
    $('roiMarginVal').textContent = `${p.roiMarginPct}%`;
    $('threshMethodSelect').value = p.thresholdMethod;
    $('threshSensSlider').value = String(p.thresholdSensitivity);
    $('threshSensVal').textContent = `${Number(p.thresholdSensitivity).toFixed(2)}×`;
    $('manualThreshInput').value = String(p.manualThreshold);
    $('minCellAreaInput').value = String(p.minCellAreaPx);
    $('morphCleanupCheck').checked = Boolean(p.morphCleanup);
    $('subtractBlankCheck').checked = Boolean(state.curveConfig.subtractBlank);

    const isManual = p.thresholdMethod === 'manual';
    $('manualThreshField').classList.toggle('hidden', !isManual);
    $('sensitivityField').classList.toggle('hidden', isManual);
  }

  function syncCurveControlsFromState() {
    $('curveModelSelect').value = state.curveConfig.model;
    $('curveMetricSelect').value = state.curveConfig.metricKey;
    $('subtractBlankCheck').checked = Boolean(state.curveConfig.subtractBlank);
    $('btnXLog').classList.toggle('active', state.curveConfig.useLogX);
    $('btnXLinear').classList.toggle('active', !state.curveConfig.useLogX);
    $('btnResRaw').classList.toggle('active', state.curveConfig.residualMode === 'raw');
    $('btnResPct').classList.toggle('active', state.curveConfig.residualMode === 'pct-error');
  }

  function wireEvents() {
    // Navigation tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    });

    // Header actions & file inputs
    $('plateNameInput').addEventListener('input', (e) => {
      state.plateName = e.target.value.trim() || 'Untitled_EVOS7000_Plate';
      $('reportPlateName').textContent = state.plateName;
    });

    $('btnUploadImages').addEventListener('click', () => $('fileInputImages').click());
    $('btnOnboardingUpload').addEventListener('click', () => $('fileInputImages').click());
    $('btnUploadFolder').addEventListener('click', () => $('fileInputFolder').click());
    $('btnLoadDemo').addEventListener('click', loadDemoPlate);
    $('btnOnboardingDemo').addEventListener('click', loadDemoPlate);
    $('btnDownloadSampleTiff').addEventListener('click', downloadSampleEvosTiff);
    $('btnLoadSession').addEventListener('click', () => $('fileInputSession').click());

    $('fileInputImages').addEventListener('change', (e) => {
      handleImageFiles(e.target.files);
      e.target.value = '';
    });
    $('fileInputFolder').addEventListener('change', (e) => {
      handleImageFiles(e.target.files);
      e.target.value = '';
    });
    $('fileInputSession').addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) restoreSessionFile(e.target.files[0]);
      e.target.value = '';
    });

    // Window drag-and-drop
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      $('dropOverlay').classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) $('dropOverlay').classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      $('dropOverlay').classList.add('hidden');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleImageFiles(e.dataTransfer.files);
      }
    });

    // View 1: Plate modes & metric
    $('plateMetricSelect').addEventListener('change', (e) => {
      state.plateMetric = e.target.value;
      renderPlateOverview();
    });
    document.querySelectorAll('[data-plate-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.plateDisplayMode = btn.getAttribute('data-plate-mode');
        document.querySelectorAll('[data-plate-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPlateOverview();
      });
    });

    // View 1: Inspector overlays & QC toggle
    document.querySelectorAll('[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.inspectorOverlay = btn.getAttribute('data-overlay');
        document.querySelectorAll('[data-overlay]').forEach((b) => b.classList.toggle('active', b === btn));
        renderWellInspector();
      });
    });
    $('showRoiRingCheck').addEventListener('change', (e) => {
      state.showRoiRing = e.target.checked;
      renderWellInspector();
    });
    $('btnToggleExcludeWell').addEventListener('click', () => {
      toggleWellExclusion(state.selectedWellId, $('excludeReasonInput').value.trim());
    });
    $('btnSaveExcludeReason').addEventListener('click', () => {
      const wd = state.wellData.get(state.selectedWellId);
      if (!wd) return;
      wd.excludeReason = $('excludeReasonInput').value.trim();
      recomputeAndRender();
      showToast(`Saved QC note for ${state.selectedWellId}.`);
    });

    // View 1: Analysis parameter controls (live preview on selected well + Apply to All Wells)
    function previewSelectedWellParams() {
      const wd = state.wellData.get(state.selectedWellId);
      if (wd && wd.images && wd.images.length > 0) {
        const fieldRes = wd.images.map((img) => IP.analyzeWellImage(img, state.analysisParams));
        wd.analysis = IP.aggregateMultiFieldResults(fieldRes);
        recomputeAndRender();
      }
    }

    $('stainPresetSelect').addEventListener('change', (e) => {
      state.analysisParams.stainPreset = e.target.value;
      previewSelectedWellParams();
    });
    $('signalScaleSelect').addEventListener('change', (e) => {
      state.analysisParams.signalScale = e.target.value;
      state.analysisParams.manualThreshold = e.target.value === 'au' ? 18 : 0.08;
      $('manualThreshInput').value = String(state.analysisParams.manualThreshold);
      previewSelectedWellParams();
    });
    $('bgModeSelect').addEventListener('change', (e) => {
      state.analysisParams.backgroundMode = e.target.value;
      previewSelectedWellParams();
    });
    $('roiModeSelect').addEventListener('change', (e) => {
      state.analysisParams.roiMode = e.target.value;
      previewSelectedWellParams();
    });
    $('roiMarginSlider').addEventListener('input', (e) => {
      state.analysisParams.roiMarginPct = Number(e.target.value);
      $('roiMarginVal').textContent = `${e.target.value}%`;
      previewSelectedWellParams();
    });
    $('threshMethodSelect').addEventListener('change', (e) => {
      state.analysisParams.thresholdMethod = e.target.value;
      const isManual = e.target.value === 'manual';
      $('manualThreshField').classList.toggle('hidden', !isManual);
      $('sensitivityField').classList.toggle('hidden', isManual);
      previewSelectedWellParams();
    });
    $('threshSensSlider').addEventListener('input', (e) => {
      state.analysisParams.thresholdSensitivity = Number(e.target.value);
      $('threshSensVal').textContent = `${Number(e.target.value).toFixed(2)}×`;
      previewSelectedWellParams();
    });
    $('manualThreshInput').addEventListener('change', (e) => {
      state.analysisParams.manualThreshold = Math.max(0.001, Number(e.target.value) || 0.08);
      previewSelectedWellParams();
    });
    $('minCellAreaInput').addEventListener('change', (e) => {
      state.analysisParams.minCellAreaPx = Math.max(1, parseInt(e.target.value, 10) || 10);
      previewSelectedWellParams();
    });
    $('morphCleanupCheck').addEventListener('change', (e) => {
      state.analysisParams.morphCleanup = e.target.checked;
      previewSelectedWellParams();
    });
    $('subtractBlankCheck').addEventListener('change', (e) => {
      state.curveConfig.subtractBlank = e.target.checked;
      recomputeAndRender();
    });
    $('btnReanalyzeAll').addEventListener('click', reanalyzeAllWells);

    // View 2: Plate Map Designer interactions
    window.addEventListener('mouseup', () => {
      state.isDraggingMap = false;
      state.dragStartCoord = null;
    });

    $('concUnitInput').addEventListener('input', (e) => {
      state.concUnit = e.target.value.trim() || 'µg/mL';
      recomputeAndRender();
    });
    $('btnMapSelectAll').addEventListener('click', () => {
      state.mapSelected = new Set(FP.ALL_WELL_IDS);
      renderPlateMapDesigner();
    });
    $('btnMapClearSelection').addEventListener('click', () => {
      state.mapSelected.clear();
      renderPlateMapDesigner();
    });
    $('btnApplyWellMeta').addEventListener('click', () => {
      if (state.mapSelected.size === 0) {
        showToast('Select one or more wells on the 96-well plate map first.');
        return;
      }
      const role = $('mapRoleSelect').value;
      const group = $('mapGroupInput').value.trim();
      const concRaw = $('mapConcInput').value.trim();
      const conc = concRaw !== '' && Number.isFinite(Number(concRaw)) ? Number(concRaw) : role === 'blank' ? 0 : null;
      const dilution = Math.max(0.01, Number($('mapDilutionInput').value) || 1);

      for (const wellId of state.mapSelected) {
        state.plateMap[wellId] = {
          wellId,
          role,
          group: group || (role === 'standard' && conc !== null ? `Std ${conc}` : (PM.ROLES[role] || PM.ROLES.sample).label),
          conc,
          dilution,
          notes: '',
        };
      }
      recomputeAndRender();
      showToast(`Assigned ${state.mapSelected.size} wells as ${PM.ROLES[role].label}.`);
    });
    $('btnClearSelectedWells').addEventListener('click', () => {
      if (state.mapSelected.size === 0) return;
      for (const wellId of state.mapSelected) {
        state.plateMap[wellId] = { wellId, role: 'empty', group: '', conc: null, dilution: 1, notes: '' };
      }
      recomputeAndRender();
      showToast(`Cleared ${state.mapSelected.size} wells.`);
    });
    $('btnApplySerialDilution').addEventListener('click', () => {
      if (state.mapSelected.size === 0) {
        showToast('Drag-select wells (e.g., A01–H02) for your standard curve first.');
        return;
      }
      PM.applySerialDilution(state.plateMap, [...state.mapSelected], {
        topConc: Number($('serialTopConcInput').value) || 200,
        factor: Number($('serialFactorInput').value) || 2,
        direction: $('serialDirSelect').value,
        includeZeroLast: $('serialZeroLastCheck').checked,
        groupPrefix: 'Collagen Std',
      });
      recomputeAndRender();
      showToast(`Filled serial dilution across ${state.mapSelected.size} wells.`);
    });
    $('btnTemplateSiriusRed').addEventListener('click', () => {
      state.plateMap = PM.createSiriusRedDemoTemplate();
      recomputeAndRender();
      showToast('Applied Sirius Red Collagen Assay plate layout.');
    });
    $('btnTemplateTriplicate').addEventListener('click', () => {
      state.plateMap = PM.createTriplicateStandardsTemplate();
      recomputeAndRender();
      showToast('Applied Triplicate Standards + Row Samples plate layout.');
    });
    $('btnTemplateResetEmpty').addEventListener('click', () => {
      state.plateMap = PM.createEmptyPlateMap();
      state.mapSelected.clear();
      recomputeAndRender();
      showToast('Cleared all plate map assignments.');
    });
    $('btnExportPlateMap').addEventListener('click', () => {
      const csv = PM.exportPlateMapCSV(state.plateMap);
      triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_platemap`, 'csv'));
      showToast('Exported 96-well plate map CSV.');
    });
    $('btnImportPlateMap').addEventListener('click', () => $('fileInputPlateMap').click());
    $('fileInputPlateMap').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const text = await file.text();
      const { plateMap, importedCount } = PM.parsePlateMapCSV(text);
      if (importedCount === 0) {
        showToast('No valid 96-well rows found in CSV.');
        return;
      }
      state.plateMap = plateMap;
      recomputeAndRender();
      showToast(`Imported plate map for ${importedCount} wells.`);
    });

    // View 3: Curve & Residual controls
    $('curveModelSelect').addEventListener('change', (e) => {
      state.curveConfig.model = e.target.value;
      recomputeAndRender();
    });
    $('curveMetricSelect').addEventListener('change', (e) => {
      state.curveConfig.metricKey = e.target.value;
      recomputeAndRender();
    });
    $('btnXLog').addEventListener('click', () => {
      state.curveConfig.useLogX = true;
      syncCurveControlsFromState();
      renderStandardCurveView();
      renderResultsAndReport();
    });
    $('btnXLinear').addEventListener('click', () => {
      state.curveConfig.useLogX = false;
      syncCurveControlsFromState();
      renderStandardCurveView();
      renderResultsAndReport();
    });
    $('btnResRaw').addEventListener('click', () => {
      state.curveConfig.residualMode = 'raw';
      syncCurveControlsFromState();
      renderStandardCurveView();
      renderResultsAndReport();
    });
    $('btnResPct').addEventListener('click', () => {
      state.curveConfig.residualMode = 'pct-error';
      syncCurveControlsFromState();
      renderStandardCurveView();
      renderResultsAndReport();
    });
    $('btnRestoreAllStandards').addEventListener('click', () => {
      let restored = 0;
      for (const [wellId, wd] of state.wellData.entries()) {
        if (state.plateMap[wellId] && state.plateMap[wellId].role === 'standard' && wd.excluded) {
          wd.excluded = false;
          restored++;
        }
      }
      recomputeAndRender();
      showToast(restored > 0 ? `Restored ${restored} excluded standard replicate(s).` : 'All standards are already included.');
    });

    // View 4: Sample QC & Exports
    document.querySelectorAll('[data-barmetric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.barChartMetric = btn.getAttribute('data-barmetric');
        document.querySelectorAll('[data-barmetric]').forEach((b) => b.classList.toggle('active', b === btn));
        renderResultsAndReport();
      });
    });
    $('sampleFilterInput').addEventListener('input', (e) => {
      state.sampleFilter = e.target.value;
      renderResultsAndReport();
    });
    $('btnRestoreAllSamples').addEventListener('click', () => {
      let restored = 0;
      for (const [wellId, wd] of state.wellData.entries()) {
        if (state.plateMap[wellId] && state.plateMap[wellId].role !== 'standard' && wd.excluded) {
          wd.excluded = false;
          restored++;
        }
      }
      recomputeAndRender();
      showToast(restored > 0 ? `Restored ${restored} sample/control replicate(s).` : 'All sample replicates are already included.');
    });

    $('btnExportXlsx').addEventListener('click', exportXlsx);
    $('btnExportWellCsv').addEventListener('click', exportWellCSV);
    $('btnExportGroupCsv').addEventListener('click', exportGroupCSV);
    $('btnSaveSession').addEventListener('click', saveSessionJSON);
    $('btnPrintPdf').addEventListener('click', () => {
      renderResultsAndReport();
      window.print();
    });
  }

  function init() {
    syncAnalysisControlsFromState();
    syncCurveControlsFromState();
    wireEvents();
    recomputeAndRender();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
