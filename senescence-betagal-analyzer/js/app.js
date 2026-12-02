/**
 * SeneQuant — Main Interactive Browser Controller
 *
 * Orchestrates 96-well & 384-well brightfield single-cell SA-β-gal analysis:
 *  - Multi-format file/folder import (TIFF 8/16-bit, PNG, JPG) + auto well & FOV grouping
 *  - Non-blocking batch plate segmentation with live progress feedback
 *  - Interactive zoom/pan microscopy viewport with 5 overlay modes & click-to-inspect single cells
 *  - Live threshold reclassification across single-cell histogram, scatter plot & well metrics
 *  - Interactive 96-well & 384-well plate heatmap & drag-select plate map designer
 *  - Group Welch t-test statistics, HTS Z'-factor QC, 4PL EC50/IC50 curves & offline exports
 */
(function (root) {
  'use strict';

  const SQ = root.SeneQuant || {};
  const PlateFormat = SQ.PlateFormat;
  const TiffDecoder = SQ.TiffDecoder;
  const CellAnalyzer = SQ.CellAnalyzer;
  const StatsEngine = SQ.StatsEngine;
  const Charts = SQ.Charts;
  const DemoGenerator = SQ.DemoGenerator;
  const Exporter = SQ.Exporter;

  const GRADE_COLORS_RGB = [
    [22, 163, 74],   // 0: Neg (-) green
    [217, 119, 6],   // 1: Weak (+) amber
    [234, 88, 12],   // 2: Mod (++) orange
    [220, 38, 38],   // 3: Strong (+++) red
  ];
  const GRADE_COLORS_HEX = ['#16a34a', '#d97706', '#ea580c', '#dc2626'];
  const GRADE_NAMES = ['Neg (−)', 'Weak (+)', 'Mod (++)', 'Strong (+++)'];

  const METRIC_LABELS = {
    pctPositive: '% SA-β-Gal Positive (%)',
    meanBlueIntensityAll: 'Mean Blue X-gal OD (All)',
    meanBlueIntensityPos: 'Mean Blue X-gal OD (Pos)',
    hScore: 'H-Score (0–300)',
    meanIntegratedOD: 'Mean Integrated OD',
    totalCells: 'Total Single Cells',
    hypertrophyRatio: 'Hypertrophy Ratio (Pos/Neg)',
    meanCellAreaAll: 'Mean Cell Area (px²)',
  };

  // ---------- Application State ----------
  const state = {
    plateFormat: 96,
    plateMap: PlateFormat.createPlateMap(96),
    settings: { ...CellAnalyzer.DEFAULT_SETTINGS },

    // wellId -> Array<{ name, file?, rgba?, width?, height?, field }>
    wellImages: new Map(),
    // wellId -> Array<AnalysisResult>
    wellFovResults: new Map(),
    // wellId -> PooledWellSummary
    wellSummaries: new Map(),
    unmatchedFiles: [],

    activeTab: 'microscope', // 'microscope' | 'plate' | 'stats' | 'data'
    activeWellId: null,
    activeFovIdx: 0,
    selectedCellId: null,
    overlayMode: 'outlines', // 'outlines' | 'bicolor' | 'mask' | 'heatmap' | 'raw'

    // Viewport pan & zoom
    zoom: 1,
    panX: 0,
    panY: 0,
    isPanning: false,
    panMoved: false,
    panStartX: 0,
    panStartY: 0,

    // Plate interaction
    plateMode: 'inspect', // 'inspect' | 'assign'
    plateMetric: 'pctPositive',
    selectedWells: new Set(),
    isDraggingPlate: false,
    dragStartRowCol: null,

    // Stats controls
    statsMetric: 'pctPositive',
    statsControlGroup: '',

    isAnalyzing: false,
  };

  // ---------- DOM Cache ----------
  const $ = (id) => document.getElementById(id);

  const dom = {
    btnFormat96: $('btnFormat96'),
    btnFormat384: $('btnFormat384'),
    plateFormatBadge: $('plateFormatBadge'),
    btnDemo96: $('btnDemo96'),
    btnDemo384: $('btnDemo384'),
    btnExportXlsxTop: $('btnExportXlsxTop'),
    btnPrintReport: $('btnPrintReport'),

    dropZone: $('dropZone'),
    fileInputFiles: $('fileInputFiles'),
    fileInputFolder: $('fileInputFolder'),
    fileInputSession: $('fileInputSession'),
    btnSelectFiles: $('btnSelectFiles'),
    btnSelectFolder: $('btnSelectFolder'),
    loadStatusBox: $('loadStatusBox'),
    unmatchedBox: $('unmatchedBox'),
    batchProgressWrap: $('batchProgressWrap'),
    batchProgressFill: $('batchProgressFill'),
    batchProgressLabel: $('batchProgressLabel'),

    btnResetParams: $('btnResetParams'),
    stainModeSelect: $('stainModeSelect'),
    bfModeSelect: $('bfModeSelect'),
    cellDiameterRange: $('cellDiameterRange'),
    cellDiameterVal: $('cellDiameterVal'),
    cellSensRange: $('cellSensRange'),
    cellSensVal: $('cellSensVal'),
    splitSensRange: $('splitSensRange'),
    splitSensVal: $('splitSensVal'),
    posMetricSelect: $('posMetricSelect'),
    posThresholdRange: $('posThresholdRange'),
    posThresholdVal: $('posThresholdVal'),
    minAreaInput: $('minAreaInput'),
    maxAreaInput: $('maxAreaInput'),
    pixelBlueFloorInput: $('pixelBlueFloorInput'),
    umPerPxInput: $('umPerPxInput'),
    flatFieldCheck: $('flatFieldCheck'),
    excludeBorderCheck: $('excludeBorderCheck'),
    btnReanalyzeWell: $('btnReanalyzeWell'),
    btnAnalyzeAll: $('btnAnalyzeAll'),

    btnSaveSession: $('btnSaveSession'),
    btnLoadSession: $('btnLoadSession'),
    btnExportOverlayPng: $('btnExportOverlayPng'),
    btnClearPlate: $('btnClearPlate'),

    tabMicroscope: $('tabMicroscope'),
    tabPlate: $('tabPlate'),
    tabStats: $('tabStats'),
    tabData: $('tabData'),
    viewMicroscope: $('viewMicroscope'),
    viewPlate: $('viewPlate'),
    viewStats: $('viewStats'),
    viewData: $('viewData'),
    activeWellSelect: $('activeWellSelect'),
    activeFovSelect: $('activeFovSelect'),

    kpiTotalCells: $('kpiTotalCells'),
    kpiConfluency: $('kpiConfluency'),
    kpiPctPos: $('kpiPctPos'),
    kpiPosNegCount: $('kpiPosNegCount'),
    kpiMeanOD: $('kpiMeanOD'),
    kpiMeanPosOD: $('kpiMeanPosOD'),
    kpiHScore: $('kpiHScore'),
    kpiGradeMix: $('kpiGradeMix'),
    kpiIntOD: $('kpiIntOD'),
    kpiTotalIntOD: $('kpiTotalIntOD'),
    kpiHypertrophy: $('kpiHypertrophy'),
    kpiAreaSub: $('kpiAreaSub'),

    btnOverlayOutlines: $('btnOverlayOutlines'),
    btnOverlayBicolor: $('btnOverlayBicolor'),
    btnOverlayMask: $('btnOverlayMask'),
    btnOverlayHeatmap: $('btnOverlayHeatmap'),
    btnOverlayRaw: $('btnOverlayRaw'),
    btnZoomOut: $('btnZoomOut'),
    btnZoomFit: $('btnZoomFit'),
    btnZoom100: $('btnZoom100'),
    btnZoomIn: $('btnZoomIn'),
    canvasViewport: $('canvasViewport'),
    microscopeCanvas: $('microscopeCanvas'),
    canvasEmptyState: $('canvasEmptyState'),
    gradeLegend: $('gradeLegend'),

    inspCellHeading: $('inspCellHeading'),
    inspGradePill: $('inspGradePill'),
    inspMeanOD: $('inspMeanOD'),
    inspP90OD: $('inspP90OD'),
    inspIntOD: $('inspIntOD'),
    inspBluePct: $('inspBluePct'),
    inspArea: $('inspArea'),
    inspDiam: $('inspDiam'),
    inspCirc: $('inspCirc'),
    inspRGB: $('inspRGB'),
    btnToggleCellExclude: $('btnToggleCellExclude'),
    barGrade0: $('barGrade0'),
    barGrade1: $('barGrade1'),
    barGrade2: $('barGrade2'),
    barGrade3: $('barGrade3'),
    txtGrade0: $('txtGrade0'),
    txtGrade1: $('txtGrade1'),
    txtGrade2: $('txtGrade2'),
    txtGrade3: $('txtGrade3'),

    histSubtitle: $('histSubtitle'),
    cellHistogramContainer: $('cellHistogramContainer'),
    cellScatterContainer: $('cellScatterContainer'),

    plateTitleHeading: $('plateTitleHeading'),
    plateMetricSelect: $('plateMetricSelect'),
    btnPlateInspectMode: $('btnPlateInspectMode'),
    btnPlateAssignMode: $('btnPlateAssignMode'),
    assignGroupInput: $('assignGroupInput'),
    assignRoleSelect: $('assignRoleSelect'),
    assignDoseInput: $('assignDoseInput'),
    assignUnitSelect: $('assignUnitSelect'),
    btnApplyWellAssign: $('btnApplyWellAssign'),
    selectedWellCount: $('selectedWellCount'),
    btnToggleExcludeSelected: $('btnToggleExcludeSelected'),
    plateGridContainer: $('plateGridContainer'),
    heatmapMinLabel: $('heatmapMinLabel'),
    heatmapMaxLabel: $('heatmapMaxLabel'),
    plateCoverageNote: $('plateCoverageNote'),

    statsMetricSelect: $('statsMetricSelect'),
    statsControlSelect: $('statsControlSelect'),
    qcZPrime: $('qcZPrime'),
    qcZPrimeSub: $('qcZPrimeSub'),
    qcSBRatio: $('qcSBRatio'),
    qcSBSub: $('qcSBSub'),
    qcSSMD: $('qcSSMD'),
    qcEC50: $('qcEC50'),
    qcEC50Sub: $('qcEC50Sub'),
    groupBarContainer: $('groupBarContainer'),
    doseCurveContainer: $('doseCurveContainer'),
    groupStatsTbody: $('groupStatsTbody'),

    btnExportXlsxData: $('btnExportXlsxData'),
    btnExportWellCsv: $('btnExportWellCsv'),
    btnExportCellCsv: $('btnExportCellCsv'),
    wellSummaryTbody: $('wellSummaryTbody'),
    singleCellTableHeading: $('singleCellTableHeading'),
    singleCellTableCount: $('singleCellTableCount'),
    singleCellTbody: $('singleCellTbody'),

    toast: $('toast'),
  };

  let toastTimer = null;
  function showToast(msg, durationMs) {
    dom.toast.textContent = msg;
    dom.toast.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), durationMs || 3400);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmt(v, d) {
    return Number.isFinite(v) ? v.toFixed(d ?? 2) : '—';
  }

  function nextTick() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  // ---------- Image Decoding (8/16-bit TIFF + PNG/JPG/WebP) ----------
  async function decodeImageFile(file) {
    const buf = await file.arrayBuffer();
    if (TiffDecoder && TiffDecoder.isTiffBuffer(buf)) {
      const decoded = await TiffDecoder.decodeTiff(buf);
      return { width: decoded.width, height: decoded.height, rgba: decoded.rgba };
    }

    const blob = new Blob([buf], { type: file.type || 'image/png' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`Unable to decode image: ${file.name}`));
        el.src = url;
      });
      const off = document.createElement('canvas');
      off.width = img.naturalWidth || img.width;
      off.height = img.naturalHeight || img.height;
      const ctx = off.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, off.width, off.height);
      return { width: off.width, height: off.height, rgba: imageData.data };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function ensureFovDecoded(entry) {
    if (entry.rgba && entry.width && entry.height) return entry;
    if (!entry.file) throw new Error('Missing image data');
    const dec = await decodeImageFile(entry.file);
    entry.width = dec.width;
    entry.height = dec.height;
    entry.rgba = dec.rgba;
    return entry;
  }

  // ---------- Plate Format Switching ----------
  function setPlateFormat(format, silent) {
    const nextFmt = Number(format) === 384 ? 384 : 96;
    state.plateFormat = nextFmt;
    state.plateMap = PlateFormat.resizePlateMap(state.plateMap, nextFmt);
    state.selectedWells.clear();

    dom.btnFormat96.classList.toggle('active', nextFmt === 96);
    dom.btnFormat384.classList.toggle('active', nextFmt === 384);
    dom.plateFormatBadge.textContent = `${nextFmt}-Well`;
    dom.plateTitleHeading.textContent = `${nextFmt}-Well Plate Heatmap & Condition Map`;

    renderPlateHeatmap();
    if (!silent) showToast(`Switched plate layout to ${nextFmt}-Well (${nextFmt === 384 ? '16 × 24' : '8 × 12'})`);
  }

  // ---------- Settings Sync ----------
  function syncControlsFromSettings() {
    const s = state.settings;
    dom.stainModeSelect.value = s.stainMode;
    dom.bfModeSelect.value = s.brightfieldMode;
    dom.cellDiameterRange.value = String(s.expectedCellDiameterPx);
    dom.cellDiameterVal.textContent = `${s.expectedCellDiameterPx} px`;
    dom.cellSensRange.value = String(s.cellSensitivity);
    dom.cellSensVal.textContent = Number(s.cellSensitivity).toFixed(2);
    dom.splitSensRange.value = String(s.splitSensitivity);
    dom.splitSensVal.textContent = Number(s.splitSensitivity).toFixed(2);
    dom.posMetricSelect.value = s.positivityMetric;

    updateThresholdSliderBounds(s.positivityMetric, s.positivityThreshold);

    dom.minAreaInput.value = String(s.minCellAreaPx);
    dom.maxAreaInput.value = String(s.maxCellAreaPx);
    dom.pixelBlueFloorInput.value = String(s.pixelBlueFloor);
    dom.umPerPxInput.value = String(s.umPerPixel);
    dom.flatFieldCheck.checked = Boolean(s.flatFieldCorrection);
    dom.excludeBorderCheck.checked = Boolean(s.excludeBorderCells);
  }

  function updateThresholdSliderBounds(metric, value) {
    if (metric === 'blue_area_pct') {
      dom.posThresholdRange.min = '5';
      dom.posThresholdRange.max = '90';
      dom.posThresholdRange.step = '1';
      const v = value > 1 ? Math.min(90, Math.max(5, Math.round(value))) : 25;
      state.settings.positivityThreshold = v;
      dom.posThresholdRange.value = String(v);
      dom.posThresholdVal.textContent = `${v}%`;
    } else {
      dom.posThresholdRange.min = '0.04';
      dom.posThresholdRange.max = '0.95';
      dom.posThresholdRange.step = '0.01';
      const v = value <= 1 ? Math.min(0.95, Math.max(0.04, value)) : metric === 'p90_od' ? 0.34 : 0.22;
      state.settings.positivityThreshold = Number(v.toFixed(2));
      dom.posThresholdRange.value = String(state.settings.positivityThreshold);
      dom.posThresholdVal.textContent = `${state.settings.positivityThreshold.toFixed(2)} OD`;
    }
  }

  function readSettingsFromControls() {
    state.settings = {
      ...state.settings,
      stainMode: dom.stainModeSelect.value,
      brightfieldMode: dom.bfModeSelect.value,
      expectedCellDiameterPx: parseInt(dom.cellDiameterRange.value, 10) || 20,
      cellSensitivity: parseFloat(dom.cellSensRange.value),
      splitSensitivity: parseFloat(dom.splitSensRange.value),
      positivityMetric: dom.posMetricSelect.value,
      positivityThreshold: parseFloat(dom.posThresholdRange.value),
      minCellAreaPx: Math.max(10, parseInt(dom.minAreaInput.value, 10) || 38),
      maxCellAreaPx: Math.max(200, parseInt(dom.maxAreaInput.value, 10) || 12000),
      pixelBlueFloor: Math.max(0.02, parseFloat(dom.pixelBlueFloorInput.value) || 0.14),
      umPerPixel: Math.max(0, parseFloat(dom.umPerPxInput.value) || 0),
      flatFieldCheck: undefined,
      flatFieldCorrection: dom.flatFieldCheck.checked,
      excludeBorderCells: dom.excludeBorderCheck.checked,
    };
  }

  // ---------- Importing User Files ----------
  async function handleFilesImported(fileList) {
    const rawFiles = Array.from(fileList || []).filter((f) => /\.(tif|tiff|png|jpe?g|bmp|webp)$/i.test(f.name));
    if (!rawFiles.length) {
      showToast('No supported image files found (TIFF, PNG, JPG, BMP, WebP).');
      return;
    }

    const mapping = PlateFormat.mapFilesToPlate(rawFiles, state.plateFormat);
    if (mapping.autoSwitchedTo384) {
      setPlateFormat(384, true);
      showToast('Auto-detected 384-well coordinates in filenames — switched to 384-Well layout.');
    }

    // If user dropped 1+ images whose filenames have no well ID (e.g. "microscope_capture.jpg"),
    // place them cleanly into sequential open wells starting at A01 so immediate analysis works!
    const allIds = PlateFormat.getAllWellIds(state.plateFormat);
    let fallbackCursor = 0;
    const autoAssignedNotes = [];

    for (const [wellId, fovArr] of mapping.fieldsByWell.entries()) {
      state.wellImages.set(
        wellId,
        fovArr.map((item, idx) => ({
          name: item.file.name,
          file: item.file,
          field: item.field ?? idx,
        }))
      );
      state.wellFovResults.delete(wellId);
      state.wellSummaries.delete(wellId);
    }

    state.unmatchedFiles = [];
    for (const file of mapping.unmatched) {
      while (fallbackCursor < allIds.length && state.wellImages.has(allIds[fallbackCursor])) {
        fallbackCursor++;
      }
      if (fallbackCursor < allIds.length) {
        const assignedWell = allIds[fallbackCursor++];
        state.wellImages.set(assignedWell, [{ name: file.name, file, field: 0 }]);
        state.wellFovResults.delete(assignedWell);
        state.wellSummaries.delete(assignedWell);
        autoAssignedNotes.push(`${file.name} → ${assignedWell}`);
      } else {
        state.unmatchedFiles.push(file);
      }
    }

    updateLoadStatus(autoAssignedNotes);
    refreshWellSelectors();

    // Pick first newly imported well as active & analyze it immediately!
    const firstWell = mapping.fieldsByWell.keys().next().value || (autoAssignedNotes.length ? autoAssignedNotes[0].split('→ ')[1] : null);
    if (firstWell) {
      state.activeWellId = firstWell;
      state.activeFovIdx = 0;
      state.selectedCellId = null;
      refreshWellSelectors();
      if (state.wellImages.size <= 4) {
        await analyzeAllLoadedWells();
      } else {
        await analyzeSingleWell(firstWell);
        fitCanvasToViewport();
        renderAllViews();
        showToast(`Loaded ${state.wellImages.size} wells. Analyzed ${firstWell} — click "Analyze All Loaded Wells" to batch process the plate.`);
      }
    }
  }

  function updateLoadStatus(autoAssignedNotes) {
    const nWells = state.wellImages.size;
    const nAnalyzed = state.wellSummaries.size;
    let totalFovs = 0;
    let multiFovWells = 0;
    for (const arr of state.wellImages.values()) {
      totalFovs += arr.length;
      if (arr.length > 1) multiFovWells++;
    }

    if (nWells === 0) {
      dom.loadStatusBox.innerHTML =
        'No images loaded yet. Drop an example image (e.g. <span class="mono">C2.jpg</span>) or click <strong>Demo 96-Well</strong> / <strong>Demo 384-Well</strong>.';
    } else {
      dom.loadStatusBox.innerHTML =
        `<strong>${nWells}</strong> well${nWells === 1 ? '' : 's'} loaded (${totalFovs} image${totalFovs === 1 ? '' : 's'}${multiFovWells ? `, ${multiFovWells} multi-FOV` : ''}) · <strong>${nAnalyzed}</strong> analyzed.`;
    }

    if (autoAssignedNotes && autoAssignedNotes.length) {
      dom.unmatchedBox.classList.remove('hidden');
      const preview = autoAssignedNotes.slice(0, 3).join(', ') + (autoAssignedNotes.length > 3 ? ` (+${autoAssignedNotes.length - 3} more)` : '');
      dom.unmatchedBox.textContent = `Auto-placed non-well filenames: ${preview}`;
    } else {
      dom.unmatchedBox.classList.add('hidden');
    }

    const hasWells = nWells > 0;
    const hasResults = nAnalyzed > 0;
    dom.btnReanalyzeWell.disabled = !hasWells || !state.activeWellId;
    dom.btnAnalyzeAll.disabled = !hasWells;
    dom.btnAnalyzeAll.textContent = hasWells ? `Analyze All Loaded Wells (${nWells})` : 'Analyze All Loaded Wells';
    dom.btnExportXlsxTop.disabled = !hasResults;
    dom.btnExportXlsxData.disabled = !hasResults;
    dom.btnExportWellCsv.disabled = !hasResults;
    dom.btnExportCellCsv.disabled = !hasResults;
    dom.btnSaveSession.disabled = !hasResults;
    dom.btnExportOverlayPng.disabled = !hasResults;
  }

  // ---------- Core Analysis Execution ----------
  async function analyzeSingleWell(wellId) {
    const entries = state.wellImages.get(wellId);
    if (!entries || !entries.length) return null;
    readSettingsFromControls();

    const fovResults = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = await ensureFovDecoded(entries[i]);
      const res = CellAnalyzer.analyzeImage(entry.rgba, entry.width, entry.height, state.settings);
      res.filename = entry.name;
      res.fovIndex = i;
      fovResults.push(res);
    }

    state.wellFovResults.set(wellId, fovResults);
    const pooled = CellAnalyzer.poolFovResults(fovResults, state.settings);
    state.wellSummaries.set(wellId, pooled);
    updateLoadStatus();
    return pooled;
  }

  async function analyzeAllLoadedWells() {
    if (state.isAnalyzing || state.wellImages.size === 0) return;
    state.isAnalyzing = true;
    readSettingsFromControls();

    const wellIds = Array.from(state.wellImages.keys()).sort();
    dom.batchProgressWrap.classList.remove('hidden');
    dom.btnAnalyzeAll.disabled = true;
    dom.btnReanalyzeWell.disabled = true;

    try {
      for (let i = 0; i < wellIds.length; i++) {
        const wid = wellIds[i];
        dom.batchProgressFill.style.width = `${Math.round(((i + 0.5) / wellIds.length) * 100)}%`;
        dom.batchProgressLabel.textContent = `Analyzing ${wid} (${i + 1} / ${wellIds.length})…`;
        await nextTick();
        await analyzeSingleWell(wid);
      }
      dom.batchProgressFill.style.width = '100%';
      dom.batchProgressLabel.textContent = `Completed ${wellIds.length} well${wellIds.length === 1 ? '' : 's'}`;
      if (!state.activeWellId || !state.wellFovResults.has(state.activeWellId)) {
        state.activeWellId = wellIds[0];
        state.activeFovIdx = 0;
      }
      refreshWellSelectors();
      fitCanvasToViewport();
      renderAllViews();
      showToast(`Analyzed ${wellIds.length} well${wellIds.length === 1 ? '' : 's'} at single-cell resolution.`);
    } finally {
      state.isAnalyzing = false;
      updateLoadStatus();
      setTimeout(() => dom.batchProgressWrap.classList.add('hidden'), 1200);
    }
  }

  /**
   * Instant live threshold reclassification across all analyzed wells without re-segmenting!
   */
  function applyLiveReclassification() {
    readSettingsFromControls();
    for (const [wellId, fovResults] of state.wellFovResults.entries()) {
      const updated = fovResults.map((r) => CellAnalyzer.reclassifyResult(r, state.settings));
      state.wellFovResults.set(wellId, updated);
      state.wellSummaries.set(wellId, CellAnalyzer.poolFovResults(updated, state.settings));
    }
    renderAllViews();
  }

  // ---------- Demo Loaders (96-Well & 384-Well) ----------
  async function loadDemoPlate(format) {
    if (state.isAnalyzing) return;
    state.isAnalyzing = true;
    clearAllData(true);

    const spec = format === 384 ? DemoGenerator.buildDemo384WellSpec() : DemoGenerator.buildDemo96WellSpec();
    setPlateFormat(spec.format, true);

    dom.batchProgressWrap.classList.remove('hidden');
    try {
      for (let i = 0; i < spec.wells.length; i++) {
        const w = spec.wells[i];
        dom.batchProgressFill.style.width = `${Math.round(((i + 0.5) / spec.wells.length) * 100)}%`;
        dom.batchProgressLabel.textContent = `Generating & analyzing ${w.wellId} (${i + 1}/${spec.wells.length})…`;
        if (i % 3 === 0) await nextTick();

        const synth = DemoGenerator.generateSyntheticField(w.genOpts);
        state.wellImages.set(w.wellId, [
          {
            name: w.filename,
            width: synth.width,
            height: synth.height,
            rgba: synth.rgba,
            field: 0,
          },
        ]);

        if (state.plateMap.wells[w.wellId]) {
          state.plateMap.wells[w.wellId].group = w.group;
          state.plateMap.wells[w.wellId].role = w.role;
          state.plateMap.wells[w.wellId].dose = w.dose;
          state.plateMap.wells[w.wellId].doseUnit = w.doseUnit;
        }

        const res = CellAnalyzer.analyzeImage(synth.rgba, synth.width, synth.height, state.settings);
        res.filename = w.filename;
        res.fovIndex = 0;
        state.wellFovResults.set(w.wellId, [res]);
        state.wellSummaries.set(w.wellId, CellAnalyzer.poolFovResults([res], state.settings));
      }

      state.activeWellId = spec.defaultWellId;
      state.activeFovIdx = 0;
      state.selectedCellId = null;
      refreshWellSelectors();
      fitCanvasToViewport();
      renderAllViews();
      showToast(`Loaded ${spec.title} (${spec.wells.length} analyzed wells).`, 4200);
    } finally {
      state.isAnalyzing = false;
      updateLoadStatus();
      setTimeout(() => dom.batchProgressWrap.classList.add('hidden'), 900);
    }
  }

  function clearAllData(silent) {
    state.wellImages.clear();
    state.wellFovResults.clear();
    state.wellSummaries.clear();
    state.unmatchedFiles = [];
    state.plateMap = PlateFormat.createPlateMap(state.plateFormat);
    state.activeWellId = null;
    state.activeFovIdx = 0;
    state.selectedCellId = null;
    state.selectedWells.clear();
    refreshWellSelectors();
    updateLoadStatus();
    renderAllViews();
    if (!silent) showToast('Cleared plate data.');
  }

  // ---------- Active Well & Result Helpers ----------
  function getActiveFovResult() {
    if (!state.activeWellId) return null;
    const arr = state.wellFovResults.get(state.activeWellId);
    if (!arr || !arr.length) return null;
    return arr[Math.min(state.activeFovIdx, arr.length - 1)] || null;
  }

  function refreshWellSelectors() {
    const ids = Array.from(state.wellImages.keys()).sort();
    dom.activeWellSelect.innerHTML = '';
    if (!ids.length) {
      dom.activeWellSelect.innerHTML = '<option value="">—</option>';
      dom.activeWellSelect.disabled = true;
      dom.activeFovSelect.classList.add('hidden');
      return;
    }

    dom.activeWellSelect.disabled = false;
    for (const id of ids) {
      const opt = document.createElement('option');
      opt.value = id;
      const meta = state.plateMap.wells[id];
      const grp = meta && meta.group ? ` · ${meta.group}` : '';
      const sum = state.wellSummaries.get(id);
      const pct = sum ? ` (${sum.pctPositive.toFixed(0)}%)` : '';
      opt.textContent = `${id}${pct}${grp}`;
      dom.activeWellSelect.appendChild(opt);
    }
    if (!state.activeWellId || !state.wellImages.has(state.activeWellId)) {
      state.activeWellId = ids[0];
    }
    dom.activeWellSelect.value = state.activeWellId;

    const fovs = state.wellImages.get(state.activeWellId) || [];
    if (fovs.length > 1) {
      dom.activeFovSelect.classList.remove('hidden');
      dom.activeFovSelect.innerHTML = fovs
        .map((f, idx) => `<option value="${idx}">FOV ${idx + 1}</option>`)
        .join('');
      state.activeFovIdx = Math.min(state.activeFovIdx, fovs.length - 1);
      dom.activeFovSelect.value = String(state.activeFovIdx);
    } else {
      dom.activeFovSelect.classList.add('hidden');
      state.activeFovIdx = 0;
    }
  }

  function buildWellRows() {
    const ids = Array.from(state.wellSummaries.keys()).sort();
    return ids.map((wellId) => {
      const sum = state.wellSummaries.get(wellId);
      const meta = state.plateMap.wells[wellId] || { group: '', role: 'sample', dose: null, doseUnit: 'nM', excluded: false };
      return {
        wellId,
        group: meta.group || '',
        role: meta.role || 'sample',
        dose: meta.dose,
        doseUnit: meta.doseUnit || 'nM',
        excluded: Boolean(meta.excluded),
        ...sum,
      };
    });
  }

  function buildAllSingleCellRows() {
    const out = [];
    const ids = Array.from(state.wellFovResults.keys()).sort();
    for (const wellId of ids) {
      const meta = state.plateMap.wells[wellId] || {};
      if (meta.excluded) continue;
      const fovs = state.wellFovResults.get(wellId) || [];
      fovs.forEach((res, fovIndex) => {
        for (const c of res.cells) {
          if (c.excluded) continue;
          out.push({
            wellId,
            group: meta.group || '',
            fovIndex,
            ...c,
          });
        }
      });
    }
    return out;
  }

  // ---------- Rendering: KPI Strip ----------
  function renderKpis() {
    const sum = state.activeWellId ? state.wellSummaries.get(state.activeWellId) : null;
    if (!sum) {
      dom.kpiTotalCells.textContent = '—';
      dom.kpiConfluency.textContent = 'Confluency: —';
      dom.kpiPctPos.textContent = '—';
      dom.kpiPosNegCount.textContent = 'Pos / Neg: —';
      dom.kpiMeanOD.textContent = '—';
      dom.kpiMeanPosOD.textContent = 'Pos cells: —';
      dom.kpiHScore.textContent = '—';
      dom.kpiGradeMix.textContent = '+ / ++ / +++: —';
      dom.kpiIntOD.textContent = '—';
      dom.kpiTotalIntOD.textContent = 'Well total: —';
      dom.kpiHypertrophy.textContent = '—';
      dom.kpiAreaSub.textContent = 'Pos / Neg area: —';
      return;
    }

    dom.kpiTotalCells.textContent = String(sum.totalCells);
    dom.kpiConfluency.textContent = `Confluency: ${sum.confluencyPct.toFixed(1)}%${sum.fovCount > 1 ? ` · ${sum.fovCount} FOVs` : ''}`;
    dom.kpiPctPos.textContent = `${sum.pctPositive.toFixed(1)}%`;
    dom.kpiPosNegCount.textContent = `Pos ${sum.positiveCells} / Neg ${sum.negativeCells}`;
    dom.kpiMeanOD.textContent = sum.meanBlueIntensityAll.toFixed(3);
    dom.kpiMeanPosOD.textContent = `Pos cells: ${sum.meanBlueIntensityPos.toFixed(3)} OD`;
    dom.kpiHScore.textContent = sum.hScore.toFixed(1);
    dom.kpiGradeMix.textContent = `+ ${sum.gradeCounts.weak} · ++ ${sum.gradeCounts.mod} · +++ ${sum.gradeCounts.strong}`;
    dom.kpiIntOD.textContent = sum.meanIntegratedOD.toFixed(1);
    dom.kpiTotalIntOD.textContent = `Well sum: ${Math.round(sum.totalIntegratedOD).toLocaleString()}`;
    dom.kpiHypertrophy.textContent = `${sum.hypertrophyRatio.toFixed(2)}×`;
    dom.kpiAreaSub.textContent = `${Math.round(sum.meanCellAreaPos)} / ${Math.round(sum.meanCellAreaNeg)} px²`;
  }

  // ---------- Rendering: Microscopy Canvas & Single-Cell Overlay ----------
  function fitCanvasToViewport() {
    const res = getActiveFovResult();
    if (!res) return;
    const rect = dom.canvasViewport.getBoundingClientRect();
    const availW = Math.max(240, rect.width - 16);
    const availH = Math.max(240, rect.height - 16);
    state.zoom = Math.min(availW / res.width, availH / res.height, 2.5);
    state.panX = 0;
    state.panY = 0;
    applyCanvasTransform();
  }

  function applyCanvasTransform() {
    dom.microscopeCanvas.style.transform = `translate(${state.panX.toFixed(1)}px, ${state.panY.toFixed(1)}px) scale(${state.zoom.toFixed(3)})`;
  }

  function buildRenderedImageBuffer(res) {
    const { width, height, rgba, labelMap, xgalOD, cells } = res;
    const out = new Uint8ClampedArray(rgba);
    const mode = state.overlayMode;
    if (mode === 'raw') return out;

    const byId = new Map(cells.map((c) => [c.id, c]));

    if (mode === 'heatmap') {
      // Pure Beer–Lambert X-gal blue chromogen optical density heatmap (dark slate -> cyan -> vivid cerulean -> white)
      for (let i = 0; i < width * height; i++) {
        const v = Math.min(1, xgalOD[i] / 1.15);
        const p = i * 4;
        if (v < 0.04) {
          out[p] = 14;
          out[p + 1] = 22;
          out[p + 2] = 36;
        } else if (v < 0.45) {
          const t = (v - 0.04) / 0.41;
          out[p] = Math.round(14 + t * 8);
          out[p + 1] = Math.round(40 + t * 145);
          out[p + 2] = Math.round(90 + t * 135);
        } else {
          const t = (v - 0.45) / 0.55;
          out[p] = Math.round(22 + t * 220);
          out[p + 1] = Math.round(185 + t * 65);
          out[p + 2] = Math.round(225 + t * 30);
        }
        out[p + 3] = 255;
      }
      return out;
    }

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const id = labelMap[i];
        if (!id) continue;
        const c = byId.get(id);
        if (!c) continue;

        const isSel = c.id === state.selectedCellId;
        const isEdge =
          x === 0 ||
          y === 0 ||
          x === width - 1 ||
          y === height - 1 ||
          labelMap[i - 1] !== id ||
          labelMap[i + 1] !== id ||
          labelMap[i - width] !== id ||
          labelMap[i + width] !== id;

        const col = c.excluded
          ? [148, 163, 184]
          : mode === 'bicolor'
            ? c.isPositive
              ? [239, 68, 68]
              : [34, 197, 94]
            : GRADE_COLORS_RGB[c.grade] || GRADE_COLORS_RGB[0];

        const p = i * 4;
        if (mode === 'mask') {
          const alpha = isSel ? 0.55 : c.excluded ? 0.25 : 0.34;
          out[p] = Math.round(out[p] * (1 - alpha) + col[0] * alpha);
          out[p + 1] = Math.round(out[p + 1] * (1 - alpha) + col[1] * alpha);
          out[p + 2] = Math.round(out[p + 2] * (1 - alpha) + col[2] * alpha);
          if (isEdge) {
            out[p] = isSel ? 255 : col[0];
            out[p + 1] = isSel ? 255 : col[1];
            out[p + 2] = isSel ? 255 : col[2];
          }
        } else if (isEdge) {
          out[p] = isSel ? 255 : col[0];
          out[p + 1] = isSel ? 255 : col[1];
          out[p + 2] = isSel ? 255 : col[2];
        } else if (isSel) {
          out[p] = Math.round(out[p] * 0.65 + 255 * 0.35);
          out[p + 1] = Math.round(out[p + 1] * 0.65 + 255 * 0.35);
          out[p + 2] = Math.round(out[p + 2] * 0.65 + 80 * 0.35);
        }
      }
    }

    return out;
  }

  function renderMicroscopeCanvas() {
    const res = getActiveFovResult();
    if (!res) {
      dom.canvasEmptyState.classList.remove('hidden');
      dom.gradeLegend.classList.add('hidden');
      const ctx = dom.microscopeCanvas.getContext('2d');
      ctx.clearRect(0, 0, dom.microscopeCanvas.width, dom.microscopeCanvas.height);
      renderCellInspector();
      return;
    }

    dom.canvasEmptyState.classList.add('hidden');
    dom.gradeLegend.classList.toggle('hidden', state.overlayMode === 'raw' || state.overlayMode === 'heatmap');

    const canvas = dom.microscopeCanvas;
    if (canvas.width !== res.width || canvas.height !== res.height) {
      canvas.width = res.width;
      canvas.height = res.height;
    }
    const ctx = canvas.getContext('2d');
    const pixels = buildRenderedImageBuffer(res);
    ctx.putImageData(new ImageData(pixels, res.width, res.height), 0, 0);

    // Highlight selected cell with crisp crosshair ring
    if (state.selectedCellId != null) {
      const sel = res.cells.find((c) => c.id === state.selectedCellId);
      if (sel) {
        ctx.save();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sel.centroidX, sel.centroidY, Math.max(8, sel.equivDiameterPx * 0.62), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    applyCanvasTransform();
    renderCellInspector();
  }

  function renderCellInspector() {
    const res = getActiveFovResult();
    const sum = state.activeWellId ? state.wellSummaries.get(state.activeWellId) : null;

    // Update well grade breakdown bars
    if (sum && sum.totalCells > 0) {
      const pcts = [
        (100 * sum.gradeCounts.neg) / sum.totalCells,
        (100 * sum.gradeCounts.weak) / sum.totalCells,
        (100 * sum.gradeCounts.mod) / sum.totalCells,
        (100 * sum.gradeCounts.strong) / sum.totalCells,
      ];
      [dom.barGrade0, dom.barGrade1, dom.barGrade2, dom.barGrade3].forEach((el, i) => {
        el.style.width = `${pcts[i].toFixed(1)}%`;
      });
      [dom.txtGrade0, dom.txtGrade1, dom.txtGrade2, dom.txtGrade3].forEach((el, i) => {
        el.textContent = `${pcts[i].toFixed(0)}%`;
      });
    } else {
      [dom.barGrade0, dom.barGrade1, dom.barGrade2, dom.barGrade3].forEach((el) => (el.style.width = '0%'));
      [dom.txtGrade0, dom.txtGrade1, dom.txtGrade2, dom.txtGrade3].forEach((el) => (el.textContent = '0%'));
    }

    const cell = res && state.selectedCellId != null ? res.cells.find((c) => c.id === state.selectedCellId) : null;
    if (!cell) {
      dom.inspCellHeading.textContent = 'Click a Cell to Inspect';
      dom.inspGradePill.classList.add('hidden');
      dom.inspMeanOD.textContent = '—';
      dom.inspP90OD.textContent = '—';
      dom.inspIntOD.textContent = '—';
      dom.inspBluePct.textContent = '—';
      dom.inspArea.textContent = '—';
      dom.inspDiam.textContent = '—';
      dom.inspCirc.textContent = '—';
      dom.inspRGB.textContent = '—';
      dom.btnToggleCellExclude.disabled = true;
      dom.btnToggleCellExclude.textContent = 'Exclude Selected Cell (QC)';
      return;
    }

    dom.inspCellHeading.textContent = `Cell #${cell.id}${cell.excluded ? ' (Excluded)' : ''}`;
    dom.inspGradePill.classList.remove('hidden');
    dom.inspGradePill.textContent = GRADE_NAMES[cell.grade];
    dom.inspGradePill.style.background = cell.excluded ? '#64748b' : GRADE_COLORS_HEX[cell.grade];

    dom.inspMeanOD.textContent = `${cell.meanXgalOD.toFixed(3)} OD`;
    dom.inspP90OD.textContent = `${cell.p90XgalOD.toFixed(3)} OD`;
    dom.inspIntOD.textContent = cell.integratedXgalOD.toFixed(1);
    dom.inspBluePct.textContent = `${cell.blueAreaPct.toFixed(1)}%`;
    dom.inspArea.textContent = cell.areaUm2 != null ? `${cell.areaUm2.toFixed(1)} µm²` : `${cell.areaPx} px²`;
    dom.inspDiam.textContent = `${cell.equivDiameterPx.toFixed(1)} px`;
    dom.inspCirc.textContent = cell.circularity.toFixed(2);
    dom.inspRGB.textContent = `${cell.meanR}, ${cell.meanG}, ${cell.meanB}`;
    dom.btnToggleCellExclude.disabled = false;
    dom.btnToggleCellExclude.textContent = cell.excluded ? 'Restore Cell to Well Stats' : 'Exclude Selected Cell (QC)';
  }

  function renderSingleCellCharts() {
    const res = getActiveFovResult();
    const cells = res ? res.cells : [];
    dom.histSubtitle.textContent = state.activeWellId && res ? `${state.activeWellId} · n=${res.summary.totalCells} cells` : '';

    dom.cellHistogramContainer.innerHTML = Charts.renderCellHistogram(cells, state.settings);
    dom.cellScatterContainer.innerHTML = Charts.renderAreaVsIntensityScatter(cells, state.settings, state.selectedCellId);

    // Wire interactive scatter dot click -> highlight exact cell on microscopy canvas!
    dom.cellScatterContainer.querySelectorAll('.scatter-cell-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const cid = parseInt(dot.getAttribute('data-cell-id'), 10);
        if (!Number.isNaN(cid)) {
          state.selectedCellId = cid;
          renderMicroscopeCanvas();
          renderSingleCellCharts();
        }
      });
    });
  }

  // ---------- Rendering: 96 / 384-Well Plate Heatmap ----------
  function heatmapColor(val, minV, maxV) {
    const t = Math.max(0, Math.min(1, (val - minV) / Math.max(1e-6, maxV - minV)));
    // Soft ice-white -> sky -> cerulean -> deep X-gal indigo
    const stops = [
      [239, 246, 255],
      [125, 211, 252],
      [2, 132, 199],
      [30, 58, 138],
    ];
    const pos = t * (stops.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(stops.length - 1, lo + 1);
    const f = pos - lo;
    const r = Math.round(stops[lo][0] * (1 - f) + stops[hi][0] * f);
    const g = Math.round(stops[lo][1] * (1 - f) + stops[hi][1] * f);
    const b = Math.round(stops[lo][2] * (1 - f) + stops[hi][2] * f);
    const textDark = t < 0.56;
    return { bg: `rgb(${r},${g},${b})`, fg: textDark ? '#0f172a' : '#ffffff' };
  }

  function renderPlateHeatmap() {
    const spec = PlateFormat.getFormatSpec(state.plateFormat);
    const grid = dom.plateGridContainer;
    grid.className = `plate-grid ${spec.id === 384 ? 'plate-384' : ''}`;
    grid.style.gridTemplateColumns = `26px repeat(${spec.numCols}, minmax(0, 1fr))`;

    const metric = state.plateMetric;
    const vals = [];
    for (const [wid, sum] of state.wellSummaries.entries()) {
      const meta = state.plateMap.wells[wid];
      if (!meta || meta.excluded) continue;
      const v = sum[metric];
      if (Number.isFinite(v)) vals.push(v);
    }

    const minV = metric === 'pctPositive' || metric === 'hScore' ? 0 : vals.length ? Math.min(...vals) : 0;
    const maxV =
      metric === 'pctPositive'
        ? 100
        : metric === 'hScore'
          ? 300
          : vals.length
            ? Math.max(...vals, minV + 0.1)
            : 1;

    dom.heatmapMinLabel.textContent = metric === 'pctPositive' ? '0%' : fmt(minV, metric === 'totalCells' ? 0 : 2);
    dom.heatmapMaxLabel.textContent = metric === 'pctPositive' ? '100%' : fmt(maxV, metric === 'totalCells' ? 0 : 2);
    dom.plateCoverageNote.textContent = `${state.wellSummaries.size} / ${spec.id} wells analyzed`;
    dom.selectedWellCount.textContent = String(state.selectedWells.size);

    const allGroups = Array.from(
      new Set(
        Object.values(state.plateMap.wells)
          .map((w) => w.group)
          .filter(Boolean)
      )
    );

    const frag = document.createDocumentFragment();
    const corner = document.createElement('div');
    corner.className = 'plate-hdr';
    corner.textContent = spec.id;
    frag.appendChild(corner);

    for (const col of spec.cols) {
      const hdr = document.createElement('div');
      hdr.className = 'plate-hdr';
      hdr.textContent = String(col).padStart(2, '0');
      frag.appendChild(hdr);
    }

    for (let r = 0; r < spec.numRows; r++) {
      const rowChar = spec.rows[r];
      const rh = document.createElement('div');
      rh.className = 'plate-hdr';
      rh.textContent = rowChar;
      frag.appendChild(rh);

      for (let c = 0; c < spec.numCols; c++) {
        const wellId = `${rowChar}${String(spec.cols[c]).padStart(2, '0')}`;
        const meta = state.plateMap.wells[wellId] || {};
        const sum = state.wellSummaries.get(wellId);
        const hasImg = state.wellImages.has(wellId);

        const cell = document.createElement('div');
        cell.className = 'well-cell';
        cell.dataset.wellId = wellId;
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        if (hasImg) cell.classList.add('has-image');
        if (state.activeWellId === wellId) cell.classList.add('active-well');
        if (state.selectedWells.has(wellId)) cell.classList.add('selected');
        if (meta.excluded) cell.classList.add('excluded');

        let valStr = '';
        if (sum) {
          const v = sum[metric];
          const hc = heatmapColor(v, minV, maxV);
          cell.style.background = hc.bg;
          cell.style.color = hc.fg;
          if (metric === 'pctPositive') valStr = `${Math.round(v)}%`;
          else if (metric === 'totalCells' || metric === 'hScore' || metric === 'meanIntegratedOD') valStr = `${Math.round(v)}`;
          else valStr = v.toFixed(2);
        } else if (hasImg) {
          valStr = '…';
        }

        const roleTag = meta.role === 'neg_ctrl' ? ' [Neg Ctrl]' : meta.role === 'pos_ctrl' ? ' [Pos Ctrl]' : meta.role === 'blank' ? ' [Blank]' : '';
        const grpInfo = meta.group ? ` · ${meta.group}` : '';
        const doseInfo = meta.dose != null ? ` (${meta.dose} ${meta.doseUnit || ''})` : '';
        const sumInfo = sum
          ? `\nCells: ${sum.totalCells} · SA-β-gal+: ${sum.pctPositive.toFixed(1)}% · Mean Blue OD: ${sum.meanBlueIntensityAll.toFixed(3)} · H-Score: ${sum.hScore.toFixed(1)}`
          : hasImg
            ? '\nImage loaded (not yet analyzed)'
            : '\nEmpty well';
        cell.title = `${wellId}${roleTag}${grpInfo}${doseInfo}${sumInfo}`;

        const idEl = document.createElement('div');
        idEl.className = 'well-id-lbl';
        idEl.textContent = wellId;
        cell.appendChild(idEl);

        if (valStr) {
          const valEl = document.createElement('div');
          valEl.className = 'well-val-lbl';
          valEl.textContent = valStr;
          cell.appendChild(valEl);
        }

        if (meta.group || meta.role === 'neg_ctrl' || meta.role === 'pos_ctrl') {
          const dot = document.createElement('span');
          dot.className = 'well-grp-dot';
          dot.style.background =
            meta.role === 'neg_ctrl'
              ? '#16a34a'
              : meta.role === 'pos_ctrl'
                ? '#dc2626'
                : PlateFormat.getGroupColor(meta.group, allGroups);
          cell.appendChild(dot);
        }

        frag.appendChild(cell);
      }
    }

    grid.innerHTML = '';
    grid.appendChild(frag);
  }

  // ---------- Rendering: Group Stats, Z'-Factor & 4PL Curve ----------
  function computeCurrentAnalytics() {
    const wellRows = buildWellRows();
    const metric = state.statsMetric;
    const metricLabel = METRIC_LABELS[metric] || metric;
    const groupSummary = StatsEngine.computeGroupSummaries(wellRows, metric, state.statsControlGroup);

    const posVals = wellRows.filter((w) => !w.excluded && w.role === 'pos_ctrl').map((w) => w[metric]);
    const negVals = wellRows.filter((w) => !w.excluded && w.role === 'neg_ctrl').map((w) => w[metric]);
    const plateQC = StatsEngine.computePlateQC(posVals, negVals);

    const dosedRows = wellRows.filter((w) => !w.excluded && w.role !== 'blank' && Number.isFinite(w.dose) && w.dose > 0);
    const doseUnit = dosedRows.length ? dosedRows[0].doseUnit || 'nM' : 'nM';
    const doseFit = StatsEngine.fit4PL(dosedRows.map((w) => ({ dose: w.dose, y: w[metric] })));

    return { wellRows, metric, metricLabel, groupSummary, plateQC, doseFit, doseUnit };
  }

  function renderStatsTab() {
    const { metricLabel, groupSummary, plateQC, doseFit, doseUnit } = computeCurrentAnalytics();

    // Update control dropdown options while preserving current choice
    const prevCtrl = state.statsControlGroup;
    dom.statsControlSelect.innerHTML = '<option value="">Auto Control</option>';
    for (const g of groupSummary.groups) {
      const opt = document.createElement('option');
      opt.value = g.group;
      opt.textContent = `Ctrl: ${g.group}`;
      dom.statsControlSelect.appendChild(opt);
    }
    if (prevCtrl && groupSummary.groups.some((g) => g.group === prevCtrl)) {
      dom.statsControlSelect.value = prevCtrl;
    }

    // HTS QC tiles
    if (plateQC.valid) {
      dom.qcZPrime.textContent = plateQC.zPrime.toFixed(3);
      dom.qcZPrime.style.color = plateQC.zPrime >= 0.5 ? '#15803d' : plateQC.zPrime >= 0.2 ? '#b45309' : '#dc2626';
      dom.qcZPrimeSub.textContent = plateQC.qualityLabel;
      dom.qcSBRatio.textContent = Number.isFinite(plateQC.sbRatio) ? `${plateQC.sbRatio.toFixed(2)}×` : '—';
      dom.qcSBSub.textContent = `Pos ${fmt(plateQC.pos.mean, 1)} / Neg ${fmt(plateQC.neg.mean, 1)}`;
      dom.qcSSMD.textContent = Number.isFinite(plateQC.ssmd) ? plateQC.ssmd.toFixed(2) : '—';
    } else {
      dom.qcZPrime.textContent = '—';
      dom.qcZPrime.style.color = '';
      dom.qcZPrimeSub.textContent = 'Assign ≥2 Pos & ≥2 Neg Ctrls';
      dom.qcSBRatio.textContent = '—';
      dom.qcSBSub.textContent = 'Pos Ctrl / Neg Ctrl';
      dom.qcSSMD.textContent = '—';
    }

    if (doseFit.valid) {
      const ecStr = doseFit.ec50 >= 100 ? doseFit.ec50.toFixed(1) : doseFit.ec50 >= 1 ? doseFit.ec50.toFixed(2) : doseFit.ec50.toPrecision(3);
      dom.qcEC50.textContent = `${ecStr} ${doseUnit}`;
      dom.qcEC50Sub.textContent = `${doseFit.direction} · R² = ${doseFit.rSquared.toFixed(3)} · Hill ${doseFit.hill.toFixed(2)}`;
    } else {
      dom.qcEC50.textContent = '—';
      dom.qcEC50Sub.textContent = 'Assign ≥ 4 positive doses';
    }

    dom.groupBarContainer.innerHTML = Charts.renderGroupComparisonChart(groupSummary, metricLabel, {
      palette: PlateFormat.GROUP_PALETTE,
    });
    dom.doseCurveContainer.innerHTML = Charts.renderDoseResponseChart(
      doseFit,
      metricLabel,
      doseUnit,
      StatsEngine.eval4PL
    );

    if (!groupSummary.groups.length) {
      dom.groupStatsTbody.innerHTML = '<tr><td colspan="11" style="text-align:center;color:#64748b;padding:18px;">Analyze wells to populate group summary statistics.</td></tr>';
      return;
    }

    dom.groupStatsTbody.innerHTML = groupSummary.groups
      .map(
        (g) => `
      <tr>
        <td><strong>${esc(g.group)}</strong></td>
        <td>${esc(g.role)}</td>
        <td class="mono">${g.dose != null ? `${g.dose} ${esc(g.doseUnit || '')}` : '—'}</td>
        <td class="mono">${g.n}</td>
        <td class="mono"><strong>${fmt(g.mean, 3)}</strong></td>
        <td class="mono">${fmt(g.sd, 3)}</td>
        <td class="mono">${fmt(g.sem, 3)}</td>
        <td class="mono">${Number.isFinite(g.cv) ? g.cv.toFixed(1) + '%' : '—'}</td>
        <td class="mono">${fmt(g.median, 3)}</td>
        <td class="mono">${g.isControl ? 'Reference' : Number.isFinite(g.pValue) ? (g.pValue < 0.0001 ? '<0.0001' : g.pValue.toFixed(4)) : '—'}</td>
        <td><span class="badge ${g.isControl ? 'badge-info' : g.stars === 'ns' || g.stars === '—' ? 'badge-warn' : 'badge-ok'}">${esc(g.stars)}</span></td>
      </tr>`
      )
      .join('');
  }

  // ---------- Rendering: Data Tables ----------
  function renderDataTables() {
    const rows = buildWellRows();
    if (!rows.length) {
      dom.wellSummaryTbody.innerHTML = '<tr><td colspan="15" style="text-align:center;color:#64748b;padding:18px;">No analyzed wells yet.</td></tr>';
    } else {
      dom.wellSummaryTbody.innerHTML = rows
        .map((w) => {
          const qcClass = w.excluded || w.qcFlag === 'No Cells' ? 'badge-danger' : w.qcFlag === 'OK' ? 'badge-ok' : 'badge-warn';
          return `
          <tr class="${w.wellId === state.activeWellId ? 'row-active' : ''}" data-well-row="${w.wellId}" style="cursor:pointer;">
            <td class="mono"><strong>${w.wellId}</strong></td>
            <td>${esc(w.group || '—')}</td>
            <td>${esc(w.role)}</td>
            <td class="mono">${w.dose != null ? `${w.dose} ${esc(w.doseUnit || '')}` : '—'}</td>
            <td class="mono">${w.fovCount || 1}</td>
            <td class="mono">${w.totalCells}</td>
            <td class="mono">${w.positiveCells}</td>
            <td class="mono"><strong>${w.pctPositive.toFixed(1)}%</strong></td>
            <td class="mono">${w.hScore.toFixed(1)}</td>
            <td class="mono">${w.meanBlueIntensityAll.toFixed(3)}</td>
            <td class="mono">${w.meanBlueIntensityPos.toFixed(3)}</td>
            <td class="mono">${w.meanIntegratedOD.toFixed(1)}</td>
            <td class="mono">${Math.round(w.meanCellAreaPos)} / ${Math.round(w.meanCellAreaNeg)}</td>
            <td class="mono">${w.hypertrophyRatio.toFixed(2)}×</td>
            <td><span class="badge ${qcClass}">${w.excluded ? 'Excluded' : esc(w.qcFlag)}</span></td>
          </tr>`;
        })
        .join('');

      dom.wellSummaryTbody.querySelectorAll('tr[data-well-row]').forEach((tr) => {
        tr.addEventListener('click', () => {
          state.activeWellId = tr.getAttribute('data-well-row');
          state.activeFovIdx = 0;
          state.selectedCellId = null;
          refreshWellSelectors();
          switchTab('microscope');
          fitCanvasToViewport();
          renderAllViews();
        });
      });
    }

    const res = getActiveFovResult();
    if (!res) {
      dom.singleCellTableHeading.textContent = 'Single-Cell Measurements (Active Well)';
      dom.singleCellTableCount.textContent = '0 cells';
      dom.singleCellTbody.innerHTML = '<tr><td colspan="11" style="text-align:center;color:#64748b;padding:18px;">Select an analyzed well to inspect single cells.</td></tr>';
      return;
    }

    dom.singleCellTableHeading.textContent = `Single-Cell Measurements — Well ${state.activeWellId}`;
    dom.singleCellTableCount.textContent = `${res.summary.totalCells} active / ${res.cells.length} total`;
    const sorted = [...res.cells].sort((a, b) => b.meanXgalOD - a.meanXgalOD);
    dom.singleCellTbody.innerHTML = sorted
      .slice(0, 500)
      .map(
        (c) => `
      <tr class="${c.id === state.selectedCellId ? 'row-active' : ''}" data-cell-row="${c.id}" style="cursor:pointer;">
        <td class="mono">#${c.id}</td>
        <td><span class="grade-pill" style="background:${c.excluded ? '#64748b' : GRADE_COLORS_HEX[c.grade]}">${GRADE_NAMES[c.grade]}</span></td>
        <td class="mono"><strong>${c.meanXgalOD.toFixed(3)}</strong></td>
        <td class="mono">${c.medianXgalOD.toFixed(3)}</td>
        <td class="mono">${c.p90XgalOD.toFixed(3)}</td>
        <td class="mono">${c.integratedXgalOD.toFixed(1)}</td>
        <td class="mono">${c.blueAreaPct.toFixed(1)}%</td>
        <td class="mono">${c.areaPx}</td>
        <td class="mono">${c.equivDiameterPx.toFixed(1)}</td>
        <td class="mono">${c.circularity.toFixed(2)}</td>
        <td>${c.excluded ? '<span class="badge badge-danger">Excluded</span>' : c.isPositive ? '<span class="badge badge-info">SA-β-gal+</span>' : '<span class="badge badge-ok">Neg</span>'}</td>
      </tr>`
      )
      .join('');

    dom.singleCellTbody.querySelectorAll('tr[data-cell-row]').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.selectedCellId = parseInt(tr.getAttribute('data-cell-row'), 10);
        switchTab('microscope');
        renderMicroscopeCanvas();
        renderSingleCellCharts();
      });
    });
  }

  function renderAllViews() {
    renderKpis();
    renderMicroscopeCanvas();
    renderSingleCellCharts();
    renderPlateHeatmap();
    renderStatsTab();
    renderDataTables();
  }

  // ---------- Tab Navigation ----------
  function switchTab(tab) {
    state.activeTab = tab;
    const map = [
      ['microscope', dom.tabMicroscope, dom.viewMicroscope],
      ['plate', dom.tabPlate, dom.viewPlate],
      ['stats', dom.tabStats, dom.viewStats],
      ['data', dom.tabData, dom.viewData],
    ];
    for (const [key, btn, sec] of map) {
      const on = key === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      sec.classList.toggle('hidden', !on);
    }
    if (tab === 'microscope') fitCanvasToViewport();
  }

  // ---------- Download Helpers ----------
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

  function exportXlsx() {
    const analytics = computeCurrentAnalytics();
    const singleCellRows = buildAllSingleCellRows();
    const bytes = Exporter.generateXlsx({
      plateFormat: state.plateFormat,
      wellRows: analytics.wellRows,
      activeMetricLabel: analytics.metricLabel,
      groupSummary: analytics.groupSummary,
      plateQC: analytics.plateQC,
      doseFit: analytics.doseFit,
      doseUnit: analytics.doseUnit,
      singleCellRows,
    });
    triggerDownload(
      new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      `SeneQuant_${state.plateFormat}well_SA_bGal_Report.xlsx`
    );
    showToast('Exported 4-sheet Excel workbook (.xlsx).');
  }

  function exportWellCsv() {
    const csv = Exporter.generateWellCsv(buildWellRows());
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `SeneQuant_${state.plateFormat}well_WellSummary.csv`);
    showToast('Exported Well Summary CSV.');
  }

  function exportSingleCellCsv() {
    const csv = Exporter.generateSingleCellCsv(buildAllSingleCellRows());
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `SeneQuant_${state.plateFormat}well_SingleCells.csv`);
    showToast('Exported Single-Cell CSV.');
  }

  function exportOverlayPng() {
    const res = getActiveFovResult();
    if (!res) return;
    dom.microscopeCanvas.toBlob((blob) => {
      if (blob) {
        triggerDownload(blob, `SeneQuant_${state.activeWellId}_${state.overlayMode}.png`);
        showToast(`Saved ${state.activeWellId} overlay PNG.`);
      }
    }, 'image/png');
  }

  function saveSessionJson() {
    const payload = {
      app: 'SeneQuant',
      version: '1.0',
      savedAt: new Date().toISOString(),
      plateFormat: state.plateFormat,
      settings: state.settings,
      plateMap: state.plateMap,
      wellRows: buildWellRows(),
      singleCellRows: buildAllSingleCellRows(),
    };
    triggerDownload(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `SeneQuant_${state.plateFormat}well_Session.json`
    );
    showToast('Saved session (.json) with settings, plate map, and quantified results.');
  }

  async function loadSessionJson(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!data || data.app !== 'SeneQuant') {
        showToast('Unrecognized session JSON file.');
        return;
      }
      clearAllData(true);
      setPlateFormat(data.plateFormat || 96, true);
      state.settings = CellAnalyzer.mergeSettings(data.settings);
      syncControlsFromSettings();
      if (data.plateMap && data.plateMap.wells) {
        state.plateMap = PlateFormat.resizePlateMap(data.plateMap, state.plateFormat);
      }
      for (const w of data.wellRows || []) {
        state.wellSummaries.set(w.wellId, { ...w });
      }
      updateLoadStatus();
      renderAllViews();
      switchTab('plate');
      showToast(`Restored session (${(data.wellRows || []).length} wells). Reload original images to re-inspect microscopy pixels.`);
    } catch (err) {
      showToast(`Failed to load session: ${err.message}`);
    }
  }

  // ---------- Event Wiring ----------
  function wireEvents() {
    // Format switcher
    dom.btnFormat96.addEventListener('click', () => setPlateFormat(96));
    dom.btnFormat384.addEventListener('click', () => setPlateFormat(384));

    // Demo & top exports
    dom.btnDemo96.addEventListener('click', () => loadDemoPlate(96));
    dom.btnDemo384.addEventListener('click', () => loadDemoPlate(384));
    dom.btnExportXlsxTop.addEventListener('click', exportXlsx);
    dom.btnPrintReport.addEventListener('click', () => window.print());

    // File / Folder import
    dom.btnSelectFiles.addEventListener('click', () => dom.fileInputFiles.click());
    dom.btnSelectFolder.addEventListener('click', () => dom.fileInputFolder.click());
    dom.dropZone.addEventListener('click', () => dom.fileInputFiles.click());
    dom.dropZone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        dom.fileInputFiles.click();
      }
    });
    dom.fileInputFiles.addEventListener('change', (e) => {
      handleFilesImported(e.target.files);
      e.target.value = '';
    });
    dom.fileInputFolder.addEventListener('change', (e) => {
      handleFilesImported(e.target.files);
      e.target.value = '';
    });

    ['dragenter', 'dragover'].forEach((ev) => {
      dom.dropZone.addEventListener(ev, (e) => {
        e.preventDefault();
        dom.dropZone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((ev) => {
      dom.dropZone.addEventListener(ev, (e) => {
        e.preventDefault();
        dom.dropZone.classList.remove('drag-over');
      });
    });
    dom.dropZone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files) {
        handleFilesImported(e.dataTransfer.files);
      }
    });

    // Parameter controls
    dom.cellDiameterRange.addEventListener('input', () => {
      dom.cellDiameterVal.textContent = `${dom.cellDiameterRange.value} px`;
    });
    dom.cellSensRange.addEventListener('input', () => {
      dom.cellSensVal.textContent = Number(dom.cellSensRange.value).toFixed(2);
    });
    dom.splitSensRange.addEventListener('input', () => {
      dom.splitSensVal.textContent = Number(dom.splitSensRange.value).toFixed(2);
    });

    dom.posMetricSelect.addEventListener('change', () => {
      const m = dom.posMetricSelect.value;
      const defaultThr = m === 'blue_area_pct' ? 25 : m === 'p90_od' ? 0.34 : 0.22;
      updateThresholdSliderBounds(m, defaultThr);
      applyLiveReclassification();
    });

    dom.posThresholdRange.addEventListener('input', () => {
      const m = dom.posMetricSelect.value;
      const v = parseFloat(dom.posThresholdRange.value);
      dom.posThresholdVal.textContent = m === 'blue_area_pct' ? `${Math.round(v)}%` : `${v.toFixed(2)} OD`;
      applyLiveReclassification();
    });

    dom.btnResetParams.addEventListener('click', () => {
      state.settings = { ...CellAnalyzer.DEFAULT_SETTINGS };
      syncControlsFromSettings();
      if (state.activeWellId && state.wellImages.has(state.activeWellId)) {
        analyzeSingleWell(state.activeWellId).then(() => renderAllViews());
      }
      showToast('Reset parameters to defaults.');
    });

    dom.btnReanalyzeWell.addEventListener('click', async () => {
      if (!state.activeWellId) return;
      await analyzeSingleWell(state.activeWellId);
      state.selectedCellId = null;
      renderAllViews();
      showToast(`Re-segmented single cells in well ${state.activeWellId}.`);
    });

    dom.btnAnalyzeAll.addEventListener('click', () => analyzeAllLoadedWells());

    // Session & quick exports
    dom.btnSaveSession.addEventListener('click', saveSessionJson);
    dom.btnLoadSession.addEventListener('click', () => dom.fileInputSession.click());
    dom.fileInputSession.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) loadSessionJson(e.target.files[0]);
      e.target.value = '';
    });
    dom.btnExportOverlayPng.addEventListener('click', exportOverlayPng);
    dom.btnClearPlate.addEventListener('click', () => clearAllData(false));

    // Tabs
    dom.tabMicroscope.addEventListener('click', () => switchTab('microscope'));
    dom.tabPlate.addEventListener('click', () => switchTab('plate'));
    dom.tabStats.addEventListener('click', () => switchTab('stats'));
    dom.tabData.addEventListener('click', () => switchTab('data'));

    // Active well / FOV switchers
    dom.activeWellSelect.addEventListener('change', async () => {
      const wid = dom.activeWellSelect.value;
      if (!wid) return;
      state.activeWellId = wid;
      state.activeFovIdx = 0;
      state.selectedCellId = null;
      refreshWellSelectors();
      if (!state.wellFovResults.has(wid) && state.wellImages.has(wid)) {
        await analyzeSingleWell(wid);
      }
      fitCanvasToViewport();
      renderAllViews();
    });

    dom.activeFovSelect.addEventListener('change', () => {
      state.activeFovIdx = parseInt(dom.activeFovSelect.value, 10) || 0;
      state.selectedCellId = null;
      fitCanvasToViewport();
      renderMicroscopeCanvas();
      renderSingleCellCharts();
      renderDataTables();
    });

    // Overlay mode buttons
    const overlayBtns = [
      ['outlines', dom.btnOverlayOutlines],
      ['bicolor', dom.btnOverlayBicolor],
      ['mask', dom.btnOverlayMask],
      ['heatmap', dom.btnOverlayHeatmap],
      ['raw', dom.btnOverlayRaw],
    ];
    for (const [mode, btn] of overlayBtns) {
      btn.addEventListener('click', () => {
        state.overlayMode = mode;
        overlayBtns.forEach(([m, b]) => b.classList.toggle('active', m === mode));
        renderMicroscopeCanvas();
      });
    }

    // Zoom & pan on microscopy canvas
    dom.btnZoomIn.addEventListener('click', () => {
      state.zoom = Math.min(8, state.zoom * 1.25);
      applyCanvasTransform();
    });
    dom.btnZoomOut.addEventListener('click', () => {
      state.zoom = Math.max(0.25, state.zoom / 1.25);
      applyCanvasTransform();
    });
    dom.btnZoom100.addEventListener('click', () => {
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
      applyCanvasTransform();
    });
    dom.btnZoomFit.addEventListener('click', fitCanvasToViewport);

    dom.canvasViewport.addEventListener(
      'wheel',
      (e) => {
        if (!getActiveFovResult()) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        state.zoom = Math.max(0.25, Math.min(8, state.zoom * factor));
        applyCanvasTransform();
      },
      { passive: false }
    );

    dom.canvasViewport.addEventListener('mousedown', (e) => {
      if (!getActiveFovResult() || e.button !== 0) return;
      state.isPanning = true;
      state.panMoved = false;
      state.panStartX = e.clientX - state.panX;
      state.panStartY = e.clientY - state.panY;
    });

    window.addEventListener('mousemove', (e) => {
      if (!state.isPanning) return;
      const nx = e.clientX - state.panStartX;
      const ny = e.clientY - state.panStartY;
      if (Math.abs(nx - state.panX) > 3 || Math.abs(ny - state.panY) > 3) {
        state.panMoved = true;
      }
      state.panX = nx;
      state.panY = ny;
      applyCanvasTransform();
    });

    window.addEventListener('mouseup', () => {
      state.isPanning = false;
      state.isDraggingPlate = false;
    });

    // Click a single cell directly on the microscopy canvas!
    dom.microscopeCanvas.addEventListener('click', (e) => {
      if (state.panMoved) return;
      const res = getActiveFovResult();
      if (!res) return;
      const rect = dom.microscopeCanvas.getBoundingClientRect();
      const ix = Math.floor(((e.clientX - rect.left) / rect.width) * res.width);
      const iy = Math.floor(((e.clientY - rect.top) / rect.height) * res.height);
      if (ix < 0 || iy < 0 || ix >= res.width || iy >= res.height) return;
      const hitId = res.labelMap[iy * res.width + ix];
      state.selectedCellId = hitId > 0 ? hitId : null;
      renderMicroscopeCanvas();
      renderSingleCellCharts();
    });

    // Exclude / Restore selected single cell (QC)
    dom.btnToggleCellExclude.addEventListener('click', () => {
      const res = getActiveFovResult();
      if (!res || state.selectedCellId == null) return;
      const cell = res.cells.find((c) => c.id === state.selectedCellId);
      if (!cell) return;
      cell.excluded = !cell.excluded;
      res.summary = CellAnalyzer.summarizeCells(res.cells, res.width, res.height, state.settings, res.bgInfo);
      const fovs = state.wellFovResults.get(state.activeWellId);
      state.wellSummaries.set(state.activeWellId, CellAnalyzer.poolFovResults(fovs, state.settings));
      renderAllViews();
    });

    // Plate Heatmap & Designer controls
    dom.plateMetricSelect.addEventListener('change', () => {
      state.plateMetric = dom.plateMetricSelect.value;
      renderPlateHeatmap();
    });
    dom.btnPlateInspectMode.addEventListener('click', () => {
      state.plateMode = 'inspect';
      dom.btnPlateInspectMode.classList.add('active');
      dom.btnPlateAssignMode.classList.remove('active');
    });
    dom.btnPlateAssignMode.addEventListener('click', () => {
      state.plateMode = 'assign';
      dom.btnPlateAssignMode.classList.add('active');
      dom.btnPlateInspectMode.classList.remove('active');
    });

    // Delegated click & drag-box selection on 96/384-well plate grid
    dom.plateGridContainer.addEventListener('mousedown', (e) => {
      const cell = e.target.closest('.well-cell');
      if (!cell) return;
      const wid = cell.dataset.wellId;
      if (state.plateMode === 'inspect') {
        if (state.wellImages.has(wid) || state.wellSummaries.has(wid)) {
          state.activeWellId = wid;
          state.activeFovIdx = 0;
          state.selectedCellId = null;
          refreshWellSelectors();
          if (!state.wellFovResults.has(wid) && state.wellImages.has(wid)) {
            analyzeSingleWell(wid).then(() => {
              switchTab('microscope');
              fitCanvasToViewport();
              renderAllViews();
            });
          } else {
            switchTab('microscope');
            fitCanvasToViewport();
            renderAllViews();
          }
        }
        return;
      }

      // Assign mode: rectangular drag-select (hold Shift/Ctrl to add to existing selection)
      e.preventDefault();
      state.isDraggingPlate = true;
      state.dragStartRowCol = { row: parseInt(cell.dataset.row, 10), col: parseInt(cell.dataset.col, 10) };
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
        state.selectedWells.clear();
      }
      state.selectedWells.add(wid);
      renderPlateHeatmap();
    });

    dom.plateGridContainer.addEventListener('mouseover', (e) => {
      if (!state.isDraggingPlate || state.plateMode !== 'assign' || !state.dragStartRowCol) return;
      const cell = e.target.closest('.well-cell');
      if (!cell) return;
      const r1 = Math.min(state.dragStartRowCol.row, parseInt(cell.dataset.row, 10));
      const r2 = Math.max(state.dragStartRowCol.row, parseInt(cell.dataset.row, 10));
      const c1 = Math.min(state.dragStartRowCol.col, parseInt(cell.dataset.col, 10));
      const c2 = Math.max(state.dragStartRowCol.col, parseInt(cell.dataset.col, 10));
      const spec = PlateFormat.getFormatSpec(state.plateFormat);
      state.selectedWells.clear();
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          state.selectedWells.add(`${spec.rows[r]}${String(spec.cols[c]).padStart(2, '0')}`);
        }
      }
      renderPlateHeatmap();
    });

    dom.btnApplyWellAssign.addEventListener('click', () => {
      if (state.selectedWells.size === 0) {
        showToast('Switch to "Select / Assign" and drag-select wells on the plate first.');
        return;
      }
      const group = dom.assignGroupInput.value.trim();
      const role = dom.assignRoleSelect.value;
      const rawDose = dom.assignDoseInput.value.trim();
      const dose = rawDose === '' ? null : parseFloat(rawDose);
      const doseUnit = dom.assignUnitSelect.value;

      for (const wid of state.selectedWells) {
        if (!state.plateMap.wells[wid]) continue;
        state.plateMap.wells[wid].group = group;
        state.plateMap.wells[wid].role = role;
        state.plateMap.wells[wid].dose = Number.isFinite(dose) ? dose : null;
        state.plateMap.wells[wid].doseUnit = doseUnit;
      }
      refreshWellSelectors();
      renderAllViews();
      showToast(`Assigned ${state.selectedWells.size} well${state.selectedWells.size === 1 ? '' : 's'}.`);
    });

    dom.btnToggleExcludeSelected.addEventListener('click', () => {
      if (state.selectedWells.size === 0) return;
      let anyIncluded = false;
      for (const wid of state.selectedWells) {
        if (state.plateMap.wells[wid] && !state.plateMap.wells[wid].excluded) {
          anyIncluded = true;
          break;
        }
      }
      for (const wid of state.selectedWells) {
        if (state.plateMap.wells[wid]) {
          state.plateMap.wells[wid].excluded = anyIncluded;
        }
      }
      renderAllViews();
      showToast(`${anyIncluded ? 'Excluded' : 'Restored'} ${state.selectedWells.size} well(s) in QC.`);
    });

    // Stats tab controls
    dom.statsMetricSelect.addEventListener('change', () => {
      state.statsMetric = dom.statsMetricSelect.value;
      renderStatsTab();
    });
    dom.statsControlSelect.addEventListener('change', () => {
      state.statsControlGroup = dom.statsControlSelect.value;
      renderStatsTab();
    });

    // Data tab exports
    dom.btnExportXlsxData.addEventListener('click', exportXlsx);
    dom.btnExportWellCsv.addEventListener('click', exportWellCsv);
    dom.btnExportCellCsv.addEventListener('click', exportSingleCellCsv);
  }

  // ---------- Init ----------
  function init() {
    syncControlsFromSettings();
    wireEvents();
    renderAllViews();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
