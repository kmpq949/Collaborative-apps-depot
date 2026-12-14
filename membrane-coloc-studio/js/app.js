/*
 * MembraneColoc Studio — Main Interactive Browser Controller
 * Connects TiffDecoder, Segmentation, Colocalization, DemoData, and Exporters.
 * 100% client-side, file:// compatible (classic script using window.MembraneColoc).
 */
(function () {
  'use strict';

  const MC = window.MembraneColoc || {};
  const TiffDecoder = MC.TiffDecoder;
  const Segmentation = MC.Segmentation;
  const SamMembrane = MC.SamMembrane;
  const Colocalization = MC.Colocalization;
  const DemoData = MC.DemoData;
  const PlateBatch = MC.PlateBatch;
  const Exporters = MC.Exporters;

  const CH_META = {
    hoechst: { name: 'Hoechst 33342', color: [56, 189, 248], css: '#38bdf8' },
    poi: { name: 'POI (FITC)', color: [34, 197, 94], css: '#22c55e' },
    cellmask: { name: 'CellMask (TxRed)', color: [239, 68, 68], css: '#ef4444' },
    cy7: { name: 'CellBrite (Cy7)', color: [226, 232, 240], css: '#e2e8f0' },
  };
  const CH_KEYS = ['hoechst', 'poi', 'cellmask', 'cy7'];

  const state = {
    fovName: 'FOV_1',
    width: 0,
    height: 0,
    umPerPixel: 0.069,
    scaleBarBox: null,
    channels: {
      hoechst: null,
      poi: null,
      cellmask: null,
      cy7: null,
    },
    workChannels: null,
    display: {
      hoechst: { visible: true, min: 5, max: 200 },
      poi: { visible: true, min: 4, max: 140 },
      cellmask: { visible: true, min: 10, max: 220 },
      cy7: { visible: true, min: 8, max: 85 },
    },
    seg: null,
    analysis: null,
    excludedCellIds: new Set(),
    selectedCellId: null,
    viewMode: 'merge',
    toolMode: 'pan', // 'pan' | 'line' | 'exclude' | 'sam-point' | 'sam-box'
    showMaskOverlay: true,
    showCellIds: false,
    overlayOpacity: 0.65,
    swipeFrac: 0.5,
    zoom: 1,
    panX: 0,
    panY: 0,
    lineCoords: null, // { x0, y0, x1, y1 } in full-res coords
    lineProfile: null,
    pendingReplaceChannel: null,
    offscreenCanvas: null,
    offscreenSwipeCanvas: null,
    offscreenDirty: true,
    isDragging: false,
    dragStart: null,
    isDraggingSwipe: false,
    isDraggingLine: false,
    // SAM Closed-Loop Membrane State
    samCtx: null,
    samCtxKey: '',
    samLoops: [],
    activeSamLoopIdx: -1,
    isDraggingSamBox: false,
    samBoxPreview: null,
    // Multi-Well Plate Batch State
    plateFovs: [],
    activeFovIndex: -1,
    plateFormat: 96,
    plateMetric: 'poiMemFracPct',
    plateSubtab: 'fovs',
    batchRunning: false,
    batchCancelRequested: false,
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function setStatus(text, mode) {
    const dot = $('statusDot');
    const txt = $('statusText');
    if (txt) txt.textContent = text;
    if (dot) {
      dot.className = `status-dot ${mode || 'ok'}`;
    }
  }

  function formatNum(v, digits) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    return v.toFixed(digits ?? 2);
  }

  function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error(`Failed to read ${file.name}`));
      reader.readAsArrayBuffer(file);
    });
  }

  async function resolveAndReadBytes(fileOrEntry) {
    const name = fileOrEntry.name || 'image';
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const file =
          fileOrEntry && typeof fileOrEntry.getFile === 'function'
            ? await fileOrEntry.getFile()
            : fileOrEntry && fileOrEntry.handle && typeof fileOrEntry.handle.getFile === 'function'
            ? await fileOrEntry.handle.getFile()
            : fileOrEntry;
        let ab;
        if (typeof file.arrayBuffer === 'function') {
          try {
            ab = await file.arrayBuffer();
          } catch (_e) {
            ab = await readFileAsArrayBuffer(file);
          }
        } else {
          ab = await readFileAsArrayBuffer(file);
        }
        return { file, name: file.name || name, ab };
      } catch (err) {
        lastErr = err;
        // Brief retry in case cloud-synced folder (OneDrive/SharePoint) is hydrating the file on first read
        if (attempt === 0) await new Promise((r) => setTimeout(r, 180));
      }
    }
    if (lastErr && (lastErr.name === 'NotFoundError' || /could not be found/i.test(lastErr.message))) {
      throw new Error(
        `Could not read "${name}" from disk. If this folder is in OneDrive/SharePoint/Box, right-click the folder → "Always keep on this device" (or copy locally) and retry.`
      );
    }
    throw lastErr || new Error(`Unable to read "${name}".`);
  }

  // --- Image Decoding (TIFF + PNG/JPG) ---
  async function decodeImageFile(fileOrEntry) {
    const { file, name, ab } = await resolveAndReadBytes(fileOrEntry);
    if (TiffDecoder.isTiffBuffer(ab)) {
      const decoded = await TiffDecoder.decodeTiff(ab);
      return decoded.pages.map((page, idx) => ({
        filename: decoded.pageCount > 1 ? `${name} [Page ${idx + 1}]` : name,
        ...page,
      }));
    }

    // PNG / JPG / WebP via browser image decode
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`Unable to decode image: ${name}`));
        el.src = url;
      });
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const idata = ctx.getImageData(0, 0, c.width, c.height);
      const page = TiffDecoder.decodeRgbaImageData(idata.data, c.width, c.height);
      return [{ filename: name, ...page }];
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function collectFilesFromDirectoryHandle(dirHandle, out) {
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'file') {
        if (!entry.name.startsWith('.') && !entry.name.startsWith('._') && /\.(tiff?|png|jpe?g|webp)$/i.test(entry.name)) {
          out.push({ name: entry.name, handle: entry });
        }
      } else if (entry.kind === 'directory' && !entry.name.startsWith('.')) {
        await collectFilesFromDirectoryHandle(entry, out);
      }
    }
  }

  function readAllDirectoryEntries(reader) {
    return new Promise((resolve, reject) => {
      const all = [];
      function step() {
        reader.readEntries((batch) => {
          if (!batch.length) resolve(all);
          else { all.push(...batch); step(); }
        }, reject);
      }
      step();
    });
  }

  async function collectFilesFromWebkitEntry(entry, out) {
    if (!entry || entry.name.startsWith('.') || entry.name.startsWith('._')) return;
    if (entry.isFile) {
      if (/\.(tiff?|png|jpe?g|webp)$/i.test(entry.name)) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        out.push(file);
      }
    } else if (entry.isDirectory) {
      const entries = await readAllDirectoryEntries(entry.createReader());
      for (const child of entries) {
        await collectFilesFromWebkitEntry(child, out);
      }
    }
  }

  function makeCompactFovResult(seg, analysis) {
    return {
      nucleiCount: seg.nucleiCount,
      mergedInterfaces: seg.mergedInterfaces,
      cy7Agreement: { ...seg.cy7Agreement },
      summary: { ...analysis.summary },
      activeRoi: {
        pixelCount: analysis.activeRoi.pixelCount,
        pearsonR: analysis.activeRoi.pearsonR,
        spearmanRho: analysis.activeRoi.spearmanRho,
        tM1: analysis.activeRoi.tM1,
        tM2: analysis.activeRoi.tM2,
        liICQ: analysis.activeRoi.liICQ,
        costesShuffle: analysis.activeRoi.costesShuffle,
      },
      regions: {
        membrane: { pearsonR: analysis.regions.membrane.pearsonR, tM1: analysis.regions.membrane.tM1, tM2: analysis.regions.membrane.tM2 },
        cells: { pearsonR: analysis.regions.cells.pearsonR, tM1: analysis.regions.cells.tM1, tM2: analysis.regions.cells.tM2 },
      },
      perCell: analysis.perCell.map((c) => ({ ...c })),
    };
  }

  function syncActiveFovToPlate() {
    const idx = state.activeFovIndex;
    if (idx < 0 || idx >= state.plateFovs.length || !state.seg || !state.analysis) return;
    const fov = state.plateFovs[idx];
    fov.status = 'done';
    fov.error = null;
    fov.excludedCellIds = Array.from(state.excludedCellIds);
    fov.result = makeCompactFovResult(state.seg, state.analysis);
    renderPlatePanel();
  }

  function getChannelTokenMap() {
    return {
      hoechst: ($('tokenHoechst') && $('tokenHoechst').value) || 'w0',
      poi: ($('tokenPoi') && $('tokenPoi').value) || 'w1',
      cellmask: ($('tokenCellmask') && $('tokenCellmask').value) || 'w2',
      cy7: ($('tokenCy7') && $('tokenCy7').value) || 'w4, w3',
    };
  }

  async function decodeFovIntoState(fov) {
    if (fov.demoSpec) {
      const demo = DemoData.generateDemoDataset(fov.demoSpec);
      state.fovName = fov.name;
      state.width = demo.width;
      state.height = demo.height;
      state.umPerPixel = demo.umPerPixel;
      state.scaleBarBox = demo.scaleBarBox;
      CH_KEYS.forEach((k) => {
        state.channels[k] = { ...demo.channels[k], width: demo.width, height: demo.height };
      });
      $('fovNameInput').value = state.fovName;
      $('umPerPixelInput').value = String(state.umPerPixel);
      $('memWidthSlider').value = '4';
      $('memWidthVal').textContent = '4 px';
      return;
    }

    const entries = [];
    for (const f of fov.files) {
      const pages = await decodeImageFile(f);
      entries.push(...pages);
    }
    if (!entries.length) throw new Error(`No decodable images in ${fov.displayName}`);

    const assigned = TiffDecoder.autoAssignChannels(entries, getChannelTokenMap());
    const ref = assigned.cy7 || assigned.cellmask || assigned.hoechst || assigned.poi || entries[0];
    state.width = ref.width;
    state.height = ref.height;
    state.scaleBarBox = null;
    CH_KEYS.forEach((k) => {
      const ch = assigned[k];
      if (ch && ch.width === state.width && ch.height === state.height) {
        state.channels[k] = ch;
        if (ch.scaleBarBox && !state.scaleBarBox) state.scaleBarBox = ch.scaleBarBox;
      } else {
        state.channels[k] = null;
      }
    });

    state.fovName = fov.name;
    $('fovNameInput').value = state.fovName;
    if (state.scaleBarBox && state.scaleBarBox.barWidthPx >= 20) {
      const estUm = +(10 / state.scaleBarBox.barWidthPx).toFixed(4);
      if (estUm >= 0.02 && estUm <= 1.0) {
        state.umPerPixel = estUm;
        $('umPerPixelInput').value = String(estUm);
      }
    }
  }

  function resetSamState() {
    state.samCtx = null;
    state.samCtxKey = '';
    state.samLoops = [];
    state.activeSamLoopIdx = -1;
    state.isDraggingSamBox = false;
    state.samBoxPreview = null;
  }

  async function activatePlateFov(index, shouldAnalyze) {
    if (index < 0 || index >= state.plateFovs.length) return;
    state.activeFovIndex = index;
    const fov = state.plateFovs[index];
    setStatus(`Loading ${fov.displayName} (${fov.files ? fov.files.length : 4} channels)…`, 'busy');
    try {
      await decodeFovIntoState(fov);
      resetSamState();
      state.excludedCellIds = new Set(fov.excludedCellIds || []);
      state.selectedCellId = null;
      state.lineCoords = null;
      state.lineProfile = null;
      updateChannelFileLabels();
      autoContrastAll(false);
      fitImageToStage();
      renderPlatePanel();
      if (shouldAnalyze !== false) {
        await runFullAnalysisSync();
      }
    } catch (err) {
      fov.status = 'error';
      fov.error = err.message;
      renderPlatePanel();
      setStatus(`Error loading ${fov.displayName}: ${err.message}`, 'idle');
    }
  }

  async function handleFileList(fileList, targetChannel) {
    const files = Array.from(fileList || []).filter((f) => {
      const name = String((f && f.name) || '');
      if (!name || name.startsWith('.') || name.startsWith('._')) return false;
      if (typeof f.size === 'number' && f.size === 0) return false;
      return /\.(tiff?|png|jpe?g|webp)$/i.test(name);
    });
    if (!files.length) return;

    if (targetChannel) {
      setStatus(`Decoding ${files[0].name} for ${CH_META[targetChannel].name}…`, 'busy');
      try {
        const pages = await decodeImageFile(files[0]);
        const entry = pages[0];
        if (!state.width || (entry.width === state.width && entry.height === state.height)) {
          state.width = entry.width;
          state.height = entry.height;
          state.channels[targetChannel] = entry;
          if (entry.scaleBarBox && !state.scaleBarBox) state.scaleBarBox = entry.scaleBarBox;
        } else {
          state.width = entry.width;
          state.height = entry.height;
          CH_KEYS.forEach((k) => { state.channels[k] = null; });
          state.channels[targetChannel] = entry;
          state.scaleBarBox = entry.scaleBarBox || null;
        }
        resetSamState();
        state.excludedCellIds = new Set();
        state.selectedCellId = null;
        state.lineCoords = null;
        updateChannelFileLabels();
        autoContrastAll(false);
        fitImageToStage();
        runFullAnalysis();
      } catch (err) {
        console.error(err);
        setStatus(`Error decoding file: ${err.message}`, 'idle');
      }
      return;
    }

    // Group files into multi-well / multi-FOV queue automatically!
    const grouped = PlateBatch.groupFilesIntoFovs(files);
    if (!grouped.fovs.length) {
      setStatus('No supported TIFF/PNG/JPG microscopy files found.', 'idle');
      return;
    }

    state.plateFovs = grouped.fovs;
    state.plateFormat = grouped.plateFormat;
    $('plateFormatSelect').value = String(grouped.plateFormat);

    // Activate & analyze the first FOV immediately so the user can inspect Cy7 segmentation settings
    await activatePlateFov(0, true);

    if (grouped.fovs.length > 1 && grouped.fovs[0].status !== 'error') {
      setStatus(
        `Queued ${grouped.fovs.length} FOVs across ${grouped.wellCount || grouped.fovs.length} wells. Inspect ${grouped.fovs[0].displayName}, then click "Analyze All FOVs" to process the full plate.`,
        'ok'
      );
    }
  }

  async function runBatchIndices(indices, label) {
    if (state.batchRunning || !indices.length) return;
    state.batchRunning = true;
    state.batchCancelRequested = false;
    $('btnRunBatchAll').disabled = true;
    if ($('btnAnalyzeActiveWell')) $('btnAnalyzeActiveWell').disabled = true;
    $('btnCancelBatch').hidden = false;
    $('plateProgressWrap').hidden = false;

    const total = indices.length;
    let done = 0;
    const tStart = performance.now();

    for (let step = 0; step < total; step++) {
      if (state.batchCancelRequested) break;
      const i = indices[step];
      const fov = state.plateFovs[i];
      fov.status = 'running';
      state.activeFovIndex = i;
      const pct = Math.round((step / total) * 100);
      $('plateProgressText').textContent = `Analyzing ${fov.displayName} (${step + 1} / ${total})…`;
      $('plateProgressPct').textContent = `${pct}%`;
      $('plateProgressFill').style.width = `${pct}%`;
      renderPlatePanel();

      await new Promise((r) => setTimeout(r, 12));

      try {
        await decodeFovIntoState(fov);
        resetSamState();
        state.excludedCellIds = new Set(fov.excludedCellIds || []);
        state.selectedCellId = null;
        state.lineCoords = null;
        updateChannelFileLabels();
        autoContrastAll(false);
        await runFullAnalysisSync();
        done++;
      } catch (err) {
        console.error(err);
        fov.status = 'error';
        fov.error = err.message;
      }
    }

    state.batchRunning = false;
    $('btnRunBatchAll').disabled = false;
    if ($('btnAnalyzeActiveWell')) $('btnAnalyzeActiveWell').disabled = false;
    $('btnCancelBatch').hidden = true;
    $('plateProgressFill').style.width = '100%';
    $('plateProgressPct').textContent = '100%';
    $('plateProgressText').textContent = state.batchCancelRequested
      ? `Cancelled after ${done}/${total} FOVs`
      : `${label || 'Batch'} completed ${done}/${total} FOVs in ${formatNum((performance.now() - tStart) / 1000, 1)} s`;

    fitImageToStage();
    renderStage();
    renderPlatePanel();
    const agg = PlateBatch.aggregatePlateResults(state.plateFovs);
    setStatus(
      `Plate batch complete: ${done}/${total} FOVs analyzed (${agg.wells.length} well${agg.wells.length === 1 ? '' : 's'} pooled). Click any well or field pill to inspect, or export 5-sheet Plate Excel (.xlsx).`,
      'ok'
    );
  }

  async function runBatchAnalyzeAll() {
    const allIdx = state.plateFovs.map((_, i) => i);
    await runBatchIndices(allIdx, 'Plate');
  }

  async function runBatchAnalyzeActiveWell() {
    const active = state.activeFovIndex >= 0 ? state.plateFovs[state.activeFovIndex] : null;
    if (!active) return;
    const wellIdx = [];
    state.plateFovs.forEach((f, idx) => {
      if (f.wellId === active.wellId) wellIdx.push(idx);
    });
    await runBatchIndices(wellIdx, `Well ${active.wellId}`);
  }

  async function loadDemo(phenotype) {
    if (phenotype === 'plate-6well') {
      setStatus('Generating 6-well synthetic plate across 3 trafficking conditions…', 'busy');
      const plateSpecs = [
        { wellId: 'A01', fieldId: 'F0', condition: 'Control (Membrane)', phenotype: 'membrane', seed: 2026 },
        { wellId: 'A02', fieldId: 'F0', condition: 'Control (Membrane)', phenotype: 'membrane', seed: 2027 },
        { wellId: 'B01', fieldId: 'F0', condition: '10 nM Treatment (Mixed)', phenotype: 'mixed', seed: 2031 },
        { wellId: 'B02', fieldId: 'F0', condition: '10 nM Treatment (Mixed)', phenotype: 'mixed', seed: 2032 },
        { wellId: 'C01', fieldId: 'F0', condition: '100 nM Treatment (Internalized)', phenotype: 'internalized', seed: 2041 },
        { wellId: 'C02', fieldId: 'F0', condition: '100 nM Treatment (Internalized)', phenotype: 'internalized', seed: 2042 },
      ];
      state.plateFormat = 96;
      $('plateFormatSelect').value = '96';
      state.plateFovs = plateSpecs.map((s) => ({
        id: `${s.wellId}__${s.fieldId}`,
        wellId: s.wellId,
        fieldId: s.fieldId,
        name: `${s.wellId}_${s.fieldId}`,
        displayName: `${s.wellId} · ${s.fieldId}`,
        condition: s.condition,
        files: [],
        demoSpec: { width: 320, height: 320, seed: s.seed, phenotype: s.phenotype },
        status: 'pending',
        error: null,
        result: null,
        excludedCellIds: [],
      }));
      await runBatchAnalyzeAll();
      return;
    }

    setStatus('Generating realistic 4-channel synthetic microscopy demo…', 'busy');
    const condMap = {
      mixed: 'Mixed Membrane + Puncta',
      membrane: 'Membrane-Enriched POI',
      internalized: 'Internalized POI',
    };
    state.plateFormat = 96;
    $('plateFormatSelect').value = '96';
    state.plateFovs = [
      {
        id: 'D06__F0',
        wellId: 'D06',
        fieldId: 'F0',
        name: `Demo_${phenotype || 'mixed'}_D06_F0`,
        displayName: 'D06 · F0',
        condition: condMap[phenotype] || 'Demo',
        files: [],
        demoSpec: { width: 512, height: 512, seed: 2026, phenotype: phenotype || 'mixed' },
        status: 'pending',
        error: null,
        result: null,
        excludedCellIds: [],
      },
    ];
    await activatePlateFov(0, true);
  }

  function updateChannelFileLabels() {
    const map = {
      hoechst: 'fileHoechst',
      poi: 'filePoi',
      cellmask: 'fileCellmask',
      cy7: 'fileCy7',
    };
    CH_KEYS.forEach((k) => {
      const el = $(map[k]);
      const ch = state.channels[k];
      if (!el) return;
      if (!ch) {
        el.textContent = 'Not loaded';
        el.title = '';
        return;
      }
      const fname = String(ch.filename || '');
      const tok = TiffDecoder.extractChannelToken ? TiffDecoder.extractChannelToken(fname) : null;
      // Show the trailing end of long microscopy filenames so well/site/wavelength (_B06_s0_w4_z0.tif) is ALWAYS visible!
      const shortName = fname.length > 34 ? `…${fname.slice(-31)}` : fname;
      const tokPrefix = tok ? `[${tok}] ` : '';
      el.textContent = `${tokPrefix}${shortName} (${ch.bitsPerSample || 8}-bit)`;
      el.title = `${fname} (${ch.bitsPerSample || 8}-bit, ${ch.width}×${ch.height})`;
    });
  }

  function autoContrastAll(shouldRender) {
    const sliderIds = {
      hoechst: ['minHoechst', 'maxHoechst', 'minValHoechst', 'maxValHoechst'],
      poi: ['minPoi', 'maxPoi', 'minValPoi', 'maxValPoi'],
      cellmask: ['minCellmask', 'maxCellmask', 'minValCellmask', 'maxValCellmask'],
      cy7: ['minCy7', 'maxCy7', 'minValCy7', 'maxValCy7'],
    };

    CH_KEYS.forEach((k) => {
      const ch = state.channels[k];
      if (!ch || !ch.rawIntensity) return;
      const arr = ch.rawIntensity;
      const maxPoss = Math.max(1, ch.observedMax || ch.maxPossible || 255);
      const pLow = Segmentation.percentile(arr, k === 'cy7' ? 18 : 8);
      const pHigh = Segmentation.percentile(arr, k === 'poi' ? 99.6 : k === 'cy7' ? 99.4 : 99.2);
      const minV = Math.floor(pLow);
      const maxV = Math.max(minV + 5, Math.ceil(pHigh));

      state.display[k].min = minV;
      state.display[k].max = maxV;

      const [minId, maxId, minValId, maxValId] = sliderIds[k];
      const slMax = Math.max(255, Math.ceil(maxPoss));
      $(minId).max = String(slMax);
      $(maxId).max = String(slMax);
      $(minId).value = String(minV);
      $(maxId).value = String(maxV);
      $(minValId).textContent = String(minV);
      $(maxValId).textContent = String(maxV);
    });

    if (shouldRender !== false) {
      state.offscreenDirty = true;
      renderStage();
    }
  }

  // --- Read UI Parameters ---
  function getSegmentationParams() {
    const defaultMinNucArea = state.width >= 1500 ? 1800 : 120;
    const defaultBgSigma = state.width >= 1500 ? 64 : 18;
    const fusionT = Number($('cy7FusionSlider').value) || 0.22;
    return {
      mode: $('segModeSelect').value,
      targetWorkSize: Number($('workSizeSelect').value) || 576,
      nucleiThresholdScale: Number($('nucThreshSlider').value) || 0.62,
      minNucleusAreaPx: defaultMinNucArea,
      splitTouchingNuclei: true,
      cellMaskThresholdScale: Number($('cmThreshSlider').value) || 0.36,
      cy7Weight: Number($('cy7WeightSlider').value),
      cy7BgSigmaFullPx: defaultBgSigma,
      cy7WeakBoost: Number($('cy7WeakBoostSlider').value) || 2.0,
      cy7LocalAdapt: Number($('cy7LocalAdaptSlider').value),
      cy7BridgeGaps: $('cy7BridgeGapsCheck').checked,
      cy7Destripe: true,
      cy7NoiseSuppression: Number($('cy7NoiseSuppSlider').value) || 1.5,
      cy7RidgeFusionThreshold: fusionT,
      cy7RidgeSnapRadiusFullPx: Number($('cy7SnapRadSlider').value) || 12,
      cy7DirectThreshold: Math.max(0.06, fusionT * 0.9),
      membraneHalfWidthFullPx: Number($('memWidthSlider').value) || 8,
      mergeBinucleated: $('mergeBinucleatedCheck').checked,
      binucleatedRidgeMax: Number($('binucRidgeSlider').value) || 0.095,
      excludeScaleBar: $('excludeScaleBarCheck').checked,
      excludeBorderCells: $('excludeBorderCellsCheck').checked,
      scaleBarBox: state.scaleBarBox,
    };
  }

  function getFullChannelsObj() {
    return {
      hoechst: state.channels.hoechst ? state.channels.hoechst.rawIntensity : null,
      poi: state.channels.poi ? state.channels.poi.rawIntensity : null,
      cellmask: state.channels.cellmask ? state.channels.cellmask.rawIntensity : null,
      cy7: state.channels.cy7 ? state.channels.cy7.rawIntensity : null,
    };
  }

  function getSamOptions() {
    return {
      smoothnessWeight: ($('samSmoothSlider') && Number($('samSmoothSlider').value)) || 0.42,
    };
  }

  function getSamContextKey(segParams) {
    return [
      state.fovName,
      state.width,
      state.height,
      segParams.targetWorkSize,
      segParams.cy7WeakBoost,
      segParams.cy7LocalAdapt,
      segParams.cy7Weight,
      segParams.cy7BridgeGaps ? 1 : 0,
      segParams.cy7NoiseSuppression,
      segParams.nucleiThresholdScale,
      segParams.cellMaskThresholdScale,
      segParams.excludeScaleBar ? 1 : 0,
    ].join('|');
  }

  function ensureSamContext(segParams) {
    if (!SamMembrane) throw new Error('SAM Closed-Loop module is not loaded.');
    const key = getSamContextKey(segParams);
    if (state.samCtx && state.samCtxKey === key) return state.samCtx;
    const ctx = SamMembrane.buildEnergyContext(getFullChannelsObj(), state.width, state.height, segParams);
    state.samCtx = ctx;
    state.samCtxKey = key;
    return ctx;
  }

  function updateSamStatusBadge() {
    const el = $('samStatusBadge');
    if (!el) return;
    if (!state.samLoops.length) {
      el.textContent = state.toolMode === 'sam-point'
        ? 'Point mode · Click any cell to snap closed loop'
        : state.toolMode === 'sam-box'
        ? 'Box mode · Drag box around any cell'
        : 'Ready · Click Point/Box or Auto Loops';
      return;
    }
    const avgArc = state.samLoops.reduce((s, l) => s + (l.cy7ArcCoveragePct || 0), 0) / state.samLoops.length;
    const selTag = state.activeSamLoopIdx >= 0 ? ` · #${state.activeSamLoopIdx + 1} sel` : '';
    el.textContent = `${state.samLoops.length} closed loop${state.samLoops.length === 1 ? '' : 's'} · Avg Cy7 Arc ${formatNum(avgArc, 0)}%${selTag}`;
  }

  function applySamLoopsToAnalysis(customStatus) {
    if (!state.width || !state.height || !SamMembrane) return;
    const segParams = getSegmentationParams();
    const ctx = ensureSamContext(segParams);
    const fullCh = getFullChannelsObj();

    const seg = SamMembrane.rasterizeClosedLoopsToSegmentation(ctx, state.samLoops, segParams);
    state.seg = seg;

    state.workChannels = {
      hoechst: fullCh.hoechst ? Segmentation.downsampleBox(fullCh.hoechst, state.width, state.height, seg.workFactor).data : null,
      poi: fullCh.poi ? Segmentation.downsampleBox(fullCh.poi, state.width, state.height, seg.workFactor).data : null,
      cellmask: fullCh.cellmask ? Segmentation.downsampleBox(fullCh.cellmask, state.width, state.height, seg.workFactor).data : null,
      cy7: fullCh.cy7 ? Segmentation.downsampleBox(fullCh.cy7, state.width, state.height, seg.workFactor).data : null,
    };

    state.selectedCellId = state.activeSamLoopIdx >= 0 ? state.activeSamLoopIdx + 1 : null;
    runColocalizationOnly();

    if (!state.lineCoords && seg.cells.length > 0) {
      autoSampleLineProfile(false);
    } else if (state.lineCoords) {
      refreshLineProfile();
    }

    updateSamStatusBadge();
    state.offscreenDirty = true;
    renderStage();

    if (customStatus && !state.batchRunning) {
      setStatus(customStatus, 'ok');
    }
  }

  function handleSamPointPrompt(ix, iy, actionType) {
    if (!state.width || !state.height || !SamMembrane) return;
    if (ix < 0 || iy < 0 || ix >= state.width || iy >= state.height) return;
    const t0 = performance.now();
    const segParams = getSegmentationParams();
    const ctx = ensureSamContext(segParams);
    const wx = ix / ctx.workFactor;
    const wy = iy / ctx.workFactor;
    const samOpts = getSamOptions();

    // Ensure mode dropdown reflects SAM closed-loop workflow
    if ($('segModeSelect').value !== 'sam-closed-loop') {
      $('segModeSelect').value = 'sam-closed-loop';
    }

    if ((actionType === 'include' || actionType === 'exclude') && state.activeSamLoopIdx >= 0 && state.samLoops[state.activeSamLoopIdx]) {
      const cur = state.samLoops[state.activeSamLoopIdx];
      const posPts = (cur.prompt && cur.prompt.positivePoints ? cur.prompt.positivePoints : []).slice();
      const negPts = (cur.prompt && cur.prompt.negativePoints ? cur.prompt.negativePoints : []).slice();
      if (actionType === 'include') posPts.push({ x: wx, y: wy });
      else negPts.push({ x: wx, y: wy });

      const refined = SamMembrane.solveClosedLoop(
        ctx,
        {
          cx: cur.cx,
          cy: cur.cy,
          box: cur.prompt ? cur.prompt.box : null,
          positivePoints: posPts,
          negativePoints: negPts,
        },
        samOpts
      );
      state.samLoops[state.activeSamLoopIdx] = refined;
      const ms = Math.round(performance.now() - t0);
      applySamLoopsToAnalysis(
        `Refined closed loop #${state.activeSamLoopIdx + 1} (${actionType === 'include' ? '+ Include' : '− Exclude'}) in ${ms} ms · Cy7 Arc ${formatNum(refined.cy7ArcCoveragePct, 0)}%, Conf ${formatNum(refined.loopConfidence, 2)}.`
      );
      return;
    }

    // Standard left-click: select existing closed loop if clicking inside one, else solve a brand-new closed loop!
    const hitIdx = SamMembrane.findLoopAtPoint(state.samLoops, wx, wy);
    if (hitIdx >= 0 && hitIdx !== state.activeSamLoopIdx) {
      state.activeSamLoopIdx = hitIdx;
      state.selectedCellId = hitIdx + 1;
      updateSamStatusBadge();
      renderSingleCellTable();
      renderSelectedCellBox();
      state.offscreenDirty = true;
      renderStage();
      setStatus(
        `Selected SAM closed loop #${hitIdx + 1} (Cy7 Arc ${formatNum(state.samLoops[hitIdx].cy7ArcCoveragePct, 0)}%). Shift+Click to expand (+ Include), Right-Click/Alt+Click to trim (− Exclude), or click Delete.`,
        'ok'
      );
      return;
    }

    const newLoop = SamMembrane.solveClosedLoop(ctx, { cx: wx, cy: wy }, samOpts);
    if (hitIdx >= 0 && hitIdx === state.activeSamLoopIdx) {
      // Re-clicking inside the already-selected loop re-centers/re-solves it at the new point
      state.samLoops[hitIdx] = newLoop;
      state.activeSamLoopIdx = hitIdx;
    } else {
      state.samLoops.push(newLoop);
      state.activeSamLoopIdx = state.samLoops.length - 1;
    }
    const ms = Math.round(performance.now() - t0);
    applySamLoopsToAnalysis(
      `SAM snapped closed-loop membrane #${state.activeSamLoopIdx + 1} in ${ms} ms · Closed ✓ · Cy7 Arc ${formatNum(newLoop.cy7ArcCoveragePct, 0)}%, Conf ${formatNum(newLoop.loopConfidence, 2)} (Shift+Click to expand, Right-Click to trim).`
    );
  }

  function handleSamBoxPrompt(boxFull) {
    if (!state.width || !state.height || !SamMembrane || !boxFull) return;
    const t0 = performance.now();
    const segParams = getSegmentationParams();
    const ctx = ensureSamContext(segParams);
    const boxWork = {
      x0: Math.max(1, Math.min(boxFull.x0, boxFull.x1) / ctx.workFactor),
      y0: Math.max(1, Math.min(boxFull.y0, boxFull.y1) / ctx.workFactor),
      x1: Math.min(ctx.workWidth - 2, Math.max(boxFull.x0, boxFull.x1) / ctx.workFactor),
      y1: Math.min(ctx.workHeight - 2, Math.max(boxFull.y0, boxFull.y1) / ctx.workFactor),
    };
    if (boxWork.x1 - boxWork.x0 < 4 || boxWork.y1 - boxWork.y0 < 4) return;

    if ($('segModeSelect').value !== 'sam-closed-loop') {
      $('segModeSelect').value = 'sam-closed-loop';
    }

    const newLoop = SamMembrane.solveClosedLoop(ctx, { box: boxWork }, getSamOptions());
    // Replace existing loop if its center lies inside the drawn box; otherwise append
    const overlapIdx = state.samLoops.findIndex(
      (l) => l.cx >= boxWork.x0 && l.cx <= boxWork.x1 && l.cy >= boxWork.y0 && l.cy <= boxWork.y1
    );
    if (overlapIdx >= 0) {
      state.samLoops[overlapIdx] = newLoop;
      state.activeSamLoopIdx = overlapIdx;
    } else {
      state.samLoops.push(newLoop);
      state.activeSamLoopIdx = state.samLoops.length - 1;
    }
    const ms = Math.round(performance.now() - t0);
    applySamLoopsToAnalysis(
      `SAM Box solved closed-loop membrane #${state.activeSamLoopIdx + 1} in ${ms} ms · Closed ✓ · Cy7 Arc ${formatNum(newLoop.cy7ArcCoveragePct, 0)}%, Conf ${formatNum(newLoop.loopConfidence, 2)}.`
    );
  }

  function runSamAutoLoops() {
    if (!state.width || !state.height || !SamMembrane) {
      setStatus('Load microscopy images or click Load Demo first.', 'idle');
      return;
    }
    $('segModeSelect').value = 'sam-closed-loop';
    setStatus('Running SAM Closed-Loop Auto-Segmentation across entire FOV…', 'busy');
    setTimeout(() => {
      try {
        const t0 = performance.now();
        const segParams = getSegmentationParams();
        const ctx = ensureSamContext(segParams);
        state.samLoops = SamMembrane.autoSegmentClosedLoops(ctx, getSamOptions());
        state.activeSamLoopIdx = state.samLoops.length ? 0 : -1;
        state.excludedCellIds = new Set();
        const ms = Math.round(performance.now() - t0);
        const avgArc = state.samLoops.length
          ? state.samLoops.reduce((s, l) => s + l.cy7ArcCoveragePct, 0) / state.samLoops.length
          : 0;
        applySamLoopsToAnalysis(
          `SAM Auto recognized ${state.samLoops.length} closed-loop membranes in ${ms} ms · Avg Cy7 Arc ${formatNum(avgArc, 0)}% · Click ◎ Point or ▢ Box to refine/add cells.`
        );
      } catch (err) {
        console.error(err);
        setStatus(`SAM Auto error: ${err.message}`, 'idle');
      }
    }, 16);
  }

  function deleteSelectedSamLoop() {
    if (state.activeSamLoopIdx < 0 || state.activeSamLoopIdx >= state.samLoops.length) return;
    state.samLoops.splice(state.activeSamLoopIdx, 1);
    state.activeSamLoopIdx = state.samLoops.length ? Math.min(state.activeSamLoopIdx, state.samLoops.length - 1) : -1;
    applySamLoopsToAnalysis(`Deleted SAM loop (${state.samLoops.length} closed loops remaining).`);
  }

  function clearAllSamLoops() {
    if (!state.samLoops.length) return;
    state.samLoops = [];
    state.activeSamLoopIdx = -1;
    applySamLoopsToAnalysis('Cleared all SAM closed loops. Use ◎ Point, ▢ Box, or ✦ Auto Loops to segment membranes.');
  }

  async function runFullAnalysisSync() {
    if (!state.width || !state.height) return;
    const t0 = performance.now();
    const fullCh = getFullChannelsObj();
    const segParams = getSegmentationParams();

    let seg;
    if (segParams.mode === 'sam-closed-loop' && SamMembrane) {
      const ctx = ensureSamContext(segParams);
      state.samLoops = SamMembrane.autoSegmentClosedLoops(ctx, getSamOptions());
      state.activeSamLoopIdx = state.samLoops.length ? 0 : -1;
      seg = SamMembrane.rasterizeClosedLoopsToSegmentation(ctx, state.samLoops, segParams);
    } else {
      state.samLoops = [];
      state.activeSamLoopIdx = -1;
      seg = Segmentation.segmentMembranes(fullCh, state.width, state.height, segParams);
    }
    state.seg = seg;

    state.workChannels = {
      hoechst: fullCh.hoechst ? Segmentation.downsampleBox(fullCh.hoechst, state.width, state.height, seg.workFactor).data : null,
      poi: fullCh.poi ? Segmentation.downsampleBox(fullCh.poi, state.width, state.height, seg.workFactor).data : null,
      cellmask: fullCh.cellmask ? Segmentation.downsampleBox(fullCh.cellmask, state.width, state.height, seg.workFactor).data : null,
      cy7: fullCh.cy7 ? Segmentation.downsampleBox(fullCh.cy7, state.width, state.height, seg.workFactor).data : null,
    };

    runColocalizationOnly();
    updateSamStatusBadge();

    if (!state.lineCoords && seg.cells.length > 0) {
      autoSampleLineProfile(false);
    } else if (state.lineCoords) {
      refreshLineProfile();
    }

    state.offscreenDirty = true;
    renderStage();

    const ms = Math.round(performance.now() - t0);
    const ag = seg.cy7Agreement;
    if (!state.batchRunning) {
      const modeTag = segParams.mode === 'sam-closed-loop' ? 'SAM Closed-Loop: ' : '';
      setStatus(
        `${modeTag}Analyzed ${seg.cellCount} cells (${seg.nucleiCount} nuclei) in ${ms} ms · Cy7 Membrane Agreement: ${ag.agreementGrade} (${formatNum(ag.cy7EnrichmentRatio, 2)}× enrichment, ${formatNum(ag.cy7RidgeRecallPct, 1)}% ridge recall).`,
        'ok'
      );
    }
  }

  function runFullAnalysis() {
    if (!state.width || !state.height) {
      setStatus('Load microscopy images or click Load Demo first.', 'idle');
      return;
    }

    setStatus('Running Cy7-guided membrane segmentation and colocalization…', 'busy');
    setTimeout(() => {
      runFullAnalysisSync().catch((err) => {
        console.error(err);
        setStatus(`Analysis error: ${err.message}`, 'idle');
      });
    }, 16);
  }

  function runColocalizationOnly() {
    if (!state.seg || !state.workChannels) return;
    const chA = $('colocChanA').value;
    const chB = $('colocChanB').value;
    const roiMode = $('colocRoiSelect').value;
    const bgMode = $('bgModeSelect').value;
    state.umPerPixel = Math.max(0.001, Number($('umPerPixelInput').value) || 0.069);

    // Optional local flat-field Cy7 mode uses background-flattened Cy7 while keeping all raw channels untouched
    const evalChannels = Object.assign({}, state.workChannels);
    if (bgMode === 'flat-cy7' && state.seg.cy7Flat) {
      evalChannels.cy7 = state.seg.cy7Flat;
    }

    if (!evalChannels[chA] || !evalChannels[chB]) {
      setStatus(`Cannot compute colocalization: channel "${!evalChannels[chA] ? chA : chB}" is not loaded.`, 'idle');
      return;
    }

    state.analysis = Colocalization.analyzeColocalization(evalChannels, state.seg, {
      channelA: chA,
      channelB: chB,
      roiMode,
      subtractBackground: bgMode === 'median',
      excludedCellIds: state.excludedCellIds,
      costesIterations: 50,
      umPerPixel: state.umPerPixel,
    });

    renderAnalyticsUI();
    syncActiveFovToPlate();
  }

  // --- Multi-Well Plate Heatmap, FOV Queue & Condition Summary Renderer ---
  function renderPlatePanel() {
    const fovs = state.plateFovs;
    const doneCount = fovs.filter((f) => f.status === 'done').length;
    const agg = PlateBatch.aggregatePlateResults(fovs);
    const loadedWellCounts = new Map();
    for (const f of fovs) {
      const rc = PlateBatch.wellToRowCol(f.wellId);
      if (rc) loadedWellCounts.set(rc.wellId, (loadedWellCounts.get(rc.wellId) || 0) + 1);
    }

    $('plateSummaryBadge').textContent = `${loadedWellCounts.size || (fovs.length ? 1 : 0)} well${loadedWellCounts.size === 1 ? '' : 's'} · ${doneCount}/${fovs.length} FOVs analyzed`;

    const activeFov = state.activeFovIndex >= 0 ? fovs[state.activeFovIndex] : null;
    $('activeWellLabel').textContent = activeFov ? `Active: ${activeFov.displayName}` : 'Active Well: —';
    if (activeFov && document.activeElement !== $('wellConditionInput')) {
      $('wellConditionInput').value = activeFov.condition === 'Unassigned' ? '' : activeFov.condition || '';
    }

    // Populate Well Fields switcher bar whenever >= 2 FOVs are queued
    const wfBar = $('wellFieldsBar');
    if (wfBar) {
      if (fovs.length > 1 && activeFov) {
        wfBar.hidden = false;
        const sameWellFovs = [];
        fovs.forEach((f, idx) => {
          if (f.wellId === activeFov.wellId) sameWellFovs.push({ f, idx });
        });
        const wAgg = agg.wells.find((w) => w.wellId === activeFov.wellId);
        $('wellFieldsTitle').textContent = wAgg
          ? `Well ${activeFov.wellId} (${sameWellFovs.length} field${sameWellFovs.length === 1 ? '' : 's'} · pooled Mem ${formatNum(wAgg.poiMemFracPct, 1)}%, MLI ${formatNum(wAgg.mli, 2)}×):`
          : `Well ${activeFov.wellId} (${sameWellFovs.length} field${sameWellFovs.length === 1 ? '' : 's'}):`;
        $('wellFieldsPills').innerHTML = sameWellFovs
          .map(({ f, idx }) => {
            const mark = f.status === 'done' ? ' ✓' : f.status === 'error' ? ' !' : '';
            return `<button type="button" class="field-pill ${idx === state.activeFovIndex ? 'active' : ''}" data-fov-idx="${idx}">${f.fieldId}${mark}</button>`;
          })
          .join('');
        $('btnPrevFov').disabled = state.activeFovIndex <= 0 || state.batchRunning;
        $('btnNextFov').disabled = state.activeFovIndex >= fovs.length - 1 || state.batchRunning;
      } else {
        wfBar.hidden = true;
      }
    }

    // Build well data lookup from aggregated results
    const wellStats = new Map();
    for (const w of agg.wells) {
      const rc = PlateBatch.wellToRowCol(w.wellId);
      if (rc) wellStats.set(rc.wellId, w);
    }

    const metric = state.plateMetric;
    const vals = [];
    for (const w of wellStats.values()) {
      const v = w[metric];
      if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
    }
    const minV = vals.length ? Math.min(...vals) : 0;
    const maxV = vals.length ? Math.max(...vals) : 1;
    const span = Math.max(1e-6, maxV - minV);

    const is384 = state.plateFormat === 384;
    const nRows = is384 ? 16 : 8;
    const nCols = is384 ? 24 : 12;
    const grid = $('plateHeatmapGrid');
    grid.className = `plate-grid ${is384 ? 'format-384' : 'format-96'}`;

    const fmtWellVal = (v) => {
      if (metric === 'poiMemFracPct') return `${Math.round(v)}%`;
      if (metric === 'includedCells') return String(Math.round(v));
      if (metric === 'mli' || metric === 'cy7Enrichment') return `${v.toFixed(1)}×`;
      return v.toFixed(2);
    };

    let html = '<div class="plate-hdr"></div>';
    for (let c = 1; c <= nCols; c++) html += `<div class="plate-hdr">${c}</div>`;

    const activeWellRc = activeFov ? PlateBatch.wellToRowCol(activeFov.wellId) : null;
    const activeWellKey = activeWellRc ? activeWellRc.wellId : null;

    for (let r = 0; r < nRows; r++) {
      const rowChar = PlateBatch.ROWS_384[r];
      html += `<div class="plate-hdr">${rowChar}</div>`;
      for (let c = 1; c <= nCols; c++) {
        const wId = PlateBatch.normalizeWell(rowChar, c);
        const wData = wellStats.get(wId);
        const totalFieldsInWell = loadedWellCounts.get(wId) || 0;
        const hasQueued = totalFieldsInWell > 0;
        const isActive = wId === activeWellKey;
        let style = '';
        let label = is384 ? '' : wId;
        let sub = '';
        let title = `${wId}: Empty`;

        if (wData) {
          const val = wData[metric];
          const norm = vals.length > 1 ? (val - minV) / span : 0.65;
          // Crisp light-mint -> deep-teal scientific ramp
          const bgR = Math.round(230 - norm * 215);
          const bgG = Math.round(245 - norm * 125);
          const bgB = Math.round(240 - norm * 130);
          const inkColor = norm > 0.52 ? '#ffffff' : '#0f172a';
          style = `background: rgb(${bgR},${bgG},${bgB}); color: ${inkColor}; border-color: rgba(15,118,110,0.4);`;
          label = fmtWellVal(val);
          sub = is384 ? '' : totalFieldsInWell > 1 ? `${wId}·${wData.fovCount}/${totalFieldsInWell}f` : wId;
          title = `${wId} (${wData.condition}) · ${wData.fovCount}/${totalFieldsInWell} fields analyzed, ${wData.includedCells} cells · POI Mem=${wData.poiMemFracPct.toFixed(1)}%, MLI=${wData.mli.toFixed(2)}×, r=${wData.pearsonR.toFixed(3)}, tM1=${wData.tM1.toFixed(3)}, Cy7=${wData.cy7Enrichment.toFixed(1)}×`;
        } else if (hasQueued) {
          style = 'background: #fef3c7; color: #92400e; border-color: #f59e0b;';
          label = is384 ? '•' : wId;
          sub = is384 ? '' : `${totalFieldsInWell}f`;
          title = `${wId}: ${totalFieldsInWell} field(s) queued (click to inspect or click Analyze All FOVs)`;
        }

        const cls = ['plate-well', wData || hasQueued ? 'has-data' : '', isActive ? 'active-well' : '']
          .filter(Boolean)
          .join(' ');
        html += `<button type="button" class="${cls}" data-well="${wId}" style="${style}" title="${title}"><span>${label}</span>${sub ? `<span class="plate-well-sub">${sub}</span>` : ''}</button>`;
      }
    }
    grid.innerHTML = html;

    // FOV Queue Table
    const fovBody = $('plateFovTableBody');
    if (!fovs.length) {
      fovBody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--muted)">Load a plate folder or drop multi-well TIFFs to queue FOVs</td></tr>';
    } else {
      fovBody.innerHTML = fovs
        .map((f, idx) => {
          const r = f.result;
          const isSel = idx === state.activeFovIndex;
          const statusChip =
            f.status === 'done'
              ? '<span class="qc-chip qc-in">Done</span>'
              : f.status === 'running'
              ? '<span class="qc-chip" style="background:var(--amber-soft);color:#92400e">Run…</span>'
              : f.status === 'error'
              ? '<span class="qc-chip qc-out">Error</span>'
              : '<span class="qc-chip" style="background:#e2e8f0;color:#334155">Queued</span>';
          return `<tr class="cell-row ${isSel ? 'selected' : ''}" data-fov-idx="${idx}">
            <td>${f.displayName}</td>
            <td style="font-family:var(--font-sans)">${f.condition || 'Unassigned'}</td>
            <td>${f.files && f.files.length ? f.files.length : 4}</td>
            <td>${r ? r.summary.includedCells : '—'}</td>
            <td>${r ? `${formatNum(r.cy7Agreement.cy7EnrichmentRatio, 1)}×` : '—'}</td>
            <td>${r ? `${formatNum(r.summary.meanPoiMemFracPct, 1)}%` : '—'}</td>
            <td>${r ? `${formatNum(r.summary.meanMLI, 2)}×` : '—'}</td>
            <td>${statusChip}</td>
          </tr>`;
        })
        .join('');
    }

    // Condition Summary Table
    const condBody = $('plateCondTableBody');
    if (!agg.conditions.length) {
      condBody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--muted)">Analyze wells to view condition summaries</td></tr>';
    } else {
      condBody.innerHTML = agg.conditions
        .map(
          (c) => `<tr>
          <td>${c.condition}</td>
          <td>${c.wellCount}</td>
          <td>${c.totalCells}</td>
          <td>${formatNum(c.meanPoiMemPct, 1)} ± ${formatNum(c.sdPoiMemPct, 1)}%</td>
          <td>${formatNum(c.meanMLI, 2)} ± ${formatNum(c.sdMLI, 2)}×</td>
          <td>${formatNum(c.meanPearsonR, 3)} ± ${formatNum(c.sdPearsonR, 3)}</td>
          <td>${formatNum(c.meanTM1, 3)}</td>
        </tr>`
        )
        .join('');
    }
  }

  // --- Analytics UI Rendering ---
  function renderAnalyticsUI() {
    const seg = state.seg;
    const an = state.analysis;
    if (!seg || !an) return;

    // 1. Cy7 Membrane Agreement QC
    const ag = seg.cy7Agreement;
    const gradeBadge = $('cy7GradeBadge');
    gradeBadge.textContent = ag.agreementGrade;
    gradeBadge.className = 'grade-pill ' + (
      ag.agreementGrade === 'Excellent'
        ? 'grade-excellent'
        : ag.agreementGrade === 'Good'
        ? 'grade-good'
        : ag.agreementGrade === 'Moderate'
        ? 'grade-moderate'
        : 'grade-review'
    );
    $('kpiCy7Enrich').textContent = ag.hasCy7 ? `${formatNum(ag.cy7EnrichmentRatio, 2)}×` : 'N/A';
    $('kpiCy7Recall').textContent = ag.hasCy7 ? `${formatNum(ag.cy7RidgeRecallPct, 1)}%` : 'N/A';
    $('kpiCy7Offset').textContent = ag.hasCy7
      ? `${formatNum(ag.medianPeakOffsetPx, 1)} px`
      : 'N/A';
    $('kpiCy7Dice').textContent = ag.hasCy7 ? formatNum(ag.cy7Dice, 3) : 'N/A';

    // 2. Colocalization Metrics
    const chAName = CH_META[an.options.channelA]?.name || an.options.channelA;
    const chBName = CH_META[an.options.channelB]?.name || an.options.channelB;
    $('colocCardTitle').textContent = `Colocalization (${chAName} vs ${chBName})`;
    const roiLabels = {
      membrane: 'Membrane ROI',
      cells: 'Whole Cells',
      cytoplasm: 'Cytoplasm ROI',
      nucleus: 'Nucleus ROI',
    };
    $('activeRoiBadge').textContent = roiLabels[an.options.roiMode] || an.options.roiMode;

    const roi = an.activeRoi;
    $('kpiPearson').textContent = formatNum(roi.pearsonR, 3);
    $('kpiPearsonAbove').textContent = `Above Costes: ${formatNum(roi.rAboveCostes, 3)}`;
    $('kpiSpearman').textContent = formatNum(roi.spearmanRho, 3);
    $('kpiIcq').textContent = (roi.liICQ >= 0 ? '+' : '') + formatNum(roi.liICQ, 3);
    $('kpiTM1').textContent = formatNum(roi.tM1, 3);
    $('kpiTM2').textContent = formatNum(roi.tM2, 3);
    const shuf = roi.costesShuffle || {};
    $('kpiCostesP').textContent = shuf.iterations ? formatNum(shuf.pValue, 2) : '—';
    $('kpiCostesZ').textContent = shuf.iterations ? `Z = ${formatNum(shuf.zScore, 1)}` : '—';

    // Regional Comparison Table
    const regBody = $('regionalTableBody');
    regBody.innerHTML = ['membrane', 'cells', 'cytoplasm', 'nucleus']
      .map((key) => {
        const r = an.regions[key];
        const isActive = key === an.options.roiMode;
        return `<tr style="${isActive ? 'background: var(--accent-soft); font-weight: 700;' : ''}">
          <td>${roiLabels[key]}</td>
          <td>${formatNum(r.pearsonR, 3)}</td>
          <td>${formatNum(r.tM1, 3)}</td>
          <td>${formatNum(r.tM2, 3)}</td>
          <td>${(r.liICQ >= 0 ? '+' : '') + formatNum(r.liICQ, 3)}</td>
        </tr>`;
      })
      .join('');

    // 3. Cytofluorogram
    $('cytoLabelX').textContent = chAName;
    $('cytoLabelY').textContent = chBName;
    $('costesGateReadout').textContent = `TA=${formatNum(roi.costesTA, 1)} / TB=${formatNum(roi.costesTB, 1)}`;
    $('cytoPixelCount').textContent = `${roi.pixelCount.toLocaleString()} ROI pixels`;
    renderCytofluorogram(roi);

    // 4. Subcellular POI Partitioning
    const sum = an.summary;
    $('cellCountBadge').textContent = `${sum.includedCells}/${sum.totalCells} cells`;
    const memPct = Math.max(0, Math.min(100, sum.meanPoiMemFracPct));
    const cytoPct = Math.max(0, Math.min(100, sum.meanPoiCytoFracPct));
    const nucPct = Math.max(0, Math.min(100, sum.meanPoiNucFracPct));
    $('barMem').style.width = `${memPct}%`;
    $('barCyto').style.width = `${cytoPct}%`;
    $('barNuc').style.width = `${nucPct}%`;
    $('pctPoiMem').textContent = `${formatNum(memPct, 1)}%`;
    $('pctPoiCyto').textContent = `${formatNum(cytoPct, 1)}%`;
    $('pctPoiNuc').textContent = `${formatNum(nucPct, 1)}%`;
    $('kpiMli').textContent = `${formatNum(sum.meanMLI, 2)}×`;
    $('kpiCellMeanR').textContent = formatNum(sum.meanCellPearsonR, 3);
    $('kpiCellSdR').textContent = `SD: ${formatNum(sum.sdCellPearsonR, 3)}`;

    // 5. Single-Cell Table & Selected Cell Inspector
    renderSingleCellTable();
    renderSelectedCellBox();
  }

  function renderSingleCellTable() {
    const tbody = $('singleCellTableBody');
    const an = state.analysis;
    if (!an || !an.perCell.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--muted)">No cells detected</td></tr>';
      return;
    }

    tbody.innerHTML = an.perCell
      .map((c) => {
        const cls = [
          'cell-row',
          c.id === state.selectedCellId ? 'selected' : '',
          c.excluded ? 'excluded' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `<tr class="${cls}" data-cell-id="${c.id}">
          <td>#${c.id}${c.nucleiCount > 1 ? ` (${c.nucleiCount}n)` : ''}</td>
          <td>${formatNum(c.cy7Enrichment, 1)}×</td>
          <td>${formatNum(c.pearsonR, 2)}</td>
          <td>${formatNum(c.tM1, 2)}</td>
          <td>${formatNum(c.poiMemFracPct, 1)}%</td>
          <td>${formatNum(c.membraneLocalizationIndex, 2)}</td>
          <td><span class="qc-chip ${c.excluded ? 'qc-out' : 'qc-in'}">${c.excluded ? 'Excl' : 'OK'}</span></td>
        </tr>`;
      })
      .join('');
  }

  function renderSelectedCellBox() {
    const box = $('selectedCellBox');
    if (!state.analysis || !state.selectedCellId) {
      box.hidden = true;
      return;
    }
    const c = state.analysis.perCell.find((x) => x.id === state.selectedCellId);
    if (!c) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const segCell = state.seg && state.seg.cells ? state.seg.cells.find((sc) => sc.id === c.id) : null;
    const loopTag = segCell && segCell.closedLoop
      ? ` · Closed Loop ✓ (Arc ${formatNum(segCell.cy7ArcCoveragePct, 0)}%, Conf ${formatNum(segCell.loopConfidence, 2)}, Circ ${formatNum(segCell.circularity, 2)})`
      : '';
    $('selectedCellTitle').textContent = `Cell #${c.id} · Area ${formatNum(c.areaUm2, 1)} µm² (${c.nucleiCount} ${c.nucleiCount > 1 ? 'nuclei' : 'nucleus'})${segCell && segCell.closedLoop ? ' · Closed Loop ✓' : ''}`;
    $('btnToggleSelectedExclude').textContent = c.excluded ? 'Restore Cell' : 'Exclude Cell';
    $('selectedCellDetails').textContent =
      `Cy7 Enrich: ${formatNum(c.cy7Enrichment, 2)}× (${formatNum(c.cy7SupportPct, 0)}% ridge)${loopTag} | ` +
      `r=${formatNum(c.pearsonR, 3)}, Mem r=${formatNum(c.membranePearsonR, 3)}, tM1=${formatNum(c.tM1, 3)}, tM2=${formatNum(c.tM2, 3)} | ` +
      `POI Mem ${formatNum(c.poiMemFracPct, 1)}% / Cyto ${formatNum(c.poiCytoFracPct, 1)}% / Nuc ${formatNum(c.poiNucFracPct, 1)}% (MLI ${formatNum(c.membraneLocalizationIndex, 2)}×)`;
  }

  // --- 2D Cytofluorogram Renderer ---
  function renderCytofluorogram(roi) {
    const canvas = $('cytoCanvas');
    if (!canvas || !roi || !roi.cytofluorogram) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, W, H);

    const cf = roi.cytofluorogram;
    const B = cf.bins;
    const pad = 16;
    const plotW = W - pad - 6;
    const plotH = H - pad - 6;
    const cellW = plotW / B;
    const cellH = plotH / B;
    const logMax = Math.log1p(Math.max(1, cf.maxBin));

    for (let iy = 0; iy < B; iy++) {
      for (let ix = 0; ix < B; ix++) {
        const cnt = cf.grid[iy * B + ix];
        if (!cnt) continue;
        const norm = Math.log1p(cnt) / logMax;
        // Viridis-inspired teal -> yellow perceptual ramp
        const r = Math.round(20 + 235 * Math.pow(norm, 1.4));
        const g = Math.round(70 + 175 * Math.pow(norm, 0.8));
        const b = Math.round(130 * (1 - norm * 0.7));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const px = pad + ix * cellW;
        const py = pad + plotH - (iy + 1) * cellH;
        ctx.fillRect(px, py, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    // Axes
    ctx.strokeStyle = 'rgba(148,163,184,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, 6);
    ctx.lineTo(pad, pad + plotH);
    ctx.lineTo(pad + plotW, pad + plotH);
    ctx.stroke();

    // Costes thresholds dashed lines
    const tx = pad + Math.min(1, Math.max(0, roi.costesTA / cf.maxA)) * plotW;
    const ty = pad + plotH - Math.min(1, Math.max(0, roi.costesTB / cf.maxB)) * plotH;
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(tx, 6);
    ctx.lineTo(tx, pad + plotH);
    ctx.moveTo(pad, ty);
    ctx.lineTo(pad + plotW, ty);
    ctx.stroke();

    // Regression line
    ctx.setLineDash([]);
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.3;
    const yAt0 = roi.intercept;
    const yAtMax = roi.slope * cf.maxA + roi.intercept;
    ctx.beginPath();
    ctx.moveTo(pad, pad + plotH - Math.min(1, Math.max(0, yAt0 / cf.maxB)) * plotH);
    ctx.lineTo(pad + plotW, pad + plotH - Math.min(1, Math.max(0, yAtMax / cf.maxB)) * plotH);
    ctx.stroke();
    ctx.restore();
  }

  // --- Cross-Membrane Line Profile ---
  function autoSampleLineProfile(shouldRender) {
    const seg = state.seg;
    if (!seg || !seg.cells.length) return;
    // Pick a well-defined central cell with strong Cy7 enrichment
    const cxMid = seg.fullWidth * 0.5;
    const cyMid = seg.fullHeight * 0.5;
    const sorted = seg.cells
      .filter((c) => !c.touchesBorder)
      .sort((a, b) => {
        const da = Math.hypot(a.centroidX - cxMid, a.centroidY - cyMid);
        const db = Math.hypot(b.centroidX - cxMid, b.centroidY - cyMid);
        return da - db;
      });
    const cell = sorted[0] || seg.cells[0];
    const halfSpan = Math.max(30, (cell.bbox.x1 - cell.bbox.x0) * 0.72);
    state.lineCoords = {
      x0: Math.max(4, cell.centroidX - halfSpan),
      y0: cell.centroidY,
      x1: Math.min(seg.fullWidth - 5, cell.centroidX + halfSpan),
      y1: cell.centroidY,
    };
    refreshLineProfile();
    if (shouldRender !== false) renderStage();
  }

  function refreshLineProfile() {
    if (!state.seg || !state.lineCoords) return;
    const fullCh = {
      hoechst: state.channels.hoechst ? state.channels.hoechst.rawIntensity : null,
      poi: state.channels.poi ? state.channels.poi.rawIntensity : null,
      cellmask: state.channels.cellmask ? state.channels.cellmask.rawIntensity : null,
      cy7: state.channels.cy7 ? state.channels.cy7.rawIntensity : null,
    };
    const lc = state.lineCoords;
    state.lineProfile = Colocalization.extractLineProfile(
      fullCh,
      state.seg,
      lc.x0,
      lc.y0,
      lc.x1,
      lc.y1,
      state.umPerPixel
    );
    $('profileLengthBadge').textContent = `Length: ${formatNum(state.lineProfile.lengthUm, 1)} µm (${Math.round(state.lineProfile.lengthPx)} px)`;
    renderLineProfileChart();
  }

  function renderLineProfileChart() {
    const canvas = $('lineProfileCanvas');
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(300, Math.floor(rect.width));
    const H = Math.max(150, Math.floor(rect.height));
    if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, W, H);

    const prof = state.lineProfile;
    if (!prof || !prof.points.length) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Select "Line Profile" and drag across any cell membrane to verify Cy7 peak alignment', W / 2, H / 2);
      return;
    }

    const padL = 38;
    const padR = 14;
    const padT = 18;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const pts = prof.points;
    const n = pts.length;

    // Shaded Segmented Membrane Band regions!
    ctx.fillStyle = 'rgba(245, 158, 11, 0.24)';
    for (let i = 0; i < n; i++) {
      if (pts[i].isMembrane) {
        const x = padL + (i / (n - 1)) * plotW;
        const bw = Math.max(2, plotW / (n - 1) + 0.6);
        ctx.fillRect(x - bw * 0.5, padT, bw, plotH);
      }
    }

    // Horizontal grid lines
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
    }

    // Normalize each channel to its display [min, max] range for fair visual peak comparison
    const series = [
      { key: 'cellmask', color: 'rgba(239, 68, 68, 0.65)', width: 1.3 },
      { key: 'hoechst', color: 'rgba(56, 189, 248, 0.72)', width: 1.3 },
      { key: 'poi', color: '#22c55e', width: 1.9 },
      { key: 'cy7', color: '#f8fafc', width: 2.1 },
    ];

    for (const s of series) {
      if (!state.channels[s.key]) continue;
      let maxV = 1;
      for (let i = 0; i < n; i++) if (pts[i][s.key] > maxV) maxV = pts[i][s.key];
      const dMax = Math.max(maxV, state.display[s.key].max * 0.5);
      const dMin = Math.min(state.display[s.key].min, maxV * 0.2);
      const span = Math.max(1, dMax - dMin);

      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = padL + (i / (n - 1)) * plotW;
        const norm = Math.max(0, Math.min(1, (pts[i][s.key] - dMin) / span));
        const y = padT + plotH * (1 - norm);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Axes labels
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    ctx.fillText('100%', padL - 5, padT + 6);
    ctx.fillText('0%', padL - 5, padT + plotH + 3);
    ctx.textAlign = 'left';
    ctx.fillText('0 µm', padL, H - 8);
    ctx.textAlign = 'right';
    ctx.fillText(`${formatNum(prof.lengthUm, 1)} µm`, padL + plotW, H - 8);

    // Compact top legend
    const leg = [
      ['Cy7 (Grey)', '#f8fafc'],
      ['POI (FITC)', '#22c55e'],
      ['CellMask', '#ef4444'],
      ['Hoechst', '#38bdf8'],
      ['Seg. Membrane', '#f59e0b'],
    ];
    let lx = padL;
    ctx.textAlign = 'left';
    for (const [label, col] of leg) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 4, 8, 6);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(label, lx + 11, 10);
      lx += ctx.measureText(label).width + 22;
    }
  }

  // --- Offscreen Optical Composite Builder (Fast 60fps Pan/Zoom/Swipe!) ---
  function rebuildOffscreenBuffer() {
    if (!state.width || !state.height) return;
    // Render at working grid resolution (or up to 1152px) for buttery-smooth interactive panning/zooming
    const wf = state.seg ? state.seg.workFactor : Math.max(1, Math.round(Math.max(state.width, state.height) / 576));
    const rw = state.seg ? state.seg.workWidth : Math.floor(state.width / wf);
    const rh = state.seg ? state.seg.workHeight : Math.floor(state.height / wf);

    if (!state.offscreenCanvas) state.offscreenCanvas = document.createElement('canvas');
    state.offscreenCanvas.width = rw;
    state.offscreenCanvas.height = rh;
    const ctx = state.offscreenCanvas.getContext('2d');
    const imgData = ctx.createImageData(rw, rh);
    const out = imgData.data;

    // Also prepare left-side raw Cy7 buffer for Split Swipe mode
    if (!state.offscreenSwipeCanvas) state.offscreenSwipeCanvas = document.createElement('canvas');
    state.offscreenSwipeCanvas.width = rw;
    state.offscreenSwipeCanvas.height = rh;
    const sCtx = state.offscreenSwipeCanvas.getContext('2d');
    const sImgData = sCtx.createImageData(rw, rh);
    const sOut = sImgData.data;

    const wc = state.workChannels || {
      hoechst: state.channels.hoechst ? Segmentation.downsampleBox(state.channels.hoechst.rawIntensity, state.width, state.height, wf).data : null,
      poi: state.channels.poi ? Segmentation.downsampleBox(state.channels.poi.rawIntensity, state.width, state.height, wf).data : null,
      cellmask: state.channels.cellmask ? Segmentation.downsampleBox(state.channels.cellmask.rawIntensity, state.width, state.height, wf).data : null,
      cy7: state.channels.cy7 ? Segmentation.downsampleBox(state.channels.cy7.rawIntensity, state.width, state.height, wf).data : null,
    };

    const normCh = (key, v) => {
      const d = state.display[key];
      const span = Math.max(1, d.max - d.min);
      return Math.max(0, Math.min(1, (v - d.min) / span));
    };

    const seg = state.seg;
    const mode = state.viewMode;
    const alpha = state.overlayOpacity;
    const showMask = state.showMaskOverlay;
    const N = rw * rh;

    for (let i = 0; i < N; i++) {
      const hoe = wc.hoechst ? normCh('hoechst', wc.hoechst[i]) : 0;
      const poi = wc.poi ? normCh('poi', wc.poi[i]) : 0;
      const cm = wc.cellmask ? normCh('cellmask', wc.cellmask[i]) : 0;
      const cy7 = wc.cy7 ? normCh('cy7', wc.cy7[i]) : 0;

      // Raw Cy7 grayscale for swipe left half
      const cy7G = Math.round(cy7 * 255);
      const j = i * 4;
      sOut[j] = cy7G;
      sOut[j + 1] = cy7G;
      sOut[j + 2] = cy7G;
      sOut[j + 3] = 255;

      let r = 0;
      let g = 0;
      let b = 0;

      if (mode === 'cy7-qc' || mode === 'swipe') {
        r = cy7G;
        g = cy7G;
        b = cy7G;
      } else if (mode === 'poi-mem') {
        const bgCy7 = Math.round(cy7 * 75);
        r = bgCy7;
        g = Math.min(255, Math.round(poi * 255 + bgCy7));
        b = bgCy7;
      } else if (mode === 'cy7-ridge' && seg && seg.cy7RidgeNorm) {
        const rv = Math.round(seg.cy7RidgeNorm[i] * 255);
        r = Math.round(rv * 0.9);
        g = rv;
        b = Math.min(255, Math.round(rv * 1.05));
      } else if (mode === 'compartments' && seg) {
        const comp = seg.compartmentMap[i];
        const cid = seg.cellLabels[i];
        const isExcl = cid > 0 && state.excludedCellIds.has(cid);
        if (comp === 3) { r = 20; g = 184; b = 166; } // Membrane teal
        else if (comp === 2) { r = 180; g = 110; b = 20; } // Cytoplasm warm amber
        else if (comp === 1) { r = 56; g = 130; b = 246; } // Nucleus blue
        else { r = 12; g = 18; b = 32; }
        if (isExcl) { r = Math.round(r * 0.3); g = Math.round(g * 0.3); b = Math.round(b * 0.3); }
        if (seg.boundaryMask[i]) { r = 250; g = 204; b = 21; }
      } else {
        // 4-Ch Merge
        if (state.display.hoechst.visible) {
          r += hoe * 48;
          g += hoe * 155;
          b += hoe * 255;
        }
        if (state.display.poi.visible) {
          r += poi * 34;
          g += poi * 235;
          b += poi * 75;
        }
        if (state.display.cellmask.visible) {
          r += cm * 215;
          g += cm * 28;
          b += cm * 35;
        }
        if (state.display.cy7.visible) {
          r += cy7 * 175;
          g += cy7 * 175;
          b += cy7 * 175;
        }
      }

      // Overlay segmented membrane band & centerline on Merge, Cy7 QC, POI+Mem, Swipe
      if (seg && mode !== 'compartments' && mode !== 'cy7-ridge' && (showMask || mode === 'cy7-qc' || mode === 'swipe')) {
        const cid = seg.cellLabels[i];
        const isSelected = cid > 0 && cid === state.selectedCellId;
        const isExcl = cid > 0 && state.excludedCellIds.has(cid);

        if (seg.compartmentMap[i] === 3) {
          if (seg.boundaryMask[i]) {
            const cR = isExcl ? 239 : isSelected ? 56 : 251;
            const cG = isExcl ? 68 : isSelected ? 189 : 191;
            const cB = isExcl ? 68 : isSelected ? 248 : 36;
            const a2 = Math.min(1, alpha + 0.25);
            r = r * (1 - a2) + cR * a2;
            g = g * (1 - a2) + cG * a2;
            b = b * (1 - a2) + cB * a2;
          } else {
            const cR = isExcl ? 220 : isSelected ? 14 : 20;
            const cG = isExcl ? 38 : isSelected ? 165 : 184;
            const cB = isExcl ? 38 : isSelected ? 233 : 166;
            const a1 = alpha * 0.52;
            r = r * (1 - a1) + cR * a1;
            g = g * (1 - a1) + cG * a1;
            b = b * (1 - a1) + cB * a1;
          }
        } else if (isSelected && seg.compartmentMap[i] > 0) {
          r = r * 0.8 + 56 * 0.2;
          g = g * 0.8 + 189 * 0.2;
          b = b * 0.8 + 248 * 0.2;
        }
      }

      out[j] = Math.min(255, Math.max(0, Math.round(r)));
      out[j + 1] = Math.min(255, Math.max(0, Math.round(g)));
      out[j + 2] = Math.min(255, Math.max(0, Math.round(b)));
      out[j + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
    sCtx.putImageData(sImgData, 0, 0);
    state.offscreenDirty = false;
  }

  function fitImageToStage() {
    const wrap = $('canvasWrap');
    if (!wrap || !state.width || !state.height) return;
    const rect = wrap.getBoundingClientRect();
    const scale = Math.min((rect.width - 16) / state.width, (rect.height - 16) / state.height);
    state.zoom = Math.max(0.05, scale);
    state.panX = (rect.width - state.width * state.zoom) * 0.5;
    state.panY = (rect.height - state.height * state.zoom) * 0.5;
    $('zoomReadout').textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function renderStage() {
    const canvas = $('microscopyCanvas');
    const wrap = $('canvasWrap');
    if (!canvas || !wrap) return;
    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(200, Math.floor(rect.width));
    const ch = Math.max(200, Math.floor(rect.height));
    if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
      canvas.width = Math.floor(cw * dpr);
      canvas.height = Math.floor(ch * dpr);
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, cw, ch);

    if (!state.width || !state.height) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Drop 4-channel TIFF/PNG images or click "Load Demo" to begin', cw / 2, ch / 2);
      return;
    }

    if (state.offscreenDirty || !state.offscreenCanvas) {
      rebuildOffscreenBuffer();
    }

    const drawW = state.width * state.zoom;
    const drawH = state.height * state.zoom;

    ctx.imageSmoothingEnabled = state.zoom < 2.5;
    if (state.viewMode === 'swipe') {
      const splitX = Math.round(cw * state.swipeFrac);
      // Left side: Raw Cy7 (grey)
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, ch);
      ctx.clip();
      ctx.drawImage(state.offscreenSwipeCanvas, state.panX, state.panY, drawW, drawH);
      ctx.restore();

      // Right side: Cy7 + Segmented Membrane Overlay
      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, cw - splitX, ch);
      ctx.clip();
      ctx.drawImage(state.offscreenCanvas, state.panX, state.panY, drawW, drawH);
      ctx.restore();

      const handle = $('swipeHandle');
      handle.classList.add('visible');
      handle.style.left = `${splitX}px`;
    } else {
      $('swipeHandle').classList.remove('visible');
      ctx.drawImage(state.offscreenCanvas, state.panX, state.panY, drawW, drawH);
    }

    // SAM Closed-Loop vector contours & interactive prompt markers
    if (state.samLoops && state.samLoops.length > 0 && (state.showMaskOverlay || state.viewMode === 'cy7-qc' || state.viewMode === 'swipe')) {
      ctx.save();
      if (state.viewMode === 'swipe') {
        const splitX = Math.round(cw * state.swipeFrac);
        ctx.beginPath();
        ctx.rect(splitX, 0, cw - splitX, ch);
        ctx.clip();
      }
      const wf = state.seg ? state.seg.workFactor : 1;
      for (let idx = 0; idx < state.samLoops.length; idx++) {
        const loop = state.samLoops[idx];
        const pts = loop.pointsFull;
        if (!pts || pts.length < 3) continue;
        const isActive = idx === state.activeSamLoopIdx || idx + 1 === state.selectedCellId;
        const isExcl = state.excludedCellIds.has(idx + 1);

        ctx.beginPath();
        ctx.moveTo(state.panX + pts[0].x * state.zoom, state.panY + pts[0].y * state.zoom);
        for (let k = 1; k < pts.length; k++) {
          ctx.lineTo(state.panX + pts[k].x * state.zoom, state.panY + pts[k].y * state.zoom);
        }
        ctx.closePath(); // Guaranteed closed loop!

        ctx.strokeStyle = isExcl
          ? 'rgba(239, 68, 68, 0.92)'
          : isActive
          ? '#22d3ee'
          : 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = isActive ? 2.6 : 1.5;
        ctx.stroke();

        // Draw active loop's SAM prompt markers (seed, + Include green, - Exclude red)
        if (isActive && !isExcl) {
          const sx = state.panX + loop.cxFull * state.zoom;
          const sy = state.panY + loop.cyFull * state.zoom;
          ctx.fillStyle = '#22d3ee';
          ctx.beginPath();
          ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
          ctx.fill();

          if (loop.prompt && loop.prompt.positivePoints) {
            ctx.fillStyle = '#22c55e';
            ctx.strokeStyle = '#052e16';
            ctx.lineWidth = 1.2;
            for (const p of loop.prompt.positivePoints) {
              const px = state.panX + p.x * wf * state.zoom;
              const py = state.panY + p.y * wf * state.zoom;
              ctx.beginPath();
              ctx.arc(px, py, 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          }
          if (loop.prompt && loop.prompt.negativePoints) {
            ctx.fillStyle = '#ef4444';
            ctx.strokeStyle = '#450a0a';
            ctx.lineWidth = 1.2;
            for (const p of loop.prompt.negativePoints) {
              const px = state.panX + p.x * wf * state.zoom;
              const py = state.panY + p.y * wf * state.zoom;
              ctx.beginPath();
              ctx.arc(px, py, 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          }
        }
      }
      ctx.restore();
    }

    // Live SAM Box Prompt drag rectangle preview
    if (state.isDraggingSamBox && state.samBoxPreview) {
      const b = state.samBoxPreview;
      const x0 = state.panX + Math.min(b.x0, b.x1) * state.zoom;
      const y0 = state.panY + Math.min(b.y0, b.y1) * state.zoom;
      const bw = Math.abs(b.x1 - b.x0) * state.zoom;
      const bh = Math.abs(b.y1 - b.y0) * state.zoom;
      ctx.save();
      ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 3]);
      ctx.fillRect(x0, y0, bw, bh);
      ctx.strokeRect(x0, y0, bw, bh);
      ctx.restore();
    }

    // Cell ID labels
    if (state.seg && state.showCellIds) {
      ctx.save();
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const c of state.seg.cells) {
        const sx = state.panX + c.centroidX * state.zoom;
        const sy = state.panY + c.centroidY * state.zoom;
        if (sx < -20 || sx > cw + 20 || sy < -20 || sy > ch + 20) continue;
        const isExcl = state.excludedCellIds.has(c.id);
        ctx.fillStyle = isExcl ? 'rgba(220,38,38,0.85)' : c.id === state.selectedCellId ? 'rgba(14,165,233,0.92)' : 'rgba(15,23,42,0.75)';
        ctx.fillRect(sx - 12, sy - 8, 24, 16);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(String(c.id), sx, sy);
      }
      ctx.restore();
    }

    // Line-profile vector overlay
    if (state.lineCoords) {
      const lc = state.lineCoords;
      const x0 = state.panX + lc.x0 * state.zoom;
      const y0 = state.panY + lc.y0 * state.zoom;
      const x1 = state.panX + lc.x1 * state.zoom;
      const y1 = state.panY + lc.y1 * state.zoom;
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(x0, y0, 4, 0, Math.PI * 2);
      ctx.arc(x1, y1, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Dynamic 10 µm scale bar on canvas (bottom-right)
    const barUm = state.width * state.umPerPixel > 100 ? 20 : 10;
    const barPx = (barUm / state.umPerPixel) * state.zoom;
    if (barPx >= 24 && barPx <= cw * 0.4) {
      const bx = cw - barPx - 16;
      const by = ch - 18;
      ctx.fillStyle = 'rgba(15,23,42,0.72)';
      ctx.fillRect(bx - 8, by - 18, barPx + 16, 26);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(bx, by, barPx, 3);
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${barUm} µm`, bx + barPx * 0.5, by - 5);
    }
  }

  function screenToImage(clientX, clientY) {
    const rect = $('microscopyCanvas').getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      sx,
      sy,
      ix: (sx - state.panX) / state.zoom,
      iy: (sy - state.panY) / state.zoom,
      rect,
    };
  }

  function updateHudAt(ix, iy) {
    if (!state.width || ix < 0 || iy < 0 || ix >= state.width || iy >= state.height) return;
    const fx = Math.floor(ix);
    const fy = Math.floor(iy);
    const fi = fy * state.width + fx;
    $('hudCoords').textContent = `x: ${fx} px (${formatNum(fx * state.umPerPixel, 1)} µm), y: ${fy} px (${formatNum(fy * state.umPerPixel, 1)} µm)`;

    const vH = state.channels.hoechst ? Math.round(state.channels.hoechst.rawIntensity[fi]) : '—';
    const vP = state.channels.poi ? Math.round(state.channels.poi.rawIntensity[fi]) : '—';
    const vM = state.channels.cellmask ? Math.round(state.channels.cellmask.rawIntensity[fi]) : '—';
    const vC = state.channels.cy7 ? Math.round(state.channels.cy7.rawIntensity[fi]) : '—';
    $('hudIntensities').textContent = `Hoechst: ${vH} | POI: ${vP} | CellMask: ${vM} | Cy7: ${vC}`;

    if (state.seg) {
      const wx = Math.min(state.seg.workWidth - 1, Math.floor(fx / state.seg.workFactor));
      const wy = Math.min(state.seg.workHeight - 1, Math.floor(fy / state.seg.workFactor));
      const wi = wy * state.seg.workWidth + wx;
      const compNames = ['Background', 'Nucleus (Hoechst)', 'Cytoplasm', 'Membrane (Cy7-Verified)'];
      const cid = state.seg.cellLabels[wi];
      $('hudRegion').textContent = `${compNames[state.seg.compartmentMap[wi]] || '—'}${cid > 0 ? ` · Cell #${cid}` : ''}`;
    }
  }

  function getCellIdAtImageCoords(ix, iy) {
    if (!state.seg || ix < 0 || iy < 0 || ix >= state.width || iy >= state.height) return 0;
    const wx = Math.min(state.seg.workWidth - 1, Math.floor(ix / state.seg.workFactor));
    const wy = Math.min(state.seg.workHeight - 1, Math.floor(iy / state.seg.workFactor));
    return state.seg.cellLabels[wy * state.seg.workWidth + wx];
  }

  function toggleCellExclusion(cid) {
    if (!cid) return;
    if (state.excludedCellIds.has(cid)) state.excludedCellIds.delete(cid);
    else state.excludedCellIds.add(cid);
    runColocalizationOnly();
    state.offscreenDirty = true;
    renderStage();
  }

  // --- Wire Events ---
  function bindEvents() {
    // Topbar file & demo actions (IMPORTANT: never clear input.value inside change handler, which revokes Chromium webkitdirectory File handles!)
    $('btnLoadFiles').addEventListener('click', () => {
      state.pendingReplaceChannel = null;
      $('multiFileInput').value = '';
      $('multiFileInput').click();
    });
    $('btnLoadPlateFolder').addEventListener('click', async () => {
      state.pendingReplaceChannel = null;
      if (typeof window.showDirectoryPicker === 'function' && window.isSecureContext) {
        try {
          const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
          setStatus(`Scanning folder "${dirHandle.name}" for multi-well images…`, 'busy');
          const entries = [];
          await collectFilesFromDirectoryHandle(dirHandle, entries);
          if (!entries.length) {
            setStatus(`No TIFF/PNG/JPG images found inside "${dirHandle.name}".`, 'idle');
            return;
          }
          state.activeFileList = entries;
          await handleFileList(entries, null);
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          // Fall back to standard webkitdirectory input if picker fails or is blocked
        }
      }
      $('plateFolderInput').value = '';
      $('plateFolderInput').click();
    });
    $('multiFileInput').addEventListener('change', (e) => {
      if (!e.target.files || !e.target.files.length) return;
      state.activeFileList = e.target.files;
      handleFileList(e.target.files, null);
    });
    $('plateFolderInput').addEventListener('change', (e) => {
      if (!e.target.files || !e.target.files.length) return;
      state.activeFileList = e.target.files;
      handleFileList(e.target.files, null);
    });
    $('singleChannelInput').addEventListener('change', (e) => {
      if (!e.target.files || !e.target.files.length) return;
      handleFileList(e.target.files, state.pendingReplaceChannel);
    });

    // Multi-Well Plate controls
    $('plateFormatSelect').addEventListener('change', (e) => {
      state.plateFormat = Number(e.target.value) === 384 ? 384 : 96;
      renderPlatePanel();
    });
    $('plateMetricSelect').addEventListener('change', (e) => {
      state.plateMetric = e.target.value;
      renderPlatePanel();
    });
    $('btnRunBatchAll').addEventListener('click', () => runBatchAnalyzeAll());
    $('btnAnalyzeActiveWell').addEventListener('click', () => runBatchAnalyzeActiveWell());
    $('btnCancelBatch').addEventListener('click', () => { state.batchCancelRequested = true; });

    $('wellFieldsPills').addEventListener('click', (e) => {
      const btn = e.target.closest('button.field-pill[data-fov-idx]');
      if (!btn || state.batchRunning) return;
      activatePlateFov(Number(btn.dataset.fovIdx), true);
    });
    $('btnPrevFov').addEventListener('click', () => {
      if (!state.batchRunning && state.activeFovIndex > 0) activatePlateFov(state.activeFovIndex - 1, true);
    });
    $('btnNextFov').addEventListener('click', () => {
      if (!state.batchRunning && state.activeFovIndex < state.plateFovs.length - 1) activatePlateFov(state.activeFovIndex + 1, true);
    });

    // Live channel token remapping (e.g. w0, w1, w2, w4)
    ['tokenHoechst', 'tokenPoi', 'tokenCellmask', 'tokenCy7'].forEach((id) => {
      $(id).addEventListener('change', () => {
        if (state.activeFovIndex >= 0 && !state.batchRunning) {
          activatePlateFov(state.activeFovIndex, true);
        }
      });
    });

    $('plateHeatmapGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('button.plate-well[data-well]');
      if (!btn || !btn.classList.contains('has-data') || state.batchRunning) return;
      const wId = btn.dataset.well;
      const idx = state.plateFovs.findIndex((f) => {
        const rc = PlateBatch.wellToRowCol(f.wellId);
        return rc && rc.wellId === wId;
      });
      if (idx >= 0) activatePlateFov(idx, true);
    });

    $('plateFovTableBody').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-fov-idx]');
      if (!row || state.batchRunning) return;
      activatePlateFov(Number(row.dataset.fovIdx), true);
    });

    const applyConditionScope = (scope) => {
      const active = state.activeFovIndex >= 0 ? state.plateFovs[state.activeFovIndex] : null;
      if (!active) return;
      const label = ($('wellConditionInput').value || '').trim() || 'Unassigned';
      const rcActive = PlateBatch.wellToRowCol(active.wellId);
      for (const f of state.plateFovs) {
        const rc = PlateBatch.wellToRowCol(f.wellId);
        if (scope === 'well' && f.wellId === active.wellId) f.condition = label;
        else if (scope === 'row' && rc && rcActive && rc.row === rcActive.row) f.condition = label;
        else if (scope === 'col' && rc && rcActive && rc.col === rcActive.col) f.condition = label;
      }
      renderPlatePanel();
    };
    $('btnApplyCondWell').addEventListener('click', () => applyConditionScope('well'));
    $('btnApplyCondRow').addEventListener('click', () => applyConditionScope('row'));
    $('btnApplyCondCol').addEventListener('click', () => applyConditionScope('col'));

    $('tabPlateFovs').addEventListener('click', () => {
      state.plateSubtab = 'fovs';
      $('tabPlateFovs').classList.add('active');
      $('tabPlateConditions').classList.remove('active');
      $('plateFovQueueWrap').hidden = false;
      $('plateCondWrap').hidden = true;
    });
    $('tabPlateConditions').addEventListener('click', () => {
      state.plateSubtab = 'conditions';
      $('tabPlateConditions').classList.add('active');
      $('tabPlateFovs').classList.remove('active');
      $('plateFovQueueWrap').hidden = true;
      $('plateCondWrap').hidden = false;
    });

    document.querySelectorAll('.btn-replace-ch').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.pendingReplaceChannel = btn.dataset.ch;
        $('singleChannelInput').value = '';
        $('singleChannelInput').click();
      });
    });

    // Dropzone (supports both individual files AND dragged multi-well folders!)
    const dz = $('dropzone');
    dz.addEventListener('click', () => {
      $('multiFileInput').value = '';
      $('multiFileInput').click();
    });
    dz.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        $('multiFileInput').value = '';
        $('multiFileInput').click();
      }
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add('drag-over'); });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.remove('drag-over'); });
    });
    dz.addEventListener('drop', async (e) => {
      const dt = e.dataTransfer;
      if (!dt) return;
      if (dt.items && dt.items.length) {
        const webkitEntries = [];
        for (const item of Array.from(dt.items)) {
          if (typeof item.webkitGetAsEntry === 'function') {
            const ent = item.webkitGetAsEntry();
            if (ent) webkitEntries.push(ent);
          }
        }
        if (webkitEntries.some((ent) => ent.isDirectory)) {
          setStatus('Scanning dropped folder for multi-well images…', 'busy');
          const collected = [];
          for (const ent of webkitEntries) {
            await collectFilesFromWebkitEntry(ent, collected);
          }
          if (collected.length) {
            state.activeFileList = collected;
            await handleFileList(collected, null);
          } else {
            setStatus('No supported TIFF/PNG/JPG images found in dropped folder.', 'idle');
          }
          return;
        }
      }
      if (dt.files && dt.files.length) {
        state.activeFileList = dt.files;
        handleFileList(dt.files, null);
      }
    });

    $('btnLoadDemo').addEventListener('click', () => loadDemo($('demoPhenotypeSelect').value));
    $('btnRunAnalysis').addEventListener('click', () => runFullAnalysis());
    $('btnAutoContrast').addEventListener('click', () => autoContrastAll(true));
    $('btnAutoProfile').addEventListener('click', () => autoSampleLineProfile(true));

    // Per-channel visibility & contrast sliders
    const chBindings = [
      ['hoechst', 'visHoechst', 'minHoechst', 'maxHoechst', 'minValHoechst', 'maxValHoechst'],
      ['poi', 'visPoi', 'minPoi', 'maxPoi', 'minValPoi', 'maxValPoi'],
      ['cellmask', 'visCellmask', 'minCellmask', 'maxCellmask', 'minValCellmask', 'maxValCellmask'],
      ['cy7', 'visCy7', 'minCy7', 'maxCy7', 'minValCy7', 'maxValCy7'],
    ];
    chBindings.forEach(([key, visId, minId, maxId, minValId, maxValId]) => {
      $(visId).addEventListener('change', (e) => {
        state.display[key].visible = e.target.checked;
        state.offscreenDirty = true;
        renderStage();
      });
      $(minId).addEventListener('input', (e) => {
        state.display[key].min = Number(e.target.value);
        $(minValId).textContent = e.target.value;
        state.offscreenDirty = true;
        renderStage();
      });
      $(maxId).addEventListener('input', (e) => {
        state.display[key].max = Number(e.target.value);
        $(maxValId).textContent = e.target.value;
        state.offscreenDirty = true;
        renderStage();
      });
    });

    // Cy7 Signal Strength Presets (one-click tuning for weak/dim Cy7 wells!)
    const CY7_PRESETS = {
      standard: { weakBoost: 2.0, localAdapt: 0.65, cy7Weight: 0.85, fusion: 0.22, noiseSupp: 1.50, snapRad: 12, bridgeGaps: true, mergeBinuc: true },
      weak: { weakBoost: 3.0, localAdapt: 0.82, cy7Weight: 0.78, fusion: 0.12, noiseSupp: 1.15, snapRad: 16, bridgeGaps: true, mergeBinuc: false },
      'ultra-weak': { weakBoost: 3.6, localAdapt: 0.90, cy7Weight: 0.58, fusion: 0.09, noiseSupp: 0.95, snapRad: 18, bridgeGaps: true, mergeBinuc: false },
      bright: { weakBoost: 1.2, localAdapt: 0.30, cy7Weight: 0.90, fusion: 0.28, noiseSupp: 1.85, snapRad: 10, bridgeGaps: false, mergeBinuc: true },
    };

    $('cy7PresetSelect').addEventListener('change', (e) => {
      const p = CY7_PRESETS[e.target.value];
      if (!p) return;
      $('cy7WeakBoostSlider').value = String(p.weakBoost);
      $('cy7WeakBoostVal').textContent = `${p.weakBoost.toFixed(1)}×`;
      $('cy7LocalAdaptSlider').value = String(p.localAdapt);
      $('cy7LocalAdaptVal').textContent = p.localAdapt.toFixed(2);
      $('cy7WeightSlider').value = String(p.cy7Weight);
      $('cy7WeightVal').textContent = p.cy7Weight.toFixed(2);
      $('cy7FusionSlider').value = String(p.fusion);
      $('cy7FusionVal').textContent = p.fusion.toFixed(2);
      $('cy7NoiseSuppSlider').value = String(p.noiseSupp);
      $('cy7NoiseSuppVal').textContent = p.noiseSupp.toFixed(2);
      $('cy7SnapRadSlider').value = String(p.snapRad);
      $('cy7SnapRadVal').textContent = `${p.snapRad} px`;
      $('cy7BridgeGapsCheck').checked = p.bridgeGaps;
      $('mergeBinucleatedCheck').checked = p.mergeBinuc;
      runFullAnalysis();
    });

    // Segmentation sliders readout + re-run
    const sliderReadouts = [
      ['cy7WeakBoostSlider', 'cy7WeakBoostVal', (v) => `${Number(v).toFixed(1)}×`],
      ['cy7LocalAdaptSlider', 'cy7LocalAdaptVal', (v) => Number(v).toFixed(2)],
      ['cy7WeightSlider', 'cy7WeightVal', (v) => Number(v).toFixed(2)],
      ['memWidthSlider', 'memWidthVal', (v) => `${v} px`],
      ['cy7FusionSlider', 'cy7FusionVal', (v) => Number(v).toFixed(2)],
      ['cy7NoiseSuppSlider', 'cy7NoiseSuppVal', (v) => Number(v).toFixed(2)],
      ['cy7SnapRadSlider', 'cy7SnapRadVal', (v) => `${v} px`],
      ['binucRidgeSlider', 'binucRidgeVal', (v) => Number(v).toFixed(3)],
      ['nucThreshSlider', 'nucThreshVal', (v) => Number(v).toFixed(2)],
      ['cmThreshSlider', 'cmThreshVal', (v) => Number(v).toFixed(2)],
      ['samSmoothSlider', 'samSmoothVal', (v) => Number(v).toFixed(2)],
    ];
    sliderReadouts.forEach(([sid, vid, fmt]) => {
      $(sid).addEventListener('input', (e) => { $(vid).textContent = fmt(e.target.value); });
      $(sid).addEventListener('change', () => runFullAnalysis());
    });

    ['segModeSelect', 'cy7BridgeGapsCheck', 'mergeBinucleatedCheck', 'excludeScaleBarCheck', 'excludeBorderCellsCheck', 'workSizeSelect'].forEach((id) => {
      $(id).addEventListener('change', () => runFullAnalysis());
    });

    // Colocalization controls (instant recompute without re-segmenting!)
    ['colocChanA', 'colocChanB', 'colocRoiSelect', 'bgModeSelect', 'umPerPixelInput'].forEach((id) => {
      $(id).addEventListener('change', () => {
        runColocalizationOnly();
        if (state.lineCoords) refreshLineProfile();
        renderStage();
      });
    });
    $('fovNameInput').addEventListener('input', (e) => { state.fovName = e.target.value || 'FOV_1'; });

    // View mode tabs
    document.querySelectorAll('.view-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.view-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.viewMode = btn.dataset.view;
        state.offscreenDirty = true;
        renderStage();
      });
    });

    // Stage tools (including SAM Point & SAM Box interactive prompts)
    const setTool = (tool) => {
      state.toolMode = tool;
      $('toolPan').classList.toggle('active', tool === 'pan');
      $('toolLine').classList.toggle('active', tool === 'line');
      $('toolExclude').classList.toggle('active', tool === 'exclude');
      $('toolSamPoint').classList.toggle('active', tool === 'sam-point');
      $('toolSamBox').classList.toggle('active', tool === 'sam-box');
      const cvEl = $('microscopyCanvas');
      cvEl.classList.toggle('mode-line', tool === 'line');
      cvEl.classList.toggle('mode-exclude', tool === 'exclude');
      cvEl.classList.toggle('mode-sam-point', tool === 'sam-point');
      cvEl.classList.toggle('mode-sam-box', tool === 'sam-box');
      updateSamStatusBadge();
    };
    $('toolPan').addEventListener('click', () => setTool('pan'));
    $('toolLine').addEventListener('click', () => setTool('line'));
    $('toolExclude').addEventListener('click', () => setTool('exclude'));
    $('toolSamPoint').addEventListener('click', () => {
      setTool('sam-point');
      setStatus('SAM Point mode: click inside any cell to snap a closed-loop membrane (Shift+Click = + Include, Right-Click/Alt+Click = − Exclude).', 'ok');
    });
    $('toolSamBox').addEventListener('click', () => {
      setTool('sam-box');
      setStatus('SAM Box mode: drag a bounding box around any cell to solve a box-constrained closed-loop membrane.', 'ok');
    });
    $('btnSamAuto').addEventListener('click', () => runSamAutoLoops());
    $('btnSamDelete').addEventListener('click', () => deleteSelectedSamLoop());
    $('btnSamClear').addEventListener('click', () => clearAllSamLoops());

    $('showMaskOverlay').addEventListener('change', (e) => {
      state.showMaskOverlay = e.target.checked;
      state.offscreenDirty = true;
      renderStage();
    });
    $('showCellIds').addEventListener('change', (e) => {
      state.showCellIds = e.target.checked;
      renderStage();
    });
    $('overlayOpacity').addEventListener('input', (e) => {
      state.overlayOpacity = Number(e.target.value) / 100;
      state.offscreenDirty = true;
      renderStage();
    });

    // Zoom controls
    const applyZoomAtCenter = (factor) => {
      const rect = $('canvasWrap').getBoundingClientRect();
      const cx = rect.width * 0.5;
      const cy = rect.height * 0.5;
      const ix = (cx - state.panX) / state.zoom;
      const iy = (cy - state.panY) / state.zoom;
      state.zoom = Math.max(0.08, Math.min(12, state.zoom * factor));
      state.panX = cx - ix * state.zoom;
      state.panY = cy - iy * state.zoom;
      $('zoomReadout').textContent = `${Math.round(state.zoom * 100)}%`;
      renderStage();
    };
    $('btnZoomIn').addEventListener('click', () => applyZoomAtCenter(1.3));
    $('btnZoomOut').addEventListener('click', () => applyZoomAtCenter(1 / 1.3));
    $('btnZoomFit').addEventListener('click', () => { fitImageToStage(); renderStage(); });

    // Canvas mouse interactions (wheel zoom, pan, swipe drag, line profile drag, SAM Point/Box, cell inspect/exclude)
    const cv = $('microscopyCanvas');
    cv.addEventListener('contextmenu', (e) => {
      if (state.toolMode === 'sam-point') e.preventDefault();
    });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const pos = screenToImage(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      state.zoom = Math.max(0.08, Math.min(12, state.zoom * factor));
      state.panX = pos.sx - pos.ix * state.zoom;
      state.panY = pos.sy - pos.iy * state.zoom;
      $('zoomReadout').textContent = `${Math.round(state.zoom * 100)}%`;
      renderStage();
    }, { passive: false });

    cv.addEventListener('mousedown', (e) => {
      const pos = screenToImage(e.clientX, e.clientY);
      if (state.viewMode === 'swipe' && Math.abs(pos.sx - pos.rect.width * state.swipeFrac) < 22) {
        state.isDraggingSwipe = true;
        return;
      }
      if (state.toolMode === 'sam-point') {
        e.preventDefault();
        const actionType = e.button === 2 || e.altKey ? 'exclude' : e.shiftKey ? 'include' : 'click';
        handleSamPointPrompt(pos.ix, pos.iy, actionType);
        return;
      }
      if (state.toolMode === 'sam-box') {
        state.isDraggingSamBox = true;
        state.samBoxPreview = { x0: pos.ix, y0: pos.iy, x1: pos.ix, y1: pos.iy };
        return;
      }
      if (state.toolMode === 'line') {
        state.isDraggingLine = true;
        state.lineCoords = { x0: pos.ix, y0: pos.iy, x1: pos.ix, y1: pos.iy };
        return;
      }
      if (state.toolMode === 'exclude') {
        const cid = getCellIdAtImageCoords(pos.ix, pos.iy);
        if (cid > 0) {
          state.selectedCellId = cid;
          toggleCellExclusion(cid);
        }
        return;
      }
      state.isDragging = true;
      state.dragStart = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY, moved: false };
    });

    window.addEventListener('mousemove', (e) => {
      const pos = screenToImage(e.clientX, e.clientY);
      if (e.target === cv) updateHudAt(pos.ix, pos.iy);

      if (state.isDraggingSwipe) {
        state.swipeFrac = Math.max(0.05, Math.min(0.95, pos.sx / Math.max(1, pos.rect.width)));
        renderStage();
        return;
      }
      if (state.isDraggingSamBox && state.samBoxPreview) {
        state.samBoxPreview.x1 = Math.max(0, Math.min(state.width - 1, pos.ix));
        state.samBoxPreview.y1 = Math.max(0, Math.min(state.height - 1, pos.iy));
        renderStage();
        return;
      }
      if (state.isDraggingLine && state.lineCoords) {
        state.lineCoords.x1 = Math.max(0, Math.min(state.width - 1, pos.ix));
        state.lineCoords.y1 = Math.max(0, Math.min(state.height - 1, pos.iy));
        refreshLineProfile();
        renderStage();
        return;
      }
      if (state.isDragging && state.dragStart) {
        const dx = e.clientX - state.dragStart.x;
        const dy = e.clientY - state.dragStart.y;
        if (Math.hypot(dx, dy) > 3) state.dragStart.moved = true;
        state.panX = state.dragStart.panX + dx;
        state.panY = state.dragStart.panY + dy;
        renderStage();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (state.isDraggingSamBox && state.samBoxPreview) {
        const box = { ...state.samBoxPreview };
        state.isDraggingSamBox = false;
        state.samBoxPreview = null;
        if (Math.abs(box.x1 - box.x0) >= 8 && Math.abs(box.y1 - box.y0) >= 8) {
          handleSamBoxPrompt(box);
        } else {
          renderStage();
        }
        return;
      }
      if (state.isDragging && state.dragStart && !state.dragStart.moved) {
        // Click to inspect cell
        const pos = screenToImage(e.clientX, e.clientY);
        const cid = getCellIdAtImageCoords(pos.ix, pos.iy);
        state.selectedCellId = cid > 0 ? cid : null;
        if (state.samLoops.length > 0) {
          state.activeSamLoopIdx = cid > 0 && cid <= state.samLoops.length ? cid - 1 : -1;
          updateSamStatusBadge();
        }
        renderSingleCellTable();
        renderSelectedCellBox();
        state.offscreenDirty = true;
        renderStage();
      }
      state.isDragging = false;
      state.isDraggingSwipe = false;
      state.isDraggingLine = false;
      state.dragStart = null;
    });

    // Single-cell table click & QC buttons
    $('singleCellTableBody').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-cell-id]');
      if (!row) return;
      state.selectedCellId = Number(row.dataset.cellId);
      if (state.samLoops.length > 0) {
        state.activeSamLoopIdx = state.selectedCellId >= 1 && state.selectedCellId <= state.samLoops.length ? state.selectedCellId - 1 : -1;
        updateSamStatusBadge();
      }
      renderSingleCellTable();
      renderSelectedCellBox();
      state.offscreenDirty = true;
      renderStage();
    });

    $('btnToggleSelectedExclude').addEventListener('click', () => {
      if (state.selectedCellId) toggleCellExclusion(state.selectedCellId);
    });
    $('btnRestoreAllCells').addEventListener('click', () => {
      state.excludedCellIds.clear();
      runColocalizationOnly();
      state.offscreenDirty = true;
      renderStage();
    });

    // Exports
    const buildExportMeta = () => ({
      fovName: state.fovName,
      umPerPixel: state.umPerPixel,
      channelALabel: CH_META[$('colocChanA').value]?.name,
      channelBLabel: CH_META[$('colocChanB').value]?.name,
      files: {
        hoechst: state.channels.hoechst?.filename,
        poi: state.channels.poi?.filename,
        cellmask: state.channels.cellmask?.filename,
        cy7: state.channels.cy7?.filename,
      },
    });

    $('btnExportXlsx').addEventListener('click', () => {
      if (!state.seg || !state.analysis) return;
      const analyzedFovs = state.plateFovs.filter((f) => f.status === 'done' && f.result);
      if (analyzedFovs.length >= 2) {
        const agg = PlateBatch.aggregatePlateResults(state.plateFovs);
        const bytes = Exporters.buildPlateWorkbookXlsx(state.plateFovs, agg, state.seg, state.analysis, buildExportMeta());
        Exporters.triggerDownload(
          new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
          `Plate_${agg.wells.length}Wells_MembraneColoc.xlsx`
        );
      } else {
        const bytes = Exporters.buildWorkbookXlsx(state.seg, state.analysis, buildExportMeta());
        Exporters.triggerDownload(
          new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
          `${state.fovName}_MembraneColoc.xlsx`
        );
      }
    });

    $('btnExportCsv').addEventListener('click', () => {
      if (!state.analysis) return;
      const analyzedFovs = state.plateFovs.filter((f) => f.status === 'done' && f.result);
      if (analyzedFovs.length >= 2) {
        const agg = PlateBatch.aggregatePlateResults(state.plateFovs);
        const csv = Exporters.buildPlateWellsCsv(agg);
        Exporters.triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `Plate_${agg.wells.length}Wells_Summary.csv`);
      } else {
        const csv = Exporters.buildSingleCellCsv(state.analysis, state.fovName);
        Exporters.triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${state.fovName}_SingleCell_Coloc.csv`);
      }
    });

    $('btnExportPng').addEventListener('click', () => {
      const cvEl = $('microscopyCanvas');
      if (!cvEl) return;
      cvEl.toBlob((blob) => {
        if (blob) Exporters.triggerDownload(blob, `${state.fovName}_${state.viewMode}.png`);
      }, 'image/png');
    });

    $('btnSaveSession').addEventListener('click', () => {
      const json = Exporters.buildSessionJson(state.seg, state.analysis, buildExportMeta(), {
        viewMode: state.viewMode,
        display: state.display,
      });
      Exporters.triggerDownload(new Blob([json], { type: 'application/json' }), `${state.fovName}_session.json`);
    });

    $('btnLoadSession').addEventListener('click', () => $('sessionJsonInput').click());
    $('sessionJsonInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed.segmentationParams) {
          const p = parsed.segmentationParams;
          if (p.mode) $('segModeSelect').value = p.mode;
          if (typeof p.cy7Weight === 'number') { $('cy7WeightSlider').value = String(p.cy7Weight); $('cy7WeightVal').textContent = p.cy7Weight.toFixed(2); }
          if (typeof p.membraneHalfWidthFullPx === 'number') { $('memWidthSlider').value = String(p.membraneHalfWidthFullPx); $('memWidthVal').textContent = `${p.membraneHalfWidthFullPx} px`; }
          if (typeof p.cy7RidgeFusionThreshold === 'number') { $('cy7FusionSlider').value = String(p.cy7RidgeFusionThreshold); $('cy7FusionVal').textContent = p.cy7RidgeFusionThreshold.toFixed(2); }
          if (typeof p.mergeBinucleated === 'boolean') $('mergeBinucleatedCheck').checked = p.mergeBinucleated;
        }
        if (parsed.colocalizationOptions) {
          const co = parsed.colocalizationOptions;
          if (co.channelA) $('colocChanA').value = co.channelA;
          if (co.channelB) $('colocChanB').value = co.channelB;
          if (co.roiMode) $('colocRoiSelect').value = co.roiMode;
          if (co.umPerPixel) { state.umPerPixel = co.umPerPixel; $('umPerPixelInput').value = String(co.umPerPixel); }
          state.excludedCellIds = new Set(co.excludedCellIds || []);
        }
        if (state.width) runFullAnalysis();
        setStatus(`Loaded session parameters from ${f.name}.`, 'ok');
      } catch (err) {
        setStatus(`Invalid session JSON: ${err.message}`, 'idle');
      }
      e.target.value = '';
    });

    $('btnPrintReport').addEventListener('click', () => window.print());

    window.addEventListener('resize', () => {
      renderStage();
      renderLineProfileChart();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    state.viewMode = 'merge';
    bindEvents();
    // Auto-load demo immediately so the live browser tool is interactive on arrival
    loadDemo('mixed');
  });
})();
