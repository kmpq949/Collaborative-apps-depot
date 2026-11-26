/**
 * SpotSight — Main Interactive Controller for EVOS M7000 96-Well ELISPOT Analyzer
 */
(function () {
  'use strict';

  const {
    TiffDecoder,
    FilenameParser,
    ImageProcessor,
    DemoGenerator,
    StatsEngine,
    Exporter,
    Charts,
  } = window.SpotSight;

  const { ROWS, COLS, ALL_WELL_IDS, wellIdToRowCol, mapFilesToPlate } = FilenameParser;

  const MAX_ANALYSIS_DIM = 440; // ~14.5 um/px on 6.4 mm well -> ideal speed & accuracy across 96 wells
  const GROUP_COLORS = [
    '#e0f2fe',
    '#dcfce7',
    '#fef3c7',
    '#ede9fe',
    '#fce7f3',
    '#ccfbf1',
    '#ffedd5',
    '#f1f5f9',
  ];

  // =========================================================================
  // Application State
  // =========================================================================
  const state = {
    plateName: 'Untitled_EVOS7000_Plate',
    activeView: 'analyze', // 'analyze' | 'platemap' | 'results' | 'report'
    plateDisplayMode: 'heatmap', // 'heatmap' | 'thumbnails' | 'groups'
    selectedWellId: 'A01',
    params: { ...ImageProcessor.DEFAULT_PARAMS },
    statsConfig: { ...StatsEngine.DEFAULT_STATS_CONFIG },

    // Inspector UI state
    canvasLayer: 'overlay', // 'overlay' | 'raw' | 'signal'
    inspectorTool: 'inspect', // 'inspect' | 'add' | 'remove'
    enhanceContrast: false,
    zoom: 1.0,
    panX: 0,
    panY: 0,
    draggingRoi: null, // null | 'move' | 'resize' | 'pan'
    dragStart: null,

    // Plate Map selection state
    mapSelection: new Set(['A01']),
    mapDragging: false,
    mapDragAnchor: null,

    // Charts UI state
    chartMetric: 'netPerMillion', // 'netPerMillion' | 'raw'
    chartDonorFilter: 'ALL',
    histScope: 'plate', // 'plate' | 'well'

    // 96-well store: Map<wellId, WellRecord>
    wells: new Map(),

    // Cached statistics
    lastStats: null,

    // Pending unmatched files for modal
    pendingUnmatched: [],
  };

  function createEmptyWell(wellId) {
    return {
      wellId,
      filename: '',
      hasImage: false,
      width: 0,
      height: 0,
      rgba: null, // Uint8ClampedArray (analysis resolution)
      roi: null,
      customRoi: null, // Manual ROI override
      umPerPx: 14.5,
      spots: [],
      signalPreview: null,
      metrics: null,
      thumbUrl: '', // Circular overlay preview data URL
      undoStack: [],

      // Experimental metadata
      donor: '',
      group: '',
      role: 'sample', // 'sample' | 'negative' | 'positive' | 'blank'
      cellsPerWell: 200000,
      qcStatus: 'empty', // 'empty' | 'valid' | 'flagged' | 'excluded'
      notes: '',
    };
  }

  for (const id of ALL_WELL_IDS) {
    state.wells.set(id, createEmptyWell(id));
  }

  // Reusable offscreen canvas for image scaling & thumbnail generation
  const offscreenCanvas = document.createElement('canvas');
  const offscreenCtx = offscreenCanvas.getContext('2d', { willReadFrequently: true });
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 96;
  thumbCanvas.height = 96;
  const thumbCtx = thumbCanvas.getContext('2d');

  // =========================================================================
  // Image Decoding & Resizing (TIFF + PNG/JPG/WebP)
  // =========================================================================
  async function decodeFileToRGBA(file) {
    const lower = (file.name || '').toLowerCase();
    const isTiffExt = lower.endsWith('.tif') || lower.endsWith('.tiff');

    let srcWidth, srcHeight, srcRgba;

    if (isTiffExt) {
      const buf = await file.arrayBuffer();
      const decoded = await TiffDecoder.decodeTiff(buf);
      srcWidth = decoded.width;
      srcHeight = decoded.height;
      srcRgba = decoded.rgba;
    } else {
      // Peek first 4 bytes in case a TIFF has a non-standard extension
      const headBuf = await file.slice(0, 8).arrayBuffer();
      if (TiffDecoder.isTiffBuffer(headBuf)) {
        const buf = await file.arrayBuffer();
        const decoded = await TiffDecoder.decodeTiff(buf);
        srcWidth = decoded.width;
        srcHeight = decoded.height;
        srcRgba = decoded.rgba;
      } else {
        const imgUrl = URL.createObjectURL(file);
        try {
          const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error(`Could not decode image: ${file.name}`));
            el.src = imgUrl;
          });
          const scale = Math.min(1, MAX_ANALYSIS_DIM / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(32, Math.round(img.naturalWidth * scale));
          const h = Math.max(32, Math.round(img.naturalHeight * scale));
          offscreenCanvas.width = w;
          offscreenCanvas.height = h;
          offscreenCtx.drawImage(img, 0, 0, w, h);
          const data = offscreenCtx.getImageData(0, 0, w, h);
          return { width: w, height: h, rgba: data.data };
        } finally {
          URL.revokeObjectURL(imgUrl);
        }
      }
    }

    // Downscale decoded TIFF cleanly via offscreen canvas if larger than MAX_ANALYSIS_DIM
    const maxDim = Math.max(srcWidth, srcHeight);
    if (maxDim <= MAX_ANALYSIS_DIM) {
      return { width: srcWidth, height: srcHeight, rgba: srcRgba };
    }

    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = srcWidth;
    tmpCanvas.height = srcHeight;
    const tmpCtx = tmpCanvas.getContext('2d');
    tmpCtx.putImageData(new ImageData(srcRgba, srcWidth, srcHeight), 0, 0);

    const scale = MAX_ANALYSIS_DIM / maxDim;
    const dstW = Math.max(32, Math.round(srcWidth * scale));
    const dstH = Math.max(32, Math.round(srcHeight * scale));
    offscreenCanvas.width = dstW;
    offscreenCanvas.height = dstH;
    offscreenCtx.imageSmoothingEnabled = true;
    offscreenCtx.imageSmoothingQuality = 'high';
    offscreenCtx.drawImage(tmpCanvas, 0, 0, dstW, dstH);
    const scaled = offscreenCtx.getImageData(0, 0, dstW, dstH);
    return { width: dstW, height: dstH, rgba: scaled.data };
  }

  function renderWellThumbnail(well) {
    if (!well.hasImage || !well.rgba) {
      well.thumbUrl = '';
      return;
    }
    offscreenCanvas.width = well.width;
    offscreenCanvas.height = well.height;
    offscreenCtx.putImageData(new ImageData(well.rgba, well.width, well.height), 0, 0);

    const tw = thumbCanvas.width;
    const th = thumbCanvas.height;
    thumbCtx.clearRect(0, 0, tw, th);
    thumbCtx.drawImage(offscreenCanvas, 0, 0, tw, th);

    const sx = tw / well.width;
    const sy = th / well.height;

    if (well.roi) {
      thumbCtx.strokeStyle = 'rgba(20, 184, 166, 0.85)';
      thumbCtx.lineWidth = 1.3;
      thumbCtx.beginPath();
      thumbCtx.arc(well.roi.cx * sx, well.roi.cy * sy, well.roi.radius * sx, 0, Math.PI * 2);
      thumbCtx.stroke();
    }

    if (well.spots && well.spots.length) {
      thumbCtx.strokeStyle = '#22d3ee';
      thumbCtx.lineWidth = 1.0;
      for (const s of well.spots) {
        const r = Math.max(1.5, s.radiusPx * sx);
        thumbCtx.beginPath();
        thumbCtx.arc(s.x * sx, s.y * sy, r, 0, Math.PI * 2);
        thumbCtx.stroke();
      }
    }

    well.thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.78);
  }

  // =========================================================================
  // Analysis Pipeline Execution
  // =========================================================================
  function runAnalysisOnWell(well, preserveCustomRoi = true) {
    if (!well.hasImage || !well.rgba) return;
    const roiOverride = preserveCustomRoi ? well.customRoi : null;
    const res = ImageProcessor.analyzeWellImage(
      { width: well.width, height: well.height, rgba: well.rgba },
      state.params,
      roiOverride
    );
    well.roi = res.roi;
    well.umPerPx = res.umPerPx;
    well.spots = res.spots;
    well.signalPreview = res.signalPreview;
    well.metrics = res.metrics;
    well.undoStack = [];
    if (well.qcStatus === 'empty') well.qcStatus = 'valid';
    renderWellThumbnail(well);
  }

  function showProgress(text, done, total) {
    const banner = document.getElementById('progressBanner');
    banner.classList.remove('hidden');
    document.getElementById('progressText').textContent = text;
    document.getElementById('progressCount').textContent = `${done} / ${total}`;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    document.getElementById('progressFill').style.width = `${pct}%`;
  }

  function hideProgress() {
    document.getElementById('progressBanner').classList.add('hidden');
  }

  const nextFrame = () => new Promise((r) => setTimeout(r, 0));

  async function reanalyzeAllWells() {
    const loaded = [...state.wells.values()].filter((w) => w.hasImage);
    if (!loaded.length) return;
    showProgress('Applying detection parameters across plate…', 0, loaded.length);
    for (let i = 0; i < loaded.length; i++) {
      runAnalysisOnWell(loaded[i], true);
      if (i % 4 === 3 || i === loaded.length - 1) {
        showProgress('Applying detection parameters across plate…', i + 1, loaded.length);
        await nextFrame();
      }
    }
    hideProgress();
    refreshAllUI();
  }

  async function ingestMappedFiles(entries) {
    if (!entries.length) return;
    document.getElementById('onboardingStrip').classList.add('hidden');
    showProgress('Decoding & analyzing EVOS well images…', 0, entries.length);

    let firstLoadedId = null;
    const errors = [];

    for (let i = 0; i < entries.length; i++) {
      const { wellId, file } = entries[i];
      const well = state.wells.get(wellId);
      if (!well) continue;
      try {
        const decoded = await decodeFileToRGBA(file);
        well.filename = file.name;
        well.hasImage = true;
        well.width = decoded.width;
        well.height = decoded.height;
        well.rgba = decoded.rgba;
        well.customRoi = null;
        well.qcStatus = 'valid';
        runAnalysisOnWell(well, false);
        if (!firstLoadedId) firstLoadedId = wellId;
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`);
      }
      if (i % 2 === 1 || i === entries.length - 1) {
        showProgress(`Analyzing ${wellId} (${file.name})…`, i + 1, entries.length);
        await nextFrame();
      }
    }

    hideProgress();
    if (firstLoadedId && !state.wells.get(state.selectedWellId).hasImage) {
      state.selectedWellId = firstLoadedId;
    }
    refreshAllUI();

    if (errors.length) {
      alert(`Some files could not be decoded (${errors.length}):\n\n${errors.slice(0, 6).join('\n')}`);
    }
  }

  function handleIncomingFiles(fileList) {
    const validExts = /\.(tif|tiff|png|jpe?g|webp|bmp)$/i;
    const files = Array.from(fileList || []).filter((f) => validExts.test(f.name) || (f.type && f.type.startsWith('image/')));
    if (!files.length) {
      alert('No supported image files found (.tif, .tiff, .png, .jpg, .webp, .bmp).');
      return;
    }

    const { mapped, unmatched } = mapFilesToPlate(files);
    const mappedEntries = [];
    for (const [wellId, file] of mapped.entries()) {
      mappedEntries.push({ wellId, file });
    }

    if (mappedEntries.length > 0) {
      // Derive nice plate name from first filename if still Untitled
      if (state.plateName.startsWith('Untitled')) {
        const prefix = mappedEntries[0].file.name.replace(/[_\-\s]?[A-H]\d{1,2}.*$/i, '').trim();
        if (prefix.length >= 3) {
          state.plateName = prefix;
          document.getElementById('plateNameInput').value = prefix;
        }
      }
      ingestMappedFiles(mappedEntries).then(() => {
        if (unmatched.length > 0) openUnmatchedModal(unmatched);
      });
    } else if (unmatched.length > 0) {
      openUnmatchedModal(unmatched);
    }
  }

  // =========================================================================
  // Unmatched Filename Mapping Modal
  // =========================================================================
  function openUnmatchedModal(files) {
    state.pendingUnmatched = files;
    const container = document.getElementById('unmatchedList');
    container.innerHTML = '';

    const emptyWells = ALL_WELL_IDS.filter((id) => !state.wells.get(id).hasImage);
    const optionsHtml =
      '<option value="">— Skip file —</option>' +
      ALL_WELL_IDS.map((id) => `<option value="${id}">${id}${state.wells.get(id).hasImage ? ' (replace)' : ''}</option>`).join('');

    files.forEach((f, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;';
      const defaultWell = emptyWells[idx] || '';
      row.innerHTML = `
        <span class="mono" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
        <select class="field-select unmatched-well-select" data-idx="${idx}" style="width:130px">${optionsHtml}</select>
      `;
      container.appendChild(row);
      const sel = row.querySelector('select');
      if (defaultWell) sel.value = defaultWell;
    });

    document.getElementById('mappingModal').classList.remove('hidden');
  }

  function closeUnmatchedModal() {
    document.getElementById('mappingModal').classList.add('hidden');
    state.pendingUnmatched = [];
  }

  // =========================================================================
  // Synthetic 96-Well Demo Plate Loader
  // =========================================================================
  async function loadDemoPlate() {
    const spec = DemoGenerator.getDemoPlateSpec();
    state.plateName = spec.plateName;
    document.getElementById('plateNameInput').value = spec.plateName;
    state.params.stainPreset = spec.stainPreset;
    syncParamInputsFromState();
    document.getElementById('onboardingStrip').classList.add('hidden');

    showProgress('Synthesizing & analyzing realistic 96-well EVOS M7000 plate…', 0, spec.wells.length);

    for (let i = 0; i < spec.wells.length; i++) {
      const wSpec = spec.wells[i];
      const well = state.wells.get(wSpec.wellId);
      const synth = DemoGenerator.generateSyntheticWell({
        size: 320,
        spotCount: wSpec.targetSpots,
        seed: wSpec.seed,
        stain: spec.stainPreset,
        addFiber: wSpec.addFiber,
        addConfluentPairs: wSpec.addConfluentPairs,
      });

      well.filename = wSpec.filename;
      well.hasImage = true;
      well.width = synth.width;
      well.height = synth.height;
      well.rgba = synth.rgba;
      well.donor = wSpec.donor;
      well.group = wSpec.group;
      well.role = wSpec.role;
      well.cellsPerWell = wSpec.cellsPerWell;
      well.customRoi = null;
      well.qcStatus = 'valid';
      well.notes = wSpec.addFiber ? 'Contains synthetic dust fiber (auto-rejected by circularity)' : '';

      runAnalysisOnWell(well, false);

      if (i % 4 === 3 || i === spec.wells.length - 1) {
        showProgress(`Analyzing demo well ${wSpec.wellId}…`, i + 1, spec.wells.length);
        await nextFrame();
      }
    }

    hideProgress();
    state.selectedWellId = 'A03'; // Jump to a strong Antigen-stimulated well so user sees rich spots immediately!
    refreshAllUI();
  }

  // =========================================================================
  // Statistics & Rendering Helpers
  // =========================================================================
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function recomputeStats() {
    const records = ALL_WELL_IDS.map((id) => state.wells.get(id));
    state.lastStats = StatsEngine.computePlateStatistics(records, state.statsConfig);
    return state.lastStats;
  }

  function getGroupColorMap() {
    const map = new Map();
    let idx = 0;
    for (const w of state.wells.values()) {
      if (w.group && !map.has(w.group)) {
        if (w.role === 'negative') map.set(w.group, '#e2e8f0');
        else if (w.role === 'positive') map.set(w.group, '#ffe4e6');
        else {
          map.set(w.group, GROUP_COLORS[idx % GROUP_COLORS.length]);
          idx++;
        }
      }
    }
    return map;
  }

  function heatmapColor(val, maxVal) {
    const t = Math.max(0, Math.min(1, val / Math.max(10, maxVal)));
    // Perceptually clean laboratory alabaster -> mint -> cerulean teal -> deep pine
    const stops = [
      [248, 250, 252],
      [204, 251, 241],
      [45, 212, 191],
      [15, 118, 110],
      [17, 94, 89],
    ];
    const scaled = t * (stops.length - 1);
    const i0 = Math.floor(scaled);
    const i1 = Math.min(stops.length - 1, i0 + 1);
    const f = scaled - i0;
    const r = Math.round(stops[i0][0] + (stops[i1][0] - stops[i0][0]) * f);
    const g = Math.round(stops[i0][1] + (stops[i1][1] - stops[i0][1]) * f);
    const b = Math.round(stops[i0][2] + (stops[i1][2] - stops[i0][2]) * f);
    const darkText = t < 0.56;
    return { bg: `rgb(${r},${g},${b})`, fg: darkText ? '#0f172a' : '#ffffff' };
  }

  // =========================================================================
  // View 1: Render 96-Well Plate Grid & Well Inspector
  // =========================================================================
  function renderPlateGrid() {
    const grid = document.getElementById('plateGrid');
    grid.innerHTML = '';

    const loadedWells = [...state.wells.values()].filter((w) => w.hasImage);
    document.getElementById('plateStatusBadge').textContent = `${loadedWells.length} / 96 wells loaded`;
    document.getElementById('plateStatusBadge').className =
      loadedWells.length > 0 ? 'badge badge-positive mono' : 'badge badge-negative mono';

    const maxSfu = Math.max(
      40,
      ...loadedWells.filter((w) => w.qcStatus !== 'excluded').map((w) => (w.metrics ? w.metrics.spotCount : 0))
    );
    document.getElementById('heatmapMaxLabel').textContent = `${maxSfu} SFU`;

    const groupColors = getGroupColorMap();

    // Corner cell + 1..12 headers
    grid.appendChild(document.createElement('div'));
    for (const c of COLS) {
      const hdr = document.createElement('div');
      hdr.className = 'plate-col-hdr';
      hdr.textContent = String(c);
      grid.appendChild(hdr);
    }

    for (const r of ROWS) {
      const rHdr = document.createElement('div');
      rHdr.className = 'plate-row-hdr';
      rHdr.textContent = r;
      grid.appendChild(rHdr);

      for (const c of COLS) {
        const wellId = `${r}${String(c).padStart(2, '0')}`;
        const well = state.wells.get(wellId);
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'well-cell';
        cell.dataset.wellId = wellId;
        cell.setAttribute('aria-label', `Well ${wellId}`);

        if (wellId === state.selectedWellId) cell.classList.add('selected');
        if (!well.hasImage) cell.classList.add('empty-well');
        if (well.qcStatus === 'excluded') cell.classList.add('qc-excluded');
        else if (well.qcStatus === 'flagged') cell.classList.add('qc-flagged');

        const sfu = well.hasImage && well.metrics ? well.metrics.spotCount : null;
        cell.title = well.hasImage
          ? `${wellId} · ${well.group || 'Unassigned'} (${well.donor || 'No donor'})\nSFU: ${sfu} | QC: ${well.qcStatus}`
          : `${wellId} · Empty`;

        if (!well.hasImage) {
          cell.innerHTML = `<span class="well-id-mini">${wellId}</span><span style="font-size:10px">—</span>`;
        } else if (state.plateDisplayMode === 'thumbnails' && well.thumbUrl) {
          cell.innerHTML = `
            <img class="well-thumb-img" src="${well.thumbUrl}" alt="${wellId} micrograph" />
            <span class="well-thumb-pill">${sfu}</span>
            ${well.metrics && well.metrics.isTNTC ? '<span class="well-tntc-dot" title="TNTC"></span>' : ''}
          `;
        } else if (state.plateDisplayMode === 'groups') {
          const bg = well.group ? groupColors.get(well.group) || '#f1f5f9' : '#f8fafc';
          cell.style.background = bg;
          cell.style.color = '#0f172a';
          cell.innerHTML = `
            <span class="well-id-mini">${wellId}</span>
            <span class="well-count">${sfu}</span>
            <span class="well-sub-tag">${escapeHtml(well.group || '—')}</span>
            ${well.metrics && well.metrics.isTNTC ? '<span class="well-tntc-dot" title="TNTC"></span>' : ''}
          `;
        } else {
          // Heatmap mode
          const { bg, fg } = heatmapColor(sfu, maxSfu);
          cell.style.background = bg;
          cell.style.color = fg;
          cell.innerHTML = `
            <span class="well-id-mini">${wellId}</span>
            <span class="well-count">${sfu}</span>
            ${well.metrics && well.metrics.isTNTC ? '<span class="well-tntc-dot" title="TNTC"></span>' : ''}
          `;
        }

        cell.addEventListener('click', () => {
          state.selectedWellId = wellId;
          state.zoom = 1.0;
          state.panX = 0;
          state.panY = 0;
          renderPlateGrid();
          renderInspector();
          if (state.histScope === 'well') renderResultsView();
        });

        grid.appendChild(cell);
      }
    }
  }

  // =========================================================================
  // Interactive Well Inspector Canvas
  // =========================================================================
  function getInspectorTransform(well, canvas) {
    const baseScale = Math.min(canvas.width / well.width, canvas.height / well.height);
    const scale = baseScale * state.zoom;
    const drawW = well.width * scale;
    const drawH = well.height * scale;
    const ox = (canvas.width - drawW) * 0.5 + state.panX;
    const oy = (canvas.height - drawH) * 0.5 + state.panY;
    return { scale, ox, oy, drawW, drawH };
  }

  function canvasToImageCoords(evt, well, canvas) {
    const rect = canvas.getBoundingClientRect();
    const cx = ((evt.clientX - rect.left) / rect.width) * canvas.width;
    const cy = ((evt.clientY - rect.top) / rect.height) * canvas.height;
    const { scale, ox, oy } = getInspectorTransform(well, canvas);
    return {
      imgX: (cx - ox) / scale,
      imgY: (cy - oy) / scale,
      canvasX: cx,
      canvasY: cy,
      scale,
    };
  }

  function renderInspector() {
    const well = state.wells.get(state.selectedWellId);
    const canvas = document.getElementById('inspectorCanvas');
    const ctx = canvas.getContext('2d');
    const emptyOverlay = document.getElementById('inspectorEmptyOverlay');

    document.getElementById('inspectorWellId').textContent = well.wellId;
    document.getElementById('emptyWellLabel').textContent = well.wellId;
    document.getElementById('paramActiveWellLabel').textContent = well.wellId;
    document.getElementById('zoomLevelLabel').textContent = `${state.zoom.toFixed(1)}×`;

    const groupPill = document.getElementById('inspectorGroupPill');
    groupPill.textContent = well.group ? (well.donor ? `${well.donor} · ${well.group}` : well.group) : 'Unassigned';
    groupPill.className =
      well.role === 'positive'
        ? 'badge badge-excluded'
        : well.role === 'negative'
          ? 'badge badge-control'
          : well.group
            ? 'badge badge-positive'
            : 'badge badge-negative';

    document.getElementById('wellNoteInput').value = well.notes || '';
    document.getElementById('inspectorFilename').textContent = well.filename || 'No file loaded';
    document.getElementById('btnUndoSpotEdit').disabled = !well.undoStack.length;

    // QC chip active states
    document.getElementById('qcValidBtn').className = `qc-chip ${well.qcStatus === 'valid' ? 'active-valid' : ''}`;
    document.getElementById('qcFlaggedBtn').className = `qc-chip ${well.qcStatus === 'flagged' ? 'active-flagged' : ''}`;
    document.getElementById('qcExcludedBtn').className = `qc-chip ${well.qcStatus === 'excluded' ? 'active-excluded' : ''}`;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!well.hasImage || !well.rgba) {
      emptyOverlay.classList.remove('hidden');
      document.getElementById('metricSfu').textContent = '—';
      document.getElementById('metricSfuPerM').textContent = '— / 10⁶';
      document.getElementById('metricDiam').textContent = '—';
      document.getElementById('metricArea').textContent = '— µm²';
      document.getElementById('metricOd').textContent = '—';
      document.getElementById('metricCoverage').textContent = '—% area';
      document.getElementById('inspectorCalibInfo').textContent = '';
      return;
    }

    emptyOverlay.classList.add('hidden');

    // Prepare source bitmap (brightfield, contrast-enhanced, or signal OD heatmap)
    offscreenCanvas.width = well.width;
    offscreenCanvas.height = well.height;
    const imgData = offscreenCtx.createImageData(well.width, well.height);
    const dst = imgData.data;

    if (state.canvasLayer === 'signal' && well.signalPreview) {
      const sig = well.signalPreview;
      for (let i = 0; i < sig.length; i++) {
        const v = sig[i];
        const o = i * 4;
        // Inferno-like high-contrast signal map (dark navy -> teal -> gold -> white)
        if (v < 85) {
          const t = v / 85;
          dst[o] = Math.round(12 + t * 8);
          dst[o + 1] = Math.round(20 + t * 95);
          dst[o + 2] = Math.round(40 + t * 100);
        } else if (v < 170) {
          const t = (v - 85) / 85;
          dst[o] = Math.round(20 + t * 225);
          dst[o + 1] = Math.round(115 + t * 95);
          dst[o + 2] = Math.round(140 - t * 95);
        } else {
          const t = (v - 170) / 85;
          dst[o] = 255;
          dst[o + 1] = Math.round(210 + t * 45);
          dst[o + 2] = Math.round(45 + t * 205);
        }
        dst[o + 3] = 255;
      }
    } else if (state.enhanceContrast) {
      const src = well.rgba;
      for (let i = 0; i < src.length; i += 4) {
        // Gentle S-curve contrast boost around brightfield midtones
        dst[i] = Math.max(0, Math.min(255, Math.round((src[i] - 128) * 1.45 + 132)));
        dst[i + 1] = Math.max(0, Math.min(255, Math.round((src[i + 1] - 128) * 1.45 + 132)));
        dst[i + 2] = Math.max(0, Math.min(255, Math.round((src[i + 2] - 128) * 1.45 + 132)));
        dst[i + 3] = 255;
      }
    } else {
      dst.set(well.rgba);
    }

    offscreenCtx.putImageData(imgData, 0, 0);

    const { scale, ox, oy, drawW, drawH } = getInspectorTransform(well, canvas);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = state.zoom < 2.5;
    ctx.drawImage(offscreenCanvas, ox, oy, drawW, drawH);

    // Draw Overlays (ROI + Detected Spots)
    if (state.canvasLayer !== 'raw') {
      if (well.roi) {
        const rcx = ox + well.roi.cx * scale;
        const rcy = oy + well.roi.cy * scale;
        const rr = well.roi.radius * scale;

        // Subtle exterior dim mask outside ROI
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, canvas.width, canvas.height);
        ctx.arc(rcx, rcy, rr, 0, Math.PI * 2, true);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
        ctx.fill();
        ctx.restore();

        // ROI Circle
        ctx.strokeStyle = well.roi.method === 'manual' ? '#f59e0b' : '#14b8a6';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(rcx, rcy, rr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Interactive handles when in Inspect / Edit ROI tool
        if (state.inspectorTool === 'inspect') {
          // Center crosshair handle
          ctx.fillStyle = '#14b8a6';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(rcx, rcy, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Right perimeter resize handle
          ctx.fillStyle = '#f59e0b';
          ctx.beginPath();
          ctx.arc(rcx + rr, rcy, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Draw each detected / manual spot
      for (const s of well.spots) {
        const sx = ox + s.x * scale;
        const sy = oy + s.y * scale;
        const sr = Math.max(3.5, s.radiusPx * scale);

        ctx.strokeStyle = s.manual ? '#38bdf8' : s.split ? '#fbbf24' : '#2dd4bf';
        ctx.lineWidth = s.manual ? 2.0 : 1.5;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.stroke();

        // Tiny centroid dot
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Update quantitative readouts
    const m = well.metrics;
    const wellStat = state.lastStats
      ? state.lastStats.wellResults.find((w) => w.wellId === well.wellId)
      : null;

    document.getElementById('metricSfu').textContent = m ? `${m.spotCount}${m.isTNTC ? ' *' : ''}` : '0';
    document.getElementById('metricSfuPerM').textContent =
      wellStat && wellStat.netSfuPerMillion !== null
        ? `${Math.round(wellStat.netSfuPerMillion)} net / 10⁶`
        : `${Math.round(((m ? m.spotCount : 0) * 1e6) / (well.cellsPerWell || 200000))} raw / 10⁶`;
    document.getElementById('metricDiam').textContent = m && m.spotCount ? `${m.meanDiameterUm.toFixed(0)} µm` : '—';
    document.getElementById('metricArea').textContent = m && m.spotCount ? `${Math.round(m.meanAreaUm2).toLocaleString()} µm²` : '— µm²';
    document.getElementById('metricOd').textContent = m && m.spotCount ? m.meanOD.toFixed(2) : '—';
    document.getElementById('metricCoverage').textContent = m ? `${m.coveragePct.toFixed(1)}% area` : '—% area';
    document.getElementById('inspectorCalibInfo').textContent = `${well.umPerPx.toFixed(1)} µm/px · ROI ${well.roi ? well.roi.method : ''}`;
  }

  function updateWellMetricsAfterManualEdit(well) {
    well.metrics = ImageProcessor.summarizeSpots(well.spots, well.roi.radius, well.umPerPx, state.params);
    renderWellThumbnail(well);
    recomputeStats();
    renderPlateGrid();
    renderInspector();
    if (state.activeView === 'results') renderResultsView();
    if (state.activeView === 'report') renderReportView();
  }

  function bindInspectorCanvasEvents() {
    const canvas = document.getElementById('inspectorCanvas');
    const readout = document.getElementById('inspectorHoverReadout');

    canvas.addEventListener('mousedown', (evt) => {
      const well = state.wells.get(state.selectedWellId);
      if (!well || !well.hasImage) return;
      const pt = canvasToImageCoords(evt, well, canvas);

      if (state.inspectorTool === 'add') {
        if (!well.roi) return;
        const distToCenter = Math.hypot(pt.imgX - well.roi.cx, pt.imgY - well.roi.cy);
        if (distToCenter > well.roi.radius) return;

        well.undoStack.push(JSON.parse(JSON.stringify(well.spots)));
        const defaultRadiusPx = Math.max(3.5, Math.sqrt(Math.max(1800, state.params.minSpotAreaUm2 * 3) / (well.umPerPx * well.umPerPx * Math.PI)));
        const areaPx = Math.PI * defaultRadiusPx * defaultRadiusPx;
        const areaUm2 = areaPx * well.umPerPx * well.umPerPx;
        const pxX = Math.max(0, Math.min(well.width - 1, Math.round(pt.imgX)));
        const pxY = Math.max(0, Math.min(well.height - 1, Math.round(pt.imgY)));
        const o = (pxY * well.width + pxX) * 4;
        const lum = (well.rgba[o] + well.rgba[o + 1] + well.rgba[o + 2]) / 3;
        const estOD = Math.max(0.08, -Math.log10((lum + 1) / 256));

        const maxId = well.spots.reduce((m, s) => Math.max(m, s.id), 0);
        well.spots.push({
          id: maxId + 1,
          x: pt.imgX,
          y: pt.imgY,
          radiusPx: defaultRadiusPx,
          areaPx,
          areaUm2,
          diameterUm: 2 * Math.sqrt(areaUm2 / Math.PI),
          meanOD: estOD,
          peakOD: estOD * 1.15,
          iod: estOD * areaUm2,
          circularity: 1.0,
          split: false,
          manual: true,
        });
        updateWellMetricsAfterManualEdit(well);
        return;
      }

      if (state.inspectorTool === 'remove') {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let i = 0; i < well.spots.length; i++) {
          const s = well.spots[i];
          const d = Math.hypot(pt.imgX - s.x, pt.imgY - s.y);
          const hitR = Math.max(s.radiusPx + 4, 8 / pt.scale);
          if (d <= hitR && d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          well.undoStack.push(JSON.parse(JSON.stringify(well.spots)));
          well.spots.splice(bestIdx, 1);
          updateWellMetricsAfterManualEdit(well);
        }
        return;
      }

      // Inspect / Edit ROI tool: check ROI handles first, else pan if zoomed
      if (well.roi && state.canvasLayer !== 'raw') {
        const { scale, ox, oy } = getInspectorTransform(well, canvas);
        const rcx = ox + well.roi.cx * scale;
        const rcy = oy + well.roi.cy * scale;
        const rr = well.roi.radius * scale;

        if (Math.hypot(pt.canvasX - (rcx + rr), pt.canvasY - rcy) <= 12) {
          state.draggingRoi = 'resize';
          return;
        }
        if (Math.hypot(pt.canvasX - rcx, pt.canvasY - rcy) <= 12) {
          state.draggingRoi = 'move';
          return;
        }
      }

      if (state.zoom > 1.0) {
        state.draggingRoi = 'pan';
        state.dragStart = { x: evt.clientX, y: evt.clientY, panX: state.panX, panY: state.panY };
      }
    });

    canvas.addEventListener('mousemove', (evt) => {
      const well = state.wells.get(state.selectedWellId);
      if (!well || !well.hasImage) return;
      const pt = canvasToImageCoords(evt, well, canvas);

      if (state.draggingRoi === 'move' && well.roi) {
        const cx = Math.max(20, Math.min(well.width - 20, pt.imgX));
        const cy = Math.max(20, Math.min(well.height - 20, pt.imgY));
        well.customRoi = {
          cx,
          cy,
          radius: well.roi.radius,
          detectedRadius: well.roi.detectedRadius,
        };
        well.roi.cx = cx;
        well.roi.cy = cy;
        well.roi.method = 'manual';
        renderInspector();
        return;
      }

      if (state.draggingRoi === 'resize' && well.roi) {
        const newR = Math.max(20, Math.min(Math.min(well.width, well.height) * 0.5, Math.hypot(pt.imgX - well.roi.cx, pt.imgY - well.roi.cy)));
        well.customRoi = {
          cx: well.roi.cx,
          cy: well.roi.cy,
          radius: newR,
          detectedRadius: newR / Math.max(0.5, state.params.roiMarginPct / 100),
        };
        well.roi.radius = newR;
        well.roi.method = 'manual';
        renderInspector();
        return;
      }

      if (state.draggingRoi === 'pan' && state.dragStart) {
        state.panX = state.dragStart.panX + (evt.clientX - state.dragStart.x);
        state.panY = state.dragStart.panY + (evt.clientY - state.dragStart.y);
        renderInspector();
        return;
      }

      // Hover readout over spots
      let hovered = null;
      let bestDist = Infinity;
      for (const s of well.spots) {
        const d = Math.hypot(pt.imgX - s.x, pt.imgY - s.y);
        if (d <= Math.max(s.radiusPx + 3, 6 / pt.scale) && d < bestDist) {
          bestDist = d;
          hovered = s;
        }
      }
      if (hovered) {
        const tag = hovered.manual ? ' [Manual]' : hovered.split ? ' [Split]' : '';
        readout.textContent = `Spot #${hovered.id}${tag} · Ø ${hovered.diameterUm.toFixed(0)} µm · Area ${Math.round(hovered.areaUm2).toLocaleString()} µm² · OD ${hovered.meanOD.toFixed(2)} · Circ ${hovered.circularity.toFixed(2)}`;
        readout.classList.remove('hidden');
      } else {
        readout.classList.add('hidden');
      }
    });

    const endDrag = () => {
      if (state.draggingRoi === 'move' || state.draggingRoi === 'resize') {
        const well = state.wells.get(state.selectedWellId);
        state.draggingRoi = null;
        if (well && well.hasImage) {
          runAnalysisOnWell(well, true);
          recomputeStats();
          renderPlateGrid();
          renderInspector();
        }
      } else {
        state.draggingRoi = null;
        state.dragStart = null;
      }
    };

    window.addEventListener('mouseup', endDrag);
    canvas.addEventListener('mouseleave', () => readout.classList.add('hidden'));

    canvas.addEventListener(
      'wheel',
      (evt) => {
        const well = state.wells.get(state.selectedWellId);
        if (!well || !well.hasImage) return;
        evt.preventDefault();
        const delta = evt.deltaY < 0 ? 0.25 : -0.25;
        state.zoom = Math.max(1.0, Math.min(4.0, Math.round((state.zoom + delta) * 4) / 4));
        if (state.zoom === 1.0) {
          state.panX = 0;
          state.panY = 0;
        }
        renderInspector();
      },
      { passive: false }
    );
  }

  // =========================================================================
  // View 2: Interactive 96-Well Plate Map Designer
  // =========================================================================
  function renderPlateMapGrid() {
    const grid = document.getElementById('plateMapGrid');
    grid.innerHTML = '';
    const groupColors = getGroupColorMap();

    grid.appendChild(document.createElement('div'));
    for (const c of COLS) {
      const hdr = document.createElement('div');
      hdr.className = 'plate-col-hdr';
      hdr.textContent = String(c);
      hdr.style.cursor = 'pointer';
      hdr.title = `Click to select column ${c}`;
      hdr.addEventListener('click', () => {
        state.mapSelection.clear();
        for (const r of ROWS) state.mapSelection.add(`${r}${String(c).padStart(2, '0')}`);
        renderPlateMapGrid();
      });
      grid.appendChild(hdr);
    }

    for (const r of ROWS) {
      const rHdr = document.createElement('div');
      rHdr.className = 'plate-row-hdr';
      rHdr.textContent = r;
      rHdr.style.cursor = 'pointer';
      rHdr.title = `Click to select row ${r}`;
      rHdr.addEventListener('click', () => {
        state.mapSelection.clear();
        for (const c of COLS) state.mapSelection.add(`${r}${String(c).padStart(2, '0')}`);
        renderPlateMapGrid();
      });
      grid.appendChild(rHdr);

      for (const c of COLS) {
        const wellId = `${r}${String(c).padStart(2, '0')}`;
        const well = state.wells.get(wellId);
        const cell = document.createElement('div');
        cell.className = 'map-well-cell';
        if (state.mapSelection.has(wellId)) cell.classList.add('map-selected');
        if (well.group && !state.mapSelection.has(wellId)) {
          cell.style.background = groupColors.get(well.group) || '#f8fafc';
        }
        cell.innerHTML = `
          <span class="map-well-id">${wellId}</span>
          <span class="map-well-group">${escapeHtml(well.group || '—')}</span>
          <span class="map-well-donor">${escapeHtml(well.donor || (well.role !== 'sample' ? well.role : ''))}</span>
        `;

        cell.addEventListener('mousedown', (evt) => {
          evt.preventDefault();
          state.mapDragging = true;
          state.mapDragAnchor = wellIdToRowCol(wellId);
          if (!evt.shiftKey && !evt.ctrlKey && !evt.metaKey) {
            state.mapSelection.clear();
          }
          state.mapSelection.add(wellId);
          populateMapFormFromWell(well);
          renderPlateMapGrid();
        });

        cell.addEventListener('mouseenter', () => {
          if (!state.mapDragging || !state.mapDragAnchor) return;
          const cur = wellIdToRowCol(wellId);
          const r0 = Math.min(state.mapDragAnchor.row, cur.row);
          const r1 = Math.max(state.mapDragAnchor.row, cur.row);
          const c0 = Math.min(state.mapDragAnchor.col, cur.col);
          const c1 = Math.max(state.mapDragAnchor.col, cur.col);
          state.mapSelection.clear();
          for (let ri = r0; ri <= r1; ri++) {
            for (let ci = c0; ci <= c1; ci++) {
              state.mapSelection.add(`${ROWS[ri]}${String(ci + 1).padStart(2, '0')}`);
            }
          }
          renderPlateMapGrid();
        });

        grid.appendChild(cell);
      }
    }

    document.getElementById('mapSelectedCount').textContent = String(state.mapSelection.size);
  }

  window.addEventListener('mouseup', () => {
    state.mapDragging = false;
    state.mapDragAnchor = null;
  });

  function populateMapFormFromWell(well) {
    if (!well) return;
    document.getElementById('mapGroupInput').value = well.group || '';
    document.getElementById('mapDonorInput').value = well.donor || '';
    document.getElementById('mapRoleSelect').value = well.role || 'sample';
    document.getElementById('mapCellsInput').value = well.cellsPerWell || 200000;
  }

  function applyPlateTemplate(type) {
    if (type === 'clear') {
      for (const w of state.wells.values()) {
        w.donor = '';
        w.group = '';
        w.role = 'sample';
        w.cellsPerWell = 200000;
      }
    } else if (type === '4x6') {
      const donors = ['Donor 01', 'Donor 02', 'Donor 03', 'Donor 04'];
      const conds = [
        { g: 'Media (Neg Ctrl)', r: 'negative' },
        { g: 'Peptide Pool A', r: 'sample' },
        { g: 'Peptide Pool B', r: 'sample' },
        { g: 'Peptide Pool C', r: 'sample' },
        { g: 'CEF Recall', r: 'sample' },
        { g: 'PHA (Pos Ctrl)', r: 'positive' },
      ];
      for (let ri = 0; ri < 8; ri++) {
        for (let ci = 0; ci < 12; ci++) {
          const w = state.wells.get(`${ROWS[ri]}${String(ci + 1).padStart(2, '0')}`);
          const c = conds[Math.floor(ci / 2)];
          w.donor = donors[Math.floor(ri / 2)];
          w.group = c.g;
          w.role = c.r;
          w.cellsPerWell = 200000;
        }
      }
    } else if (type === 'triRow') {
      const groups = [
        { g: 'Media (Neg Ctrl)', r: 'negative' },
        { g: 'Antigen 1', r: 'sample' },
        { g: 'Antigen 2', r: 'sample' },
        { g: 'PHA (Pos Ctrl)', r: 'positive' },
      ];
      for (let ri = 0; ri < 8; ri++) {
        for (let ci = 0; ci < 12; ci++) {
          const w = state.wells.get(`${ROWS[ri]}${String(ci + 1).padStart(2, '0')}`);
          const grp = groups[Math.floor(ci / 3)];
          w.donor = `Sample ${ri + 1}`;
          w.group = grp.g;
          w.role = grp.r;
          w.cellsPerWell = 200000;
        }
      }
    } else if (type === 'triCol') {
      for (let ri = 0; ri < 8; ri++) {
        for (let ci = 0; ci < 12; ci++) {
          const w = state.wells.get(`${ROWS[ri]}${String(ci + 1).padStart(2, '0')}`);
          w.donor = 'Plate 1';
          if (ci < 3) {
            w.group = 'Media (Neg Ctrl)';
            w.role = 'negative';
          } else if (ci < 6) {
            w.group = `Condition ${ROWS[ri]}1`;
            w.role = 'sample';
          } else if (ci < 9) {
            w.group = `Condition ${ROWS[ri]}2`;
            w.role = 'sample';
          } else {
            w.group = 'PHA (Pos Ctrl)';
            w.role = 'positive';
          }
          w.cellsPerWell = 200000;
        }
      }
    }
    refreshAllUI();
  }

  // =========================================================================
  // View 3: Results, Charts & Tables
  // =========================================================================
  function renderResultsView() {
    const stats = recomputeStats();
    const { plateQC, groupStats, wellResults } = stats;

    // KPI Cards
    document.getElementById('kpiAnalyzed').textContent = `${plateQC.analyzedCount} / 96`;
    document.getElementById('kpiQcBreakdown').textContent = `${plateQC.flaggedCount} flagged · ${plateQC.excludedCount} excluded`;
    document.getElementById('kpiTotalSpots').textContent = plateQC.totalSpots.toLocaleString();
    document.getElementById('kpiTntcSub').textContent = `${plateQC.tntcCount} TNTC wells`;

    document.getElementById('kpiNegMean').textContent =
      plateQC.negControlMean !== null ? plateQC.negControlMean.toFixed(1) : '—';
    document.getElementById('kpiNegSub').textContent =
      plateQC.negControlCount > 0
        ? `± ${(plateQC.negControlSD || 0).toFixed(1)} SD (n=${plateQC.negControlCount})`
        : 'Assign Neg Ctrl in Plate Map';

    document.getElementById('kpiPosMean').textContent =
      plateQC.posControlMean !== null ? plateQC.posControlMean.toFixed(1) : '—';
    document.getElementById('kpiPosSub').textContent =
      plateQC.posControlCount > 0
        ? `± ${(plateQC.posControlSD || 0).toFixed(1)} SD · S/B ${plateQC.signalToBg ? plateQC.signalToBg.toFixed(1) + '×' : '—'}`
        : 'Assign Pos Ctrl in Plate Map';

    document.getElementById('kpiZPrime').textContent = plateQC.zPrime !== null ? plateQC.zPrime.toFixed(2) : '—';
    document.getElementById('kpiZPrimeStatus').textContent =
      plateQC.zPrime !== null ? `Assay QC: ${plateQC.zPrimeStatus}` : 'Requires ≥2 Pos & Neg Ctrl wells';

    // Donor filter dropdown
    const donorSelect = document.getElementById('chartDonorFilter');
    const donors = [...new Set(groupStats.map((g) => g.donor || 'Unassigned'))];
    const prevVal = state.chartDonorFilter;
    donorSelect.innerHTML =
      '<option value="ALL">All Donors</option>' +
      donors.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');
    donorSelect.value = donors.includes(prevVal) ? prevVal : 'ALL';
    state.chartDonorFilter = donorSelect.value;

    // Bar + Dot Plot
    document.getElementById('groupBarChartContainer').innerHTML = Charts.renderGroupBarChartSvg(groupStats, {
      metric: state.chartMetric,
      donorFilter: state.chartDonorFilter,
    });

    // Spot Size Histogram
    let histSpots = [];
    let histLabel = 'All Valid Wells';
    if (state.histScope === 'well') {
      const w = state.wells.get(state.selectedWellId);
      histSpots = w && w.hasImage ? w.spots : [];
      histLabel = `Well ${state.selectedWellId}`;
    } else {
      for (const w of state.wells.values()) {
        if (w.hasImage && w.qcStatus !== 'excluded' && w.role !== 'blank') {
          histSpots.push(...w.spots);
        }
      }
    }
    document.getElementById('spotHistogramContainer').innerHTML = Charts.renderSpotSizeHistogramSvg(histSpots, histLabel);

    // Group Stats Table
    const gTbody = document.getElementById('groupStatsTbody');
    if (!groupStats.length) {
      gTbody.innerHTML = `<tr><td colspan="14" style="text-align:center;padding:24px;color:var(--ink-muted)">No analyzed wells yet. Load EVOS images or click <strong>Load Demo Plate</strong>.</td></tr>`;
    } else {
      gTbody.innerHTML = groupStats
        .map((g) => {
          const callBadge =
            g.responseCall === 'Positive' || g.responseCall === 'Pass'
              ? 'badge-positive'
              : g.responseCall === 'Neg Ctrl'
                ? 'badge-control'
                : g.responseCall === 'Low Pos'
                  ? 'badge-flagged'
                  : 'badge-negative';
          return `
            <tr>
              <td>${escapeHtml(g.donor || '—')}</td>
              <td><strong>${escapeHtml(g.group)}</strong></td>
              <td>${escapeHtml(g.role)}</td>
              <td class="mono">${g.n}/${g.nTotal}</td>
              <td class="mono"><strong>${g.meanRaw.toFixed(1)}</strong></td>
              <td class="mono">${g.sdRaw.toFixed(1)}</td>
              <td class="mono">${g.cvPct.toFixed(1)}%</td>
              <td class="mono">${g.bgMean.toFixed(1)}</td>
              <td class="mono">${g.meanNet.toFixed(1)}</td>
              <td class="mono"><strong>${Math.round(g.meanNetPerMillion).toLocaleString()}</strong></td>
              <td class="mono">${g.stimulationIndex.toFixed(1)}×</td>
              <td><span class="badge ${callBadge}">${escapeHtml(g.responseCall)}</span></td>
              <td class="mono">${Math.round(g.meanSpotAreaUm2).toLocaleString()}</td>
              <td class="mono">${Math.round(g.meanTotalIOD).toLocaleString()}</td>
            </tr>
          `;
        })
        .join('');
    }

    // Well Results Table
    const query = (document.getElementById('wellTableSearch').value || '').trim().toLowerCase();
    const wTbody = document.getElementById('wellResultsTbody');
    const visibleWells = wellResults.filter((w) => {
      if (!w.hasImage) return false;
      if (!query) return true;
      return (
        w.wellId.toLowerCase().includes(query) ||
        w.donor.toLowerCase().includes(query) ||
        w.group.toLowerCase().includes(query) ||
        w.qcStatus.toLowerCase().includes(query) ||
        w.notes.toLowerCase().includes(query)
      );
    });

    if (!visibleWells.length) {
      wTbody.innerHTML = `<tr><td colspan="14" style="text-align:center;padding:24px;color:var(--ink-muted)">No matching analyzed wells.</td></tr>`;
    } else {
      wTbody.innerHTML = visibleWells
        .map((w) => {
          const qcClass =
            w.qcStatus === 'excluded'
              ? 'badge-excluded'
              : w.qcStatus === 'flagged'
                ? 'badge-flagged'
                : 'badge-positive';
          return `
            <tr class="clickable-row" data-jump-well="${w.wellId}">
              <td class="mono"><strong>${w.wellId}</strong></td>
              <td>${escapeHtml(w.donor || '—')}</td>
              <td>${escapeHtml(w.group)}</td>
              <td>${escapeHtml(w.role)}</td>
              <td class="mono">${w.cellsPerWell.toLocaleString()}</td>
              <td class="mono"><strong>${w.rawSfu}</strong>${w.isTNTC ? ' <span class="badge badge-excluded">TNTC</span>' : ''}</td>
              <td class="mono">${w.netSfu !== null ? w.netSfu.toFixed(1) : '—'}</td>
              <td class="mono"><strong>${w.netSfuPerMillion !== null ? Math.round(w.netSfuPerMillion).toLocaleString() : '—'}</strong></td>
              <td class="mono">${w.meanDiameterUm ? w.meanDiameterUm.toFixed(0) : '—'}</td>
              <td class="mono">${w.meanOD ? w.meanOD.toFixed(2) : '—'}</td>
              <td class="mono">${w.totalIOD ? Math.round(w.totalIOD).toLocaleString() : '—'}</td>
              <td class="mono">${w.coveragePct !== null ? w.coveragePct.toFixed(1) + '%' : '—'}</td>
              <td><span class="badge ${qcClass}">${escapeHtml(w.qcStatus)}</span></td>
              <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis">${escapeHtml(w.notes)}</td>
            </tr>
          `;
        })
        .join('');

      wTbody.querySelectorAll('tr[data-jump-well]').forEach((tr) => {
        tr.addEventListener('click', () => {
          state.selectedWellId = tr.dataset.jumpWell;
          switchView('analyze');
        });
      });
    }
  }

  // =========================================================================
  // View 4: Report & Export Preview
  // =========================================================================
  function renderReportView() {
    const stats = recomputeStats();
    const { plateQC, groupStats } = stats;

    document.getElementById('reportPlateTitle').textContent = state.plateName;
    document.getElementById('reportMetaLine').textContent = `Generated ${new Date().toLocaleString()} · Stain: ${ImageProcessor.STAIN_PRESETS[state.params.stainPreset].label} · Analyzed Wells: ${plateQC.analyzedCount}/96`;

    document.getElementById('reportQcSummaryBox').innerHTML = `
      <div><strong>Total Spots:</strong> <span class="mono">${plateQC.totalSpots.toLocaleString()}</span></div>
      <div><strong>Neg / Pos Ctrl:</strong> <span class="mono">${plateQC.negControlMean !== null ? plateQC.negControlMean.toFixed(1) : '—'} / ${plateQC.posControlMean !== null ? plateQC.posControlMean.toFixed(1) : '—'} SFU</span></div>
      <div><strong>Z'-Factor:</strong> <span class="mono">${plateQC.zPrime !== null ? plateQC.zPrime.toFixed(2) + ' (' + plateQC.zPrimeStatus + ')' : 'N/A'}</span></div>
    `;

    // 96-well montage
    const montage = document.getElementById('reportMontageGrid');
    montage.innerHTML = '';
    for (const id of ALL_WELL_IDS) {
      const w = state.wells.get(id);
      const div = document.createElement('div');
      div.className = 'montage-cell';
      if (w.hasImage && w.thumbUrl) {
        div.innerHTML = `<img src="${w.thumbUrl}" alt="${id}" /><span>${id}: ${w.metrics ? w.metrics.spotCount : 0}</span>`;
      } else {
        div.innerHTML = `<span style="position:static;background:transparent;color:#94a3b8">${id}</span>`;
      }
      montage.appendChild(div);
    }

    // Chart
    document.getElementById('reportChartContainer').innerHTML = Charts.renderGroupBarChartSvg(groupStats, {
      metric: 'netPerMillion',
      donorFilter: 'ALL',
      height: 270,
    });

    // Summary Table
    document.getElementById('reportGroupTbody').innerHTML = groupStats.length
      ? groupStats
          .map(
            (g) => `
          <tr>
            <td>${escapeHtml(g.donor || '—')}</td>
            <td><strong>${escapeHtml(g.group)}</strong></td>
            <td class="mono">${g.n}</td>
            <td class="mono">${g.meanRaw.toFixed(1)}</td>
            <td class="mono">${g.sdRaw.toFixed(1)}</td>
            <td class="mono">${g.bgMean.toFixed(1)}</td>
            <td class="mono">${g.meanNet.toFixed(1)}</td>
            <td class="mono"><strong>${Math.round(g.meanNetPerMillion).toLocaleString()}</strong></td>
            <td class="mono">${g.stimulationIndex.toFixed(1)}×</td>
            <td>${escapeHtml(g.responseCall)}</td>
          </tr>
        `
          )
          .join('')
      : '<tr><td colspan="10" style="text-align:center;color:var(--ink-muted)">No group statistics available yet.</td></tr>';

    // Parameter Audit Trail
    const pRows = Exporter.buildParameterRows(state.plateName, state.params, plateQC).slice(1);
    document.getElementById('reportParamsAudit').innerHTML = pRows
      .map(([k, v]) => `<div><span style="color:var(--ink-muted)">${escapeHtml(k)}:</span> <strong class="mono">${escapeHtml(v)}</strong></div>`)
      .join('');
  }

  // =========================================================================
  // File Downloads & Session Save / Restore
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
    return `${String(base || 'elispot_plate').replace(/[^a-zA-Z0-9._-]+/g, '_')}.${ext}`;
  }

  function downloadSampleEvosTiff() {
    const synth = DemoGenerator.generateSyntheticWell({
      size: 360,
      spotCount: 68,
      seed: 9091,
      stain: 'bcip_nbt',
      addFiber: true,
      addConfluentPairs: true,
    });
    const tiffBuf = TiffDecoder.encodeTiffRGB(synth.width, synth.height, synth.rgba);
    triggerDownload(new Blob([tiffBuf], { type: 'image/tiff' }), 'EVOS7000_Sample_p00_0_B04f00d4.TIF');
  }

  function exportSessionJson() {
    const payload = {
      schema: 'spotsight-elispot-session-v1',
      savedAt: new Date().toISOString(),
      plateName: state.plateName,
      params: state.params,
      statsConfig: state.statsConfig,
      wells: ALL_WELL_IDS.map((id) => {
        const w = state.wells.get(id);
        return {
          wellId: w.wellId,
          filename: w.filename,
          donor: w.donor,
          group: w.group,
          role: w.role,
          cellsPerWell: w.cellsPerWell,
          qcStatus: w.qcStatus,
          notes: w.notes,
          customRoi: w.customRoi,
          manualSpots: w.spots.filter((s) => s.manual),
          metrics: w.metrics,
        };
      }),
    };
    triggerDownload(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      safeFilename(`${state.plateName}_session`, 'json')
    );
  }

  async function importSessionJson(file) {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || data.schema !== 'spotsight-elispot-session-v1') {
        throw new Error('Unrecognized session JSON format.');
      }
      state.plateName = data.plateName || state.plateName;
      document.getElementById('plateNameInput').value = state.plateName;
      state.params = { ...ImageProcessor.DEFAULT_PARAMS, ...(data.params || {}) };
      state.statsConfig = { ...StatsEngine.DEFAULT_STATS_CONFIG, ...(data.statsConfig || {}) };
      syncParamInputsFromState();

      for (const saved of data.wells || []) {
        const w = state.wells.get(saved.wellId);
        if (!w) continue;
        w.donor = saved.donor || '';
        w.group = saved.group || '';
        w.role = saved.role || 'sample';
        w.cellsPerWell = saved.cellsPerWell || 200000;
        w.notes = saved.notes || '';
        w.customRoi = saved.customRoi || null;
        if (w.hasImage) {
          w.qcStatus = saved.qcStatus && saved.qcStatus !== 'empty' ? saved.qcStatus : 'valid';
          runAnalysisOnWell(w, true);
          if (saved.manualSpots && saved.manualSpots.length) {
            w.spots.push(...saved.manualSpots);
            w.metrics = ImageProcessor.summarizeSpots(w.spots, w.roi.radius, w.umPerPx, state.params);
            renderWellThumbnail(w);
          }
        }
      }
      refreshAllUI();
    } catch (err) {
      alert(`Could not load session: ${err.message}`);
    }
  }

  function exportPlateMapCsv() {
    const rows = [['Well', 'Donor', 'Group', 'Role', 'Cells_Per_Well']];
    for (const id of ALL_WELL_IDS) {
      const w = state.wells.get(id);
      rows.push([id, w.donor, w.group, w.role, w.cellsPerWell]);
    }
    triggerDownload(new Blob([Exporter.toCsv(rows)], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_platemap`, 'csv'));
  }

  async function importPlateMapCsv(file) {
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) return;
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map((s) => s.replace(/^"|"$/g, '').trim());
        const wellId = FilenameParser.formatWellId(cols[0]?.[0], cols[0]?.slice(1));
        if (!wellId || !state.wells.has(wellId)) continue;
        const w = state.wells.get(wellId);
        w.donor = cols[1] || '';
        w.group = cols[2] || '';
        w.role = ['sample', 'negative', 'positive', 'blank'].includes((cols[3] || '').toLowerCase())
          ? cols[3].toLowerCase()
          : 'sample';
        const cells = parseInt(cols[4], 10);
        if (cells > 0) w.cellsPerWell = cells;
      }
      refreshAllUI();
    } catch (err) {
      alert(`Plate map CSV import failed: ${err.message}`);
    }
  }

  // =========================================================================
  // UI Navigation, Parameter Sync & Event Binding
  // =========================================================================
  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.workspace-view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });
    if (viewName === 'platemap') renderPlateMapGrid();
    else if (viewName === 'results') renderResultsView();
    else if (viewName === 'report') renderReportView();
    else {
      renderPlateGrid();
      renderInspector();
    }
  }

  function syncParamInputsFromState() {
    const p = state.params;
    document.getElementById('paramStainPreset').value = p.stainPreset;
    document.getElementById('paramSensitivity').value = p.sensitivity;
    document.getElementById('valSensitivity').textContent = Number(p.sensitivity).toFixed(3);
    document.getElementById('paramRoiMargin').value = p.roiMarginPct;
    document.getElementById('valRoiMargin').textContent = `${p.roiMarginPct}%`;
    document.getElementById('paramMinArea').value = p.minSpotAreaUm2;
    document.getElementById('valMinArea').textContent = Number(p.minSpotAreaUm2).toLocaleString();
    document.getElementById('paramMaxArea').value = p.maxSpotAreaUm2;
    document.getElementById('valMaxArea').textContent = Number(p.maxSpotAreaUm2).toLocaleString();
    document.getElementById('paramCircularity').value = p.minCircularity;
    document.getElementById('valCircularity').textContent = Number(p.minCircularity).toFixed(2);
    document.getElementById('paramSplitSens').value = p.splitSensitivity;
    document.getElementById('valSplitSens').textContent = Number(p.splitSensitivity).toFixed(2);
    document.getElementById('paramWatershedEnabled').checked = Boolean(p.watershedSplit);
    document.getElementById('paramWellDiam').value = p.wellDiameterUm;
  }

  function livePreviewActiveWell() {
    const well = state.wells.get(state.selectedWellId);
    if (well && well.hasImage) {
      runAnalysisOnWell(well, true);
      recomputeStats();
      renderPlateGrid();
      renderInspector();
    }
  }

  function refreshAllUI() {
    recomputeStats();
    renderPlateGrid();
    renderInspector();
    if (state.activeView === 'platemap') renderPlateMapGrid();
    if (state.activeView === 'results') renderResultsView();
    if (state.activeView === 'report') renderReportView();
  }

  function stepSelectedWell(deltaRow, deltaCol) {
    const rc = wellIdToRowCol(state.selectedWellId) || { row: 0, col: 0 };
    const nr = (rc.row + deltaRow + 8) % 8;
    const nc = (rc.col + deltaCol + 12) % 12;
    state.selectedWellId = `${ROWS[nr]}${String(nc + 1).padStart(2, '0')}`;
    state.zoom = 1.0;
    state.panX = 0;
    state.panY = 0;
    renderPlateGrid();
    renderInspector();
  }

  function init() {
    syncParamInputsFromState();

    // Navigation Tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Plate Name Input
    document.getElementById('plateNameInput').addEventListener('input', (e) => {
      state.plateName = e.target.value.trim() || 'Untitled_EVOS7000_Plate';
    });

    // File Upload Triggers
    const imgInput = document.getElementById('fileInputImages');
    const folderInput = document.getElementById('fileInputFolder');
    const sessionInput = document.getElementById('fileInputSession');
    const mapInput = document.getElementById('fileInputPlateMap');

    document.getElementById('btnUploadImages').addEventListener('click', () => imgInput.click());
    document.getElementById('btnOnboardingUpload').addEventListener('click', () => imgInput.click());
    document.getElementById('btnUploadFolder').addEventListener('click', () => folderInput.click());
    document.getElementById('btnLoadSession').addEventListener('click', () => sessionInput.click());
    document.getElementById('btnImportPlateMap').addEventListener('click', () => mapInput.click());

    imgInput.addEventListener('change', (e) => {
      if (e.target.files.length) handleIncomingFiles(e.target.files);
      e.target.value = '';
    });
    folderInput.addEventListener('change', (e) => {
      if (e.target.files.length) handleIncomingFiles(e.target.files);
      e.target.value = '';
    });
    sessionInput.addEventListener('change', (e) => {
      if (e.target.files[0]) importSessionJson(e.target.files[0]);
      e.target.value = '';
    });
    mapInput.addEventListener('change', (e) => {
      if (e.target.files[0]) importPlateMapCsv(e.target.files[0]);
      e.target.value = '';
    });

    // Demo & Sample TIFF triggers
    document.getElementById('btnLoadDemo').addEventListener('click', loadDemoPlate);
    document.getElementById('btnOnboardingDemo').addEventListener('click', loadDemoPlate);
    document.getElementById('btnDownloadSampleTiff').addEventListener('click', downloadSampleEvosTiff);
    document.getElementById('btnDownloadSampleTiff2').addEventListener('click', downloadSampleEvosTiff);

    // Global Drag & Drop
    let dragDepth = 0;
    const dropOverlay = document.getElementById('dropOverlay');
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleIncomingFiles(e.dataTransfer.files);
      }
    });

    // Unmatched Mapping Modal buttons
    document.getElementById('btnAutoFillUnmatched').addEventListener('click', () => {
      const emptyWells = ALL_WELL_IDS.filter((id) => !state.wells.get(id).hasImage);
      document.querySelectorAll('.unmatched-well-select').forEach((sel, idx) => {
        sel.value = emptyWells[idx] || '';
      });
    });
    document.getElementById('btnCancelUnmatched').addEventListener('click', closeUnmatchedModal);
    document.getElementById('btnConfirmUnmatched').addEventListener('click', () => {
      const entries = [];
      document.querySelectorAll('.unmatched-well-select').forEach((sel) => {
        const wellId = sel.value;
        const idx = parseInt(sel.dataset.idx, 10);
        if (wellId && state.pendingUnmatched[idx]) {
          entries.push({ wellId, file: state.pendingUnmatched[idx] });
        }
      });
      closeUnmatchedModal();
      if (entries.length) ingestMappedFiles(entries);
    });

    // Plate Display Mode Switcher
    document.querySelectorAll('[data-plate-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.plateDisplayMode = btn.dataset.plateMode;
        document.querySelectorAll('[data-plate-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPlateGrid();
      });
    });

    document.getElementById('btnReanalyzeAll').addEventListener('click', reanalyzeAllWells);

    // Detection Parameters Live Preview
    const bindParam = (id, key, parseFn) => {
      document.getElementById(id).addEventListener('input', (e) => {
        state.params[key] = parseFn(e.target);
        syncParamInputsFromState();
        livePreviewActiveWell();
      });
    };
    bindParam('paramStainPreset', 'stainPreset', (el) => el.value);
    bindParam('paramSensitivity', 'sensitivity', (el) => parseFloat(el.value));
    bindParam('paramRoiMargin', 'roiMarginPct', (el) => parseInt(el.value, 10));
    bindParam('paramMinArea', 'minSpotAreaUm2', (el) => parseInt(el.value, 10));
    bindParam('paramMaxArea', 'maxSpotAreaUm2', (el) => parseInt(el.value, 10));
    bindParam('paramCircularity', 'minCircularity', (el) => parseFloat(el.value));
    bindParam('paramSplitSens', 'splitSensitivity', (el) => parseFloat(el.value));
    bindParam('paramWatershedEnabled', 'watershedSplit', (el) => el.checked);
    bindParam('paramWellDiam', 'wellDiameterUm', (el) => Math.max(1000, parseInt(el.value, 10) || 6400));

    document.getElementById('btnResetParams').addEventListener('click', () => {
      state.params = { ...ImageProcessor.DEFAULT_PARAMS };
      syncParamInputsFromState();
      livePreviewActiveWell();
    });

    // Well Inspector Controls
    document.getElementById('btnPrevWell').addEventListener('click', () => stepSelectedWell(0, -1));
    document.getElementById('btnNextWell').addEventListener('click', () => stepSelectedWell(0, 1));

    document.querySelectorAll('[data-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.canvasLayer = btn.dataset.layer;
        document.querySelectorAll('[data-layer]').forEach((b) => b.classList.toggle('active', b === btn));
        renderInspector();
      });
    });

    document.getElementById('toggleEnhanceContrast').addEventListener('change', (e) => {
      state.enhanceContrast = e.target.checked;
      renderInspector();
    });

    document.getElementById('btnZoomIn').addEventListener('click', () => {
      state.zoom = Math.min(4.0, Math.round((state.zoom + 0.5) * 2) / 2);
      renderInspector();
    });
    document.getElementById('btnZoomOut').addEventListener('click', () => {
      state.zoom = Math.max(1.0, Math.round((state.zoom - 0.5) * 2) / 2);
      if (state.zoom === 1.0) {
        state.panX = 0;
        state.panY = 0;
      }
      renderInspector();
    });

    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.inspectorTool = btn.dataset.tool;
        document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('tool-btn-active', b === btn));
        renderInspector();
      });
    });

    document.getElementById('btnResetWellRoi').addEventListener('click', () => {
      const w = state.wells.get(state.selectedWellId);
      if (w && w.hasImage) {
        w.customRoi = null;
        runAnalysisOnWell(w, false);
        refreshAllUI();
      }
    });

    document.getElementById('btnUndoSpotEdit').addEventListener('click', () => {
      const w = state.wells.get(state.selectedWellId);
      if (w && w.undoStack.length) {
        w.spots = w.undoStack.pop();
        updateWellMetricsAfterManualEdit(w);
      }
    });

    document.getElementById('btnRedetectWell').addEventListener('click', () => {
      const w = state.wells.get(state.selectedWellId);
      if (w && w.hasImage) {
        runAnalysisOnWell(w, true);
        refreshAllUI();
      }
    });

    document.querySelectorAll('[data-qc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = state.wells.get(state.selectedWellId);
        if (!w || !w.hasImage) return;
        w.qcStatus = btn.dataset.qc;
        refreshAllUI();
      });
    });

    document.getElementById('wellNoteInput').addEventListener('input', (e) => {
      const w = state.wells.get(state.selectedWellId);
      if (w) w.notes = e.target.value;
    });

    // Keyboard navigation on Plate view
    window.addEventListener('keydown', (e) => {
      if (state.activeView !== 'analyze') return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepSelectedWell(0, 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepSelectedWell(0, -1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        stepSelectedWell(1, 0);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        stepSelectedWell(-1, 0);
      }
    });

    bindInspectorCanvasEvents();

    // Plate Map Designer Actions
    document.getElementById('btnSelectAllMap').addEventListener('click', () => {
      for (const id of ALL_WELL_IDS) state.mapSelection.add(id);
      renderPlateMapGrid();
    });

    document.getElementById('plateMapForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const group = document.getElementById('mapGroupInput').value.trim();
      const donor = document.getElementById('mapDonorInput').value.trim();
      const role = document.getElementById('mapRoleSelect').value;
      const cells = Math.max(1000, parseInt(document.getElementById('mapCellsInput').value, 10) || 200000);
      for (const id of state.mapSelection) {
        const w = state.wells.get(id);
        w.group = group;
        w.donor = donor;
        w.role = role;
        w.cellsPerWell = cells;
      }
      refreshAllUI();
    });

    document.getElementById('btnClearSelectedMap').addEventListener('click', () => {
      for (const id of state.mapSelection) {
        const w = state.wells.get(id);
        w.group = '';
        w.donor = '';
        w.role = 'sample';
        w.cellsPerWell = 200000;
      }
      refreshAllUI();
    });

    document.getElementById('tpl4x6Quad').addEventListener('click', () => applyPlateTemplate('4x6'));
    document.getElementById('tplTriplicatesRow').addEventListener('click', () => applyPlateTemplate('triRow'));
    document.getElementById('tplTriplicatesCol').addEventListener('click', () => applyPlateTemplate('triCol'));
    document.getElementById('tplClearAll').addEventListener('click', () => applyPlateTemplate('clear'));
    document.getElementById('btnExportPlateMap').addEventListener('click', exportPlateMapCsv);

    // Results & Charts Controls
    document.querySelectorAll('[data-chart-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.chartMetric = btn.dataset.chartMetric;
        document.querySelectorAll('[data-chart-metric]').forEach((b) => b.classList.toggle('active', b === btn));
        renderResultsView();
      });
    });

    document.getElementById('chartDonorFilter').addEventListener('change', (e) => {
      state.chartDonorFilter = e.target.value;
      renderResultsView();
    });

    document.querySelectorAll('[data-hist-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.histScope = btn.dataset.histScope;
        document.querySelectorAll('[data-hist-scope]').forEach((b) => b.classList.toggle('active', b === btn));
        renderResultsView();
      });
    });

    document.getElementById('statDonorMatched').addEventListener('change', (e) => {
      state.statsConfig.matchNegControlByDonor = e.target.checked;
      renderResultsView();
    });
    document.getElementById('statMinNetPerM').addEventListener('input', (e) => {
      state.statsConfig.minNetSfuPerMillion = Math.max(0, parseFloat(e.target.value) || 0);
      renderResultsView();
    });
    document.getElementById('statMinSI').addEventListener('input', (e) => {
      state.statsConfig.minStimulationIndex = Math.max(1, parseFloat(e.target.value) || 1);
      renderResultsView();
    });
    document.getElementById('wellTableSearch').addEventListener('input', renderResultsView);

    // Report & Export Buttons
    document.getElementById('btnExportXlsx').addEventListener('click', () => {
      const stats = recomputeStats();
      const bytes = Exporter.generatePlateXlsx(state.plateName, stats, state.params);
      triggerDownload(
        new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        safeFilename(state.plateName, 'xlsx')
      );
    });

    document.getElementById('btnExportGroupCsv').addEventListener('click', () => {
      const stats = recomputeStats();
      const csv = Exporter.toCsv(Exporter.buildGroupRows(stats.groupStats));
      triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_group_stats`, 'csv'));
    });

    document.getElementById('btnExportWellCsv').addEventListener('click', () => {
      const stats = recomputeStats();
      const csv = Exporter.toCsv(Exporter.buildWellRows(stats.wellResults));
      triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_well_results`, 'csv'));
    });

    document.getElementById('btnExportSpotCsv').addEventListener('click', () => {
      const csv = Exporter.toCsv(Exporter.buildSpotLevelRows(state.wells));
      triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), safeFilename(`${state.plateName}_all_spots`, 'csv'));
    });

    document.getElementById('btnSaveSession').addEventListener('click', exportSessionJson);
    document.getElementById('btnPrintPdf').addEventListener('click', () => {
      renderReportView();
      window.print();
    });

    // Initial render
    refreshAllUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
