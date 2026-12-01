/**
 * BlotQuant — Interactive Western Blot Workbench Controller
 *
 * Connects raw image loading (8/16-bit TIFF, PNG, JPG, WebP), non-destructive display LUTs,
 * automatic lane & band detection, interactive canvas editing, 1D densitometry profile,
 * quantification charts, normalization, and offline exports.
 */
(function (root) {
  'use strict';

  const BQ = root.BlotQuant || {};
  const TiffDecoder = BQ.TiffDecoder;
  const ImageOps = BQ.ImageOps;
  const BlotEngine = BQ.BlotEngine;
  const DemoGenerator = BQ.DemoGenerator;
  const Charts = BQ.Charts;
  const Exporter = BQ.Exporter;

  const BG_HINTS = {
    'rolling-ball':
      'Scale-invariant 1D Rolling Ball (morphological opening) tracks curved membrane background gradients beneath bands across 8-bit and 16-bit blots.',
    'local-flanking':
      'LI-COR Image Studio method: measures median background in top & bottom strips flanking each band box (excluding neighboring bands) and interpolates linearly.',
    'valley-envelope':
      'Piecewise-linear lower convex hull connecting profile valleys (automated ImageJ Gel Analyzer straight-line baseline under each peak).',
    'manual-roi':
      'Subtracts the median intensity measured inside your Blank-Membrane Bg ROI rectangle (use the "Bg ROI" tool in the toolbar to reposition it).',
  };

  const BG_SHORT = {
    'rolling-ball': 'Rolling Ball',
    'local-flanking': 'Flanking',
    'valley-envelope': 'Valley',
    'manual-roi': 'Manual ROI',
  };

  /* -------------------- Application State -------------------- */
  const state = {
    rawImage: null, // Original unmodified decoded image { width, height, rgba, rawGray, rawChannels, bitsPerSample, maxPossible, fileName }
    demoId: null,
    channel: 'gray',
    polarityMode: 'auto', // 'auto' | 'dark-on-light' | 'bright-on-dark'
    polarity: 'dark-on-light',
    transform: { rotate90: 0, flipH: false, flipV: false, fineAngleDeg: 0 },

    // Working transformed raw grayscale (strictly unmodified for quantification!)
    workGray: null,
    workW: 0,
    workH: 0,
    workStats: null,

    // Offscreen display canvas cache (rebuilt only when visual display settings change)
    displayCanvas: null,
    display: {
      lut: 'gray',
      contrastClipPct: 1,
      gamma: 1.0,
      showLanes: true,
      showBands: true,
      showLabels: true,
      showBgZones: false,
      showSat: true,
      zoom: 1.0,
    },

    // Analysis geometry & parameters
    roi: null,
    bgRoi: null,
    params: Object.assign({}, BlotEngine.DEFAULT_PARAMS),
    normConfig: {
      mode: 'row',
      loadingRowId: null,
      referenceType: 'group',
      referenceGroup: null,
      referenceLaneId: null,
    },
    ladderPreset: 'custom',
    ladderKdaText: '',

    // Latest analysis outputs
    analysis: null,
    lanes: [],
    rows: [],
    bands: [],

    // UI selection & interactive canvas state
    tool: 'select', // 'select' | 'add-band' | 'crop-roi' | 'bg-roi'
    selectedLaneId: null,
    selectedBandId: null,
    chartRowId: null,
    chartMetric: 'foldChange',
    chartView: 'grouped',
    resultsRowFilter: 'all',
    profileHitRegions: [],
    drag: null,
  };

  const dom = {};
  let toastTimer = null;

  /* -------------------- Helpers -------------------- */

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(msg) {
    const el = dom.toast;
    if (!el) return;
    el.textContent = msg;
    el.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 2600);
  }

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatCompact(v) {
    return Charts.formatCompact(v);
  }

  function parseLadderKda(text) {
    if (!text || !text.trim()) return [];
    return text
      .split(/[\s,;]+/)
      .map((s) => parseFloat(s))
      .filter((v) => Number.isFinite(v) && v > 0);
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 250);
  }

  function baseFileName() {
    const raw = (state.rawImage && state.rawImage.fileName) || 'western_blot';
    return raw.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
  }

  /* -------------------- Image Pipeline & Display Buffer -------------------- */

  function rebuildWorkGray(resetRoi) {
    if (!state.rawImage) return;
    const chGray = ImageOps.extractChannel(state.rawImage, state.channel);
    const transformed = ImageOps.transformGray(
      chGray,
      state.rawImage.width,
      state.rawImage.height,
      state.transform
    );
    state.workGray = transformed.gray;
    state.workW = transformed.width;
    state.workH = transformed.height;

    if (resetRoi || !state.roi) {
      const mx = Math.round(state.workW * 0.03);
      const my = Math.round(state.workH * 0.04);
      state.roi = { x: mx, y: my, w: Math.max(20, state.workW - 2 * mx), h: Math.max(20, state.workH - 2 * my) };
    } else {
      state.roi = {
        x: Math.max(0, Math.min(state.workW - 20, state.roi.x)),
        y: Math.max(0, Math.min(state.workH - 20, state.roi.y)),
        w: Math.max(20, Math.min(state.workW - state.roi.x, state.roi.w)),
        h: Math.max(20, Math.min(state.workH - state.roi.y, state.roi.h)),
      };
    }

    if (!state.bgRoi || resetRoi) {
      const bw = Math.max(20, Math.round(state.workW * 0.08));
      const bh = Math.max(16, Math.round(state.workH * 0.08));
      state.bgRoi = {
        x: Math.max(4, state.workW - bw - 14),
        y: Math.max(4, state.workH - bh - 14),
        w: bw,
        h: bh,
      };
    }

    // Auto-detect or apply manual polarity
    const polRes = ImageOps.detectPolarity(
      state.workGray,
      state.workW,
      state.workH,
      state.rawImage.maxPossible,
      state.roi
    );
    state.workStats = polRes.stats;
    state.polarity = state.polarityMode === 'auto' ? polRes.polarity : state.polarityMode;

    rebuildDisplayCanvas();
  }

  function rebuildDisplayCanvas() {
    if (!state.workGray || !state.workW || !state.workH) return;

    // Visual contrast stretch strictly for rendering — never alters workGray!
    const stats = state.workStats || ImageOps.computeDistributionStats(state.workGray, null, state.workW, state.workH);
    const clip = state.display.contrastClipPct / 100;
    const maxPos = (state.rawImage && state.rawImage.maxPossible) || 255;

    let displayMin = 0;
    let displayMax = maxPos;
    if (clip > 0) {
      const lo = stats.p01;
      const hi = stats.p99;
      const mid = (lo + hi) * 0.5;
      const halfSpan = Math.max(1, (hi - lo) * 0.5);
      // Contrast slider zooms window from full dynamic range down toward tight band contrast
      const fullHalf = maxPos * 0.5;
      const t = Math.min(1, clip * 2.1);
      displayMin = Math.max(0, mid - (fullHalf * (1 - t) + halfSpan * (1.15 - clip * 0.8) * t));
      displayMax = Math.min(maxPos, mid + (fullHalf * (1 - t) + halfSpan * (1.15 - clip * 0.8) * t));
      if (displayMax <= displayMin + 1) {
        displayMin = lo;
        displayMax = Math.max(lo + 1, hi);
      }
    }

    const rgba = ImageOps.renderDisplayRGBA(state.workGray, state.workW, state.workH, {
      maxPossible: maxPos,
      displayMin,
      displayMax,
      gamma: state.display.gamma,
      lut: state.display.lut,
      polarity: state.polarity,
      highlightSaturation: state.display.showSat || state.display.lut === 'saturation',
    });

    if (!state.displayCanvas) {
      state.displayCanvas = document.createElement('canvas');
    }
    state.displayCanvas.width = state.workW;
    state.displayCanvas.height = state.workH;
    const dctx = state.displayCanvas.getContext('2d');
    const imgData = new ImageData(rgba, state.workW, state.workH);
    dctx.putImageData(imgData, 0, 0);
  }

  function fitZoomToViewport() {
    if (!state.workW || !state.workH || !dom.canvasViewport) return;
    const rect = dom.canvasViewport.getBoundingClientRect();
    const availW = Math.max(300, rect.width - 28);
    const availH = Math.max(240, rect.height - 24);
    const z = Math.min(1.5, availW / state.workW, availH / state.workH);
    state.display.zoom = Math.max(0.25, Math.round(z * 20) / 20);
    dom.zoomLabel.textContent = `${Math.round(state.display.zoom * 100)}%`;
  }

  /* -------------------- Analysis Execution -------------------- */

  /**
   * mode:
   *  - 'full': auto-detect lanes + bands + quantify
   *  - 'bands-only': keep existing lanes, auto-detect bands + quantify
   *  - 'quantify-only': keep existing lanes + bands + rows, recompute background & quantification
   */
  function runAnalysis(mode, demoHints) {
    if (!state.workGray) return;

    const opts = {
      params: state.params,
      polarity: state.polarity,
      maxPossible: state.rawImage.maxPossible,
      roi: state.roi,
      bgRoi: state.bgRoi,
      ladderKda: parseLadderKda(state.ladderKdaText),
      normConfig: state.normConfig,
    };

    if (mode === 'bands-only' && state.lanes.length) {
      opts.existingLanes = state.lanes;
    } else if (mode === 'quantify-only' && state.lanes.length) {
      opts.existingLanes = state.lanes;
      opts.existingBands = state.bands;
      opts.existingRows = state.rows;
    }

    const res = BlotEngine.runFullAnalysis(state.workGray, state.workW, state.workH, opts);
    state.analysis = res;
    state.lanes = res.lanes;
    state.rows = res.rows;
    state.bands = res.bands;

    // Apply optional demo metadata labels after fresh auto-detection
    if (demoHints) {
      if (demoHints.suggestedLaneMeta) {
        state.lanes.forEach((lane, i) => {
          const m = demoHints.suggestedLaneMeta[i];
          if (m) {
            lane.name = m.name;
            lane.group = m.group;
            lane.isLadder = Boolean(m.isLadder);
          }
        });
      }
      if (demoHints.suggestedLadderKda && demoHints.suggestedLadderKda.length) {
        state.ladderKdaText = demoHints.suggestedLadderKda.join(', ');
        dom.ladderKdaInput.value = state.ladderKdaText;
      } else {
        state.ladderKdaText = '';
        dom.ladderKdaInput.value = '';
      }

      // Re-group rows now that ladder lane is flagged, then apply demo row names & loading control
      state.rows = BlotEngine.groupBandsIntoRows(state.bands, state.lanes, state.roi, state.params);
      if (demoHints.suggestedRowNames) {
        state.rows.forEach((r, i) => {
          if (demoHints.suggestedRowNames[i]) r.name = demoHints.suggestedRowNames[i];
        });
      }
      if (
        demoHints.suggestedLoadingRowIndex != null &&
        state.rows[demoHints.suggestedLoadingRowIndex]
      ) {
        state.normConfig.mode = 'row';
        state.normConfig.loadingRowId = state.rows[demoHints.suggestedLoadingRowIndex].id;
      } else if (state.rows.length >= 2) {
        state.normConfig.mode = 'row';
        state.normConfig.loadingRowId = state.rows[state.rows.length - 1].id;
      } else {
        state.normConfig.mode = 'none';
        state.normConfig.loadingRowId = null;
      }
      state.normConfig.referenceType = 'group';
      state.normConfig.referenceGroup = demoHints.suggestedRefGroup || null;

      // Final quick re-quantify with ladder calibration & normalization config
      const res2 = BlotEngine.runFullAnalysis(state.workGray, state.workW, state.workH, {
        params: state.params,
        polarity: state.polarity,
        maxPossible: state.rawImage.maxPossible,
        roi: state.roi,
        bgRoi: state.bgRoi,
        existingLanes: state.lanes,
        existingBands: state.bands,
        existingRows: state.rows,
        ladderKda: parseLadderKda(state.ladderKdaText),
        normConfig: state.normConfig,
      });
      state.analysis = res2;
      state.lanes = res2.lanes;
      state.rows = res2.rows;
      state.bands = res2.bands;
    }

    // Ensure valid default selections
    if (!state.selectedLaneId || !state.lanes.some((l) => l.id === state.selectedLaneId)) {
      const firstSample = state.lanes.find((l) => !l.isLadder && !l.excluded) || state.lanes[0];
      state.selectedLaneId = firstSample ? firstSample.id : null;
    }
    if (state.selectedBandId && !state.bands.some((b) => b.id === state.selectedBandId)) {
      state.selectedBandId = null;
    }
    if (!state.normConfig.loadingRowId || !state.rows.some((r) => r.id === state.normConfig.loadingRowId)) {
      state.normConfig.loadingRowId = state.rows.length >= 2 ? state.rows[state.rows.length - 1].id : null;
      if (!state.normConfig.loadingRowId && state.normConfig.mode === 'row') {
        state.normConfig.mode = 'none';
      }
    }
    if (!state.chartRowId || !state.rows.some((r) => r.id === state.chartRowId)) {
      const nonLoading = state.rows.find((r) => r.id !== state.normConfig.loadingRowId) || state.rows[0];
      state.chartRowId = nonLoading ? nonLoading.id : null;
    }

    syncAllUI();
  }

  /* -------------------- Image Loading (File & Demo) -------------------- */

  function loadDemo(presetId) {
    const demo = DemoGenerator.generateDemo(presetId);
    state.rawImage = demo;
    state.demoId = demo.demoId;
    state.channel = 'gray';
    state.polarityMode = 'auto';
    state.transform = { rotate90: 0, flipH: false, flipV: false, fineAngleDeg: 0 };
    state.roi = demo.suggestedRoi ? Object.assign({}, demo.suggestedRoi) : null;
    state.bgRoi = demo.suggestedBgRoi ? Object.assign({}, demo.suggestedBgRoi) : null;
    state.display.contrastClipPct = 1;
    state.display.gamma = 1.0;
    state.selectedBandId = null;
    state.selectedLaneId = null;
    state.params.laneCountMode = 'auto';

    syncToolbarInputs();
    rebuildWorkGray(false);
    fitZoomToViewport();
    runAnalysis('full', demo);
    showToast(`Loaded ${demo.title}`);
  }

  async function loadImageFile(file) {
    if (!file) return;
    try {
      const lower = (file.name || '').toLowerCase();
      let decoded = null;

      if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
        const buf = await file.arrayBuffer();
        const tiff = await TiffDecoder.decodeTiff(buf);
        decoded = Object.assign(tiff, { fileName: file.name, isDemo: false });
      } else {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Unable to decode image file.'));
            el.src = url;
          });
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          const tmp = document.createElement('canvas');
          tmp.width = w;
          tmp.height = h;
          const tctx = tmp.getContext('2d');
          tctx.drawImage(img, 0, 0);
          const idata = tctx.getImageData(0, 0, w, h);
          const rgba = idata.data;
          const n = w * h;
          const rawGray = new Float64Array(n);
          const rArr = new Float64Array(n);
          const gArr = new Float64Array(n);
          const bArr = new Float64Array(n);
          for (let i = 0; i < n; i++) {
            const o = i * 4;
            rArr[i] = rgba[o];
            gArr[i] = rgba[o + 1];
            bArr[i] = rgba[o + 2];
            rawGray[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
          }
          decoded = {
            width: w,
            height: h,
            rgba,
            rawGray,
            rawChannels: { r: rArr, g: gArr, b: bArr },
            bitsPerSample: 8,
            maxPossible: 255,
            fileName: file.name,
            isDemo: false,
          };
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      state.rawImage = decoded;
      state.demoId = null;
      state.channel = 'gray';
      state.polarityMode = 'auto';
      state.transform = { rotate90: 0, flipH: false, flipV: false, fineAngleDeg: 0 };
      state.display.contrastClipPct = 1;
      state.display.gamma = 1.0;
      state.selectedBandId = null;
      state.selectedLaneId = null;
      state.ladderKdaText = '';
      dom.ladderKdaInput.value = '';
      state.params.laneCountMode = 'auto';

      syncToolbarInputs();
      rebuildWorkGray(true);
      fitZoomToViewport();
      runAnalysis('full');
      showToast(
        `Loaded ${file.name} (${decoded.width}×${decoded.height}, ${decoded.bitsPerSample}-bit, ${
          state.polarity === 'dark-on-light' ? 'Dark on Light' : 'Bright on Dark'
        })`
      );
    } catch (err) {
      showToast(`Error loading image: ${err.message || err}`);
    }
  }

  /* -------------------- Interactive Canvas Rendering -------------------- */

  function renderBlotCanvas() {
    const canvas = dom.blotCanvas;
    if (!canvas || !state.displayCanvas) return;

    const zoom = state.display.zoom;
    const cw = Math.max(1, Math.round(state.workW * zoom));
    const ch = Math.max(1, Math.round(state.workH * zoom));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.clearRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = zoom < 1.5;
    ctx.drawImage(state.displayCanvas, 0, 0, cw, ch);

    const sx = (x) => x * zoom;
    const sy = (y) => y * zoom;

    // 1. Active Analysis ROI Box (dim exterior subtly)
    if (state.roi) {
      const rx = sx(state.roi.x);
      const ry = sy(state.roi.y);
      const rw = sx(state.roi.w);
      const rh = sy(state.roi.h);

      ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
      ctx.fillRect(0, 0, cw, ry);
      ctx.fillRect(0, ry + rh, cw, Math.max(0, ch - ry - rh));
      ctx.fillRect(0, ry, rx, rh);
      ctx.fillRect(rx + rw, ry, Math.max(0, cw - rx - rw), rh);

      ctx.strokeStyle = 'rgba(45, 212, 191, 0.65)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      ctx.setLineDash([]);
    }

    // 2. Manual Background ROI (always shown when Bg ROI tool active or bgMethod === 'manual-roi')
    if (state.bgRoi && (state.params.bgMethod === 'manual-roi' || state.tool === 'bg-roi' || state.display.showBgZones)) {
      const bx = sx(state.bgRoi.x);
      const by = sy(state.bgRoi.y);
      const bw = sx(state.bgRoi.w);
      const bh = sy(state.bgRoi.h);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.setLineDash([]);
      ctx.fillStyle = '#fef3c7';
      ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText('BG ROI', bx + 4, Math.max(12, by - 4));
    }

    // 3. Lanes Overlay
    const rowMap = new Map(state.rows.map((r) => [r.id, r]));
    if (state.display.showLanes && state.roi) {
      const ry1 = sy(state.roi.y);
      const ry2 = sy(state.roi.y + state.roi.h);

      for (const lane of state.lanes) {
        const lx1 = sx(lane.x1);
        const lx2 = sx(lane.x2);
        const lw = lx2 - lx1;
        const isSel = lane.id === state.selectedLaneId;

        if (isSel) {
          ctx.fillStyle = 'rgba(20, 184, 166, 0.10)';
          ctx.fillRect(lx1, ry1, lw, ry2 - ry1);
        }

        ctx.strokeStyle = lane.excluded
          ? 'rgba(148, 163, 184, 0.45)'
          : lane.isLadder
            ? 'rgba(251, 191, 36, 0.72)'
            : isSel
              ? '#2dd4bf'
              : 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = isSel ? 1.8 : 1;
        ctx.setLineDash(lane.excluded ? [3, 3] : []);
        ctx.strokeRect(lx1 + 0.5, ry1 + 0.5, lw, ry2 - ry1);
        ctx.setLineDash([]);

        // Lane Header Pill
        if (state.display.showLabels) {
          const pillText = lane.isLadder ? `M · ${lane.name}` : `${lane.index + 1}. ${lane.name}`;
          ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
          const shortLbl = pillText.length > 12 ? `${pillText.slice(0, 11)}…` : pillText;
          const tw = ctx.measureText(shortLbl).width + 8;
          const px = Math.max(2, Math.min(cw - tw - 2, (lx1 + lx2) * 0.5 - tw * 0.5));
          const py = Math.max(3, ry1 - 19);

          ctx.fillStyle = isSel ? '#0f766e' : lane.isLadder ? '#b45309' : 'rgba(15, 23, 42, 0.82)';
          ctx.fillRect(px, py, tw, 16);
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(shortLbl, px + tw * 0.5, py + 8.5);
        }
      }
    }

    // 4. Detected Bands Overlay
    if (state.display.showBands) {
      for (const band of state.bands) {
        const bx1 = sx(band.x1);
        const bx2 = sx(band.x2);
        const by1 = sy(band.y1);
        const by2 = sy(band.y2);
        const bw = bx2 - bx1;
        const bh = by2 - by1;
        const row = rowMap.get(band.rowId);
        const color = band.rowId === 'row-ladder' ? '#f59e0b' : row ? row.color : '#14b8a6';
        const isSel = band.id === state.selectedBandId;

        // Optional local-flanking background strip visualization
        if (
          (state.display.showBgZones || isSel) &&
          state.params.bgMethod === 'local-flanking' &&
          band.flankingMeta
        ) {
          const fm = band.flankingMeta;
          ctx.fillStyle = 'rgba(245, 158, 11, 0.24)';
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.8)';
          ctx.lineWidth = 1;
          if (fm.topEnd > fm.topStart) {
            ctx.fillRect(bx1, sy(fm.topStart), bw, sy(fm.topEnd - fm.topStart));
            ctx.strokeRect(bx1, sy(fm.topStart), bw, sy(fm.topEnd - fm.topStart));
          }
          if (fm.botEnd > fm.botStart) {
            ctx.fillRect(bx1, sy(fm.botStart), bw, sy(fm.botEnd - fm.botStart));
            ctx.strokeRect(bx1, sy(fm.botStart), bw, sy(fm.botEnd - fm.botStart));
          }
        }

        // Band rectangle
        ctx.fillStyle = isSel ? `${color}3d` : `${color}1f`;
        ctx.fillRect(bx1, by1, bw, bh);

        ctx.strokeStyle = band.isSaturated ? '#ef4444' : isSel ? '#ffffff' : color;
        ctx.lineWidth = isSel ? 2.2 : 1.5;
        ctx.strokeRect(bx1 + 0.5, by1 + 0.5, bw, bh);

        if (isSel) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.strokeRect(bx1 - 1.5, by1 - 1.5, bw + 3, bh + 3);

          // Top & bottom resize grab handles
          const midX = (bx1 + bx2) * 0.5;
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.fillRect(midX - 10, by1 - 3, 20, 6);
          ctx.strokeRect(midX - 10, by1 - 3, 20, 6);
          ctx.fillRect(midX - 10, by2 - 3, 20, 6);
          ctx.strokeRect(midX - 10, by2 - 3, 20, 6);
        }

        // Compact band numeric badge
        if (state.display.showLabels && bw >= 26) {
          const valText =
            band.rowId === 'row-ladder' && band.estimatedMwKda
              ? `${Math.round(band.estimatedMwKda)}k`
              : band.foldChange != null && state.normConfig.mode !== 'none'
                ? `${band.foldChange.toFixed(2)}×`
                : formatCompact(band.netVolume);
          const tagText = band.isSaturated ? `${valText}!` : valText;
          ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          const tw = ctx.measureText(tagText).width + 6;
          const tx = bx2 - tw - 1;
          const ty = Math.max(by1 - 13, 2);
          ctx.fillStyle = band.isSaturated ? '#dc2626' : 'rgba(15, 23, 42, 0.78)';
          ctx.fillRect(tx, ty, tw, 12.5);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(tagText, tx + tw * 0.5, ty + 6.5);
        }
      }
    }

    // 5. Active rubber-band drag preview (Crop ROI / Bg ROI / Add Band)
    if (state.drag && state.drag.previewRect) {
      const r = state.drag.previewRect;
      ctx.strokeStyle = state.tool === 'bg-roi' ? '#f59e0b' : '#2dd4bf';
      ctx.fillStyle = state.tool === 'bg-roi' ? 'rgba(245,158,11,0.18)' : 'rgba(45,212,191,0.18)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.fillRect(sx(r.x), sy(r.y), sx(r.w), sy(r.h));
      ctx.strokeRect(sx(r.x), sy(r.y), sx(r.w), sy(r.h));
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  /* -------------------- Canvas Hit-Testing & Mouse Editing -------------------- */

  function canvasToImageCoords(evt) {
    const rect = dom.blotCanvas.getBoundingClientRect();
    const zoom = state.display.zoom || 1;
    const x = (evt.clientX - rect.left) / zoom;
    const y = (evt.clientY - rect.top) / zoom;
    return {
      x: Math.max(0, Math.min(state.workW - 1, x)),
      y: Math.max(0, Math.min(state.workH - 1, y)),
    };
  }

  function findHitTarget(pt) {
    const tol = Math.max(4, 7 / (state.display.zoom || 1));

    // Check selected band resize handles first
    if (state.selectedBandId) {
      const sb = state.bands.find((b) => b.id === state.selectedBandId);
      if (sb && pt.x >= sb.x1 - tol && pt.x <= sb.x2 + tol) {
        if (Math.abs(pt.y - sb.y1) <= tol) return { type: 'band-top', band: sb };
        if (Math.abs(pt.y - sb.y2) <= tol) return { type: 'band-bottom', band: sb };
      }
    }

    // Check any band interior or edge
    for (let i = state.bands.length - 1; i >= 0; i--) {
      const b = state.bands[i];
      if (pt.x >= b.x1 && pt.x <= b.x2 && pt.y >= b.y1 - 2 && pt.y <= b.y2 + 2) {
        if (Math.abs(pt.y - b.y1) <= tol) return { type: 'band-top', band: b };
        if (Math.abs(pt.y - b.y2) <= tol) return { type: 'band-bottom', band: b };
        return { type: 'band-body', band: b };
      }
    }

    // Check lane left/right borders
    if (state.roi && pt.y >= state.roi.y && pt.y <= state.roi.y + state.roi.h) {
      for (const lane of state.lanes) {
        if (Math.abs(pt.x - lane.x1) <= tol) return { type: 'lane-left', lane };
        if (Math.abs(pt.x - lane.x2) <= tol) return { type: 'lane-right', lane };
      }
      for (const lane of state.lanes) {
        if (pt.x >= lane.x1 && pt.x <= lane.x2) return { type: 'lane-body', lane };
      }
    }

    return null;
  }

  function onCanvasMouseDown(evt) {
    if (!state.workGray || evt.button !== 0) return;
    const pt = canvasToImageCoords(evt);

    if (state.tool === 'crop-roi' || state.tool === 'bg-roi') {
      state.drag = {
        mode: state.tool,
        startX: pt.x,
        startY: pt.y,
        previewRect: { x: pt.x, y: pt.y, w: 1, h: 1 },
      };
      return;
    }

    if (state.tool === 'add-band') {
      const lane =
        state.lanes.find((l) => pt.x >= l.x1 && pt.x <= l.x2) ||
        state.lanes.reduce(
          (best, l) => (!best || Math.abs(l.centerX - pt.x) < Math.abs(best.centerX - pt.x) ? l : best),
          null
        );
      if (!lane) return;
      state.selectedLaneId = lane.id;
      state.drag = {
        mode: 'add-band',
        lane,
        startY: pt.y,
        previewRect: { x: lane.x1, y: pt.y - 8, w: lane.x2 - lane.x1, h: 16 },
      };
      renderBlotCanvas();
      return;
    }

    // Select / Edit tool
    const hit = findHitTarget(pt);
    if (!hit) {
      state.selectedBandId = null;
      updateSelectedBandBar();
      renderBlotCanvas();
      return;
    }

    if (hit.type === 'band-top' || hit.type === 'band-bottom' || hit.type === 'band-body') {
      state.selectedBandId = hit.band.id;
      state.selectedLaneId = hit.band.laneId;
      state.drag = {
        mode: hit.type,
        band: hit.band,
        startY: pt.y,
        origY1: hit.band.y1,
        origY2: hit.band.y2,
      };
      syncProfileChart();
      updateSelectedBandBar();
      renderBlotCanvas();
      highlightSelectedRowInTable();
      return;
    }

    if (hit.type === 'lane-left' || hit.type === 'lane-right') {
      state.selectedLaneId = hit.lane.id;
      state.drag = {
        mode: hit.type,
        lane: hit.lane,
        startX: pt.x,
        origX1: hit.lane.x1,
        origX2: hit.lane.x2,
      };
      syncProfileChart();
      renderBlotCanvas();
      return;
    }

    if (hit.type === 'lane-body') {
      state.selectedLaneId = hit.lane.id;
      state.selectedBandId = null;
      updateSelectedBandBar();
      syncProfileChart();
      renderBlotCanvas();
    }
  }

  function onCanvasMouseMove(evt) {
    if (!state.workGray) return;
    const pt = canvasToImageCoords(evt);

    // Update live pixel readout
    const ix = Math.round(pt.x);
    const iy = Math.round(pt.y);
    const rawVal = state.workGray[iy * state.workW + ix];
    const sigVal =
      state.analysis && state.analysis.signal ? state.analysis.signal[iy * state.workW + ix] : 0;
    dom.statusCursor.textContent = `x: ${ix}, y: ${iy} · Raw: ${Math.round(rawVal)} · Sig: ${Math.round(sigVal)}`;

    if (!state.drag) {
      if (state.tool === 'select') {
        const hit = findHitTarget(pt);
        if (!hit) dom.blotCanvas.style.cursor = 'default';
        else if (hit.type === 'band-top' || hit.type === 'band-bottom') dom.blotCanvas.style.cursor = 'ns-resize';
        else if (hit.type === 'lane-left' || hit.type === 'lane-right') dom.blotCanvas.style.cursor = 'ew-resize';
        else if (hit.type === 'band-body') dom.blotCanvas.style.cursor = 'grab';
        else dom.blotCanvas.style.cursor = 'pointer';
      } else {
        dom.blotCanvas.style.cursor = 'crosshair';
      }
      return;
    }

    const d = state.drag;
    if (d.mode === 'crop-roi' || d.mode === 'bg-roi') {
      d.previewRect = {
        x: Math.min(d.startX, pt.x),
        y: Math.min(d.startY, pt.y),
        w: Math.max(8, Math.abs(pt.x - d.startX)),
        h: Math.max(8, Math.abs(pt.y - d.startY)),
      };
      renderBlotCanvas();
    } else if (d.mode === 'add-band') {
      const y1 = Math.min(d.startY, pt.y);
      const y2 = Math.max(d.startY, pt.y);
      const h = Math.max(12, y2 - y1);
      d.previewRect = {
        x: d.lane.x1,
        y: y2 - y1 < 6 ? d.startY - 9 : y1,
        w: d.lane.x2 - d.lane.x1,
        h: y2 - y1 < 6 ? 18 : h,
      };
      renderBlotCanvas();
    } else if (d.mode === 'band-top') {
      const ny1 = Math.max(state.roi.y, Math.min(d.band.y2 - 4, Math.round(pt.y)));
      d.band.y1 = ny1;
      d.band.manual = true;
      renderBlotCanvas();
    } else if (d.mode === 'band-bottom') {
      const ny2 = Math.min(state.roi.y + state.roi.h, Math.max(d.band.y1 + 4, Math.round(pt.y)));
      d.band.y2 = ny2;
      d.band.manual = true;
      renderBlotCanvas();
    } else if (d.mode === 'band-body') {
      const dy = Math.round(pt.y - d.startY);
      const bh = d.origY2 - d.origY1;
      const ny1 = Math.max(state.roi.y, Math.min(state.roi.y + state.roi.h - bh, d.origY1 + dy));
      d.band.y1 = ny1;
      d.band.y2 = ny1 + bh;
      d.band.peakY = ny1 + bh * 0.5;
      d.band.manual = true;
      renderBlotCanvas();
    } else if (d.mode === 'lane-left') {
      const nx1 = Math.max(state.roi.x, Math.min(d.lane.x2 - 8, Math.round(pt.x)));
      d.lane.x1 = nx1;
      d.lane.centerX = 0.5 * (d.lane.x1 + d.lane.x2);
      state.bands.forEach((b) => {
        if (b.laneId === d.lane.id) b.x1 = nx1;
      });
      renderBlotCanvas();
    } else if (d.mode === 'lane-right') {
      const nx2 = Math.min(state.roi.x + state.roi.w, Math.max(d.lane.x1 + 8, Math.round(pt.x)));
      d.lane.x2 = nx2;
      d.lane.centerX = 0.5 * (d.lane.x1 + d.lane.x2);
      state.bands.forEach((b) => {
        if (b.laneId === d.lane.id) b.x2 = nx2;
      });
      renderBlotCanvas();
    }
  }

  function onCanvasMouseUp() {
    if (!state.drag) return;
    const d = state.drag;
    state.drag = null;

    if (d.mode === 'crop-roi' && d.previewRect && d.previewRect.w >= 24 && d.previewRect.h >= 24) {
      state.roi = {
        x: Math.round(d.previewRect.x),
        y: Math.round(d.previewRect.y),
        w: Math.round(d.previewRect.w),
        h: Math.round(d.previewRect.h),
      };
      setActiveTool('select');
      runAnalysis('full');
      showToast('Updated Crop ROI & re-detected lanes and bands');
    } else if (d.mode === 'bg-roi' && d.previewRect && d.previewRect.w >= 10 && d.previewRect.h >= 10) {
      state.bgRoi = {
        x: Math.round(d.previewRect.x),
        y: Math.round(d.previewRect.y),
        w: Math.round(d.previewRect.w),
        h: Math.round(d.previewRect.h),
      };
      state.params.bgMethod = 'manual-roi';
      dom.bgMethodSelect.value = 'manual-roi';
      updateBgMethodControls();
      setActiveTool('select');
      runAnalysis('quantify-only');
      showToast('Updated Blank-Membrane Bg ROI & re-quantified');
    } else if (d.mode === 'add-band' && d.previewRect) {
      const y1 = Math.max(state.roi.y, Math.round(d.previewRect.y));
      const y2 = Math.min(state.roi.y + state.roi.h, Math.round(d.previewRect.y + d.previewRect.h));
      const newBand = {
        id: `${d.lane.id}-m${Date.now().toString(36).slice(-4)}`,
        laneId: d.lane.id,
        laneIndex: d.lane.index,
        rowId: null,
        x1: d.lane.x1,
        x2: d.lane.x2,
        y1,
        y2: Math.max(y1 + 6, y2),
        peakY: 0.5 * (y1 + Math.max(y1 + 6, y2)),
        manual: true,
      };
      // Match to nearest existing target row if within tolerance, else create new row
      const cy = newBand.peakY;
      const tol = Math.max(14, state.roi.h * 0.06);
      if (d.lane.isLadder) {
        newBand.rowId = 'row-ladder';
      } else {
        let bestRow = null;
        let bestDist = Infinity;
        for (const r of state.rows) {
          const alreadyHas = state.bands.some((b) => b.laneId === d.lane.id && b.rowId === r.id);
          if (alreadyHas) continue;
          const dist = Math.abs(cy - r.meanY);
          if (dist <= tol && dist < bestDist) {
            bestDist = dist;
            bestRow = r;
          }
        }
        if (bestRow) {
          newBand.rowId = bestRow.id;
        } else {
          const newIdx = state.rows.length;
          const newRow = {
            id: `row-${Date.now().toString(36).slice(-4)}`,
            index: newIdx,
            name: `Target ${newIdx + 1}`,
            color: BlotEngine.ROW_PALETTE[newIdx % BlotEngine.ROW_PALETTE.length],
            meanY: cy,
            isLoadingControl: false,
          };
          state.rows.push(newRow);
          newBand.rowId = newRow.id;
        }
      }
      state.bands.push(newBand);
      state.selectedBandId = newBand.id;
      runAnalysis('quantify-only');
      showToast(`Added manual band in ${d.lane.name}`);
    } else if (
      d.mode === 'band-top' ||
      d.mode === 'band-bottom' ||
      d.mode === 'band-body' ||
      d.mode === 'lane-left' ||
      d.mode === 'lane-right'
    ) {
      runAnalysis('quantify-only');
    } else {
      renderBlotCanvas();
    }
  }

  /* -------------------- Band & Row Actions -------------------- */

  function deleteSelectedBand() {
    if (!state.selectedBandId) return;
    state.bands = state.bands.filter((b) => b.id !== state.selectedBandId);
    state.selectedBandId = null;
    runAnalysis('quantify-only');
    showToast('Deleted selected band');
  }

  function propagateBandAcrossLanes(sourceBand) {
    if (!sourceBand || !sourceBand.rowId || sourceBand.rowId === 'row-ladder') return;
    let added = 0;
    for (const lane of state.lanes) {
      if (lane.isLadder || lane.excluded) continue;
      const exists = state.bands.some((b) => b.laneId === lane.id && b.rowId === sourceBand.rowId);
      if (exists) continue;
      state.bands.push({
        id: `${lane.id}-p${Date.now().toString(36).slice(-3)}${added}`,
        laneId: lane.id,
        laneIndex: lane.index,
        rowId: sourceBand.rowId,
        x1: lane.x1,
        x2: lane.x2,
        y1: sourceBand.y1,
        y2: sourceBand.y2,
        peakY: 0.5 * (sourceBand.y1 + sourceBand.y2),
        manual: true,
      });
      added++;
    }
    if (added > 0) {
      runAnalysis('quantify-only');
      showToast(`Placed matching band window in ${added} missing lane${added === 1 ? '' : 's'}`);
    } else {
      showToast('All sample lanes already have a band in this row');
    }
  }

  function setActiveTool(toolName) {
    state.tool = toolName;
    [dom.toolSelect, dom.toolAddBand, dom.toolCropRoi, dom.toolBgRoi].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle('active', btn.dataset.tool === toolName);
    });
    renderBlotCanvas();
  }

  /* -------------------- UI Synchronization -------------------- */

  function syncToolbarInputs() {
    dom.polaritySelect.value = state.polarityMode;
    dom.channelSelect.value = state.channel;
    dom.lutSelect.value = state.display.lut;
    dom.displayContrastRange.value = String(state.display.contrastClipPct);
    dom.displayGammaRange.value = String(state.display.gamma);
    dom.deskewRange.value = String(state.transform.fineAngleDeg);
    dom.deskewValue.textContent = `${state.transform.fineAngleDeg.toFixed(1)}°`;
    dom.bgMethodSelect.value = state.params.bgMethod;
    dom.quantModeSelect.value = state.params.quantMode;
    dom.rollingBallRange.value = String(state.params.rollingBallRadius);
    dom.rollingBallVal.textContent = `${state.params.rollingBallRadius} px`;
    dom.flankMarginRange.value = String(state.params.flankingMargin);
    dom.flankMarginVal.textContent = `${state.params.flankingMargin} px`;
    dom.flankGapRange.value = String(state.params.flankingGap);
    dom.flankGapVal.textContent = `${state.params.flankingGap} px`;
    dom.laneModeSelect.value = state.params.laneCountMode;
    dom.manualLaneCountInput.value = String(state.lanes.length || state.params.manualLaneCount);
    dom.manualLaneCountInput.disabled = state.params.laneCountMode !== 'manual';
    dom.laneWidthRange.value = String(Math.round(state.params.laneWidthRatio * 100));
    dom.laneWidthVal.textContent = `${Math.round(state.params.laneWidthRatio * 100)}%`;
    dom.snrRange.value = String(state.params.snrThreshold);
    dom.snrVal.textContent = `${state.params.snrThreshold.toFixed(1)} σ`;
    dom.smoothRange.value = String(state.params.smoothSigma);
    dom.smoothVal.textContent = `${state.params.smoothSigma.toFixed(1)} px`;
    dom.minSepRange.value = String(state.params.minBandSeparation);
    dom.minSepVal.textContent = `${state.params.minBandSeparation} px`;
    dom.minHeightRange.value = String(state.params.minBandHeight);
    dom.minHeightVal.textContent = `${state.params.minBandHeight} px`;
    updateBgMethodControls();
  }

  function updateBgMethodControls() {
    const m = state.params.bgMethod;
    dom.bgMethodHint.textContent = BG_HINTS[m] || '';
    dom.rollingBallControls.style.display = m === 'rolling-ball' ? '' : 'none';
    dom.flankingControls.style.display = m === 'local-flanking' ? '' : 'none';
  }

  function updateSelectedBandBar() {
    const b = state.bands.find((item) => item.id === state.selectedBandId);
    if (!b) {
      dom.selectedBandBar.classList.remove('visible');
      return;
    }
    const lane = state.lanes.find((l) => l.id === b.laneId);
    const row = state.rows.find((r) => r.id === b.rowId);
    const label = `${lane ? lane.name : b.laneId} · ${b.rowId === 'row-ladder' ? 'Ladder' : row ? row.name : 'Band'}`;
    dom.selectedBandSummary.textContent = `${label} | Net: ${formatCompact(b.netVolume)} | SNR: ${b.snr.toFixed(1)}${
      b.isSaturated ? ' | ⚠ SATURATED' : ''
    }`;
    dom.btnPropagateBand.style.display = b.rowId && b.rowId !== 'row-ladder' ? '' : 'none';
    dom.selectedBandBar.classList.add('visible');
  }

  function syncProfileChart() {
    if (!state.analysis) return;

    // Populate lane select
    dom.profileLaneSelect.innerHTML = state.lanes
      .map(
        (l) =>
          `<option value="${escHtml(l.id)}" ${l.id === state.selectedLaneId ? 'selected' : ''}>${l.index + 1}. ${escHtml(
            l.name
          )}${l.group ? ` (${escHtml(l.group)})` : ''}</option>`
      )
      .join('');

    const lane = state.lanes.find((l) => l.id === state.selectedLaneId) || state.lanes[0];
    const lp = lane ? state.analysis.laneProfiles.get(lane.id) : null;
    const laneBands = lane ? state.bands.filter((b) => b.laneId === lane.id) : [];
    const rowsById = new Map(state.rows.map((r) => [r.id, r]));

    state.profileHitRegions = Charts.renderLaneProfileChart(dom.profileCanvas, {
      lane,
      laneProfile: lp,
      laneBands,
      rowsById,
      selectedBandId: state.selectedBandId,
      bgMethod: state.params.bgMethod,
    });

    if (lane) {
      dom.profileInfoBadge.textContent = `${lane.name}: ${laneBands.length} band${laneBands.length === 1 ? '' : 's'} · ${
        BG_SHORT[state.params.bgMethod] || state.params.bgMethod
      }`;
    }
  }

  function syncQuantChart() {
    if (!state.analysis) return;

    dom.chartRowSelect.innerHTML = state.rows
      .map(
        (r) =>
          `<option value="${escHtml(r.id)}" ${r.id === state.chartRowId ? 'selected' : ''}>${escHtml(r.name)}</option>`
      )
      .join('');

    const rr = (state.analysis.perRowResults || []).find((item) => item.row.id === state.chartRowId) ||
      (state.analysis.perRowResults && state.analysis.perRowResults[0]) ||
      null;

    Charts.renderQuantChart(dom.quantChartCanvas, {
      rowResult: rr,
      groupStats: state.analysis.groupStats || [],
      metric: state.chartMetric,
      view: state.chartView,
    });
  }

  function syncLanesAndNormUI() {
    // Normalization controls
    dom.normModeSelect.value = state.normConfig.mode;
    dom.loadingRowField.style.display = state.normConfig.mode === 'row' ? '' : 'none';
    dom.loadingRowSelect.innerHTML = state.rows.length
      ? state.rows
          .map(
            (r) =>
              `<option value="${escHtml(r.id)}" ${
                r.id === state.normConfig.loadingRowId ? 'selected' : ''
              }>${escHtml(r.name)}</option>`
          )
          .join('')
      : '<option value="">No rows detected</option>';

    dom.refTypeSelect.value = state.normConfig.referenceType;
    const sampleLanes = state.lanes.filter((l) => !l.isLadder && !l.excluded);
    if (state.normConfig.referenceType === 'lane') {
      dom.refTargetSelect.innerHTML = sampleLanes
        .map(
          (l) =>
            `<option value="${escHtml(l.id)}" ${
              l.id === state.normConfig.referenceLaneId ? 'selected' : ''
            }>${l.index + 1}. ${escHtml(l.name)}</option>`
        )
        .join('');
    } else {
      const groups = Array.from(new Set(sampleLanes.map((l) => l.group || 'Sample')));
      if (!state.normConfig.referenceGroup || !groups.includes(state.normConfig.referenceGroup)) {
        state.normConfig.referenceGroup = groups[0] || null;
      }
      dom.refTargetSelect.innerHTML = groups
        .map(
          (g) =>
            `<option value="${escHtml(g)}" ${g === state.normConfig.referenceGroup ? 'selected' : ''}>${escHtml(
              g
            )}</option>`
        )
        .join('');
    }

    // Target Rows editor
    dom.rowEditorList.innerHTML = state.rows.length
      ? state.rows
          .map((r) => {
            const count = state.bands.filter((b) => b.rowId === r.id).length;
            return `
              <div class="row-editor-item" data-row-id="${escHtml(r.id)}">
                <span class="row-dot" style="background:${r.color}"></span>
                <input type="text" class="input input-sm row-name-input" data-row-id="${escHtml(r.id)}" value="${escHtml(r.name)}" aria-label="Target row name" />
                <span class="badge badge-muted">${count}/${sampleLanes.length}</span>
                <button type="button" class="btn btn-xs btn-fill-row" data-row-id="${escHtml(r.id)}" title="Place matching band window in missing lanes">Fill</button>
              </div>
            `;
          })
          .join('')
      : '<div class="hint-box">No sample target rows detected yet.</div>';

    // Lane editor table
    dom.laneEditorBody.innerHTML = state.lanes
      .map(
        (l) => `
        <tr data-lane-id="${escHtml(l.id)}">
          <td class="num">${l.index + 1}</td>
          <td><input type="text" class="input lane-input lane-name-edit" data-lane-id="${escHtml(l.id)}" value="${escHtml(l.name)}" aria-label="Lane ${l.index + 1} name" /></td>
          <td><input type="text" class="input group-input lane-group-edit" data-lane-id="${escHtml(l.id)}" value="${escHtml(l.group)}" aria-label="Lane ${l.index + 1} group" /></td>
          <td style="text-align:center"><input type="checkbox" class="lane-ladder-chk" data-lane-id="${escHtml(l.id)}" ${l.isLadder ? 'checked' : ''} aria-label="Mark lane ${l.index + 1} as MW Ladder" /></td>
          <td style="text-align:center"><input type="checkbox" class="lane-excl-chk" data-lane-id="${escHtml(l.id)}" ${l.excluded ? 'checked' : ''} aria-label="Exclude lane ${l.index + 1}" /></td>
          <td><button type="button" class="btn btn-xs btn-danger btn-del-lane" data-lane-id="${escHtml(l.id)}" title="Remove lane">×</button></td>
        </tr>
      `
      )
      .join('');

    // MW calibration fit readout
    const cal = state.analysis && state.analysis.mwCalibration;
    if (cal) {
      dom.ladderFitStatus.textContent = `MW calibration active (${cal.points.length} markers, log10(MW) vs Rf R² = ${cal.r2.toFixed(4)}).`;
    } else if (state.lanes.some((l) => l.isLadder)) {
      dom.ladderFitStatus.textContent = 'Enter at least 2 kDa values (top → bottom) matching your ladder bands to estimate apparent kDa.';
    } else {
      dom.ladderFitStatus.textContent = 'Check "Lad" on a marker lane and enter kDa values to calibrate apparent molecular weights.';
    }
  }

  function highlightSelectedRowInTable() {
    const trs = dom.resultsTableBody.querySelectorAll('tr[data-band-id]');
    trs.forEach((tr) => {
      tr.classList.toggle('selected-row', tr.dataset.bandId === state.selectedBandId);
    });
  }

  function syncResultsTables() {
    if (!state.analysis) return;
    const laneMap = new Map(state.lanes.map((l) => [l.id, l]));
    const rowMap = new Map(state.rows.map((r) => [r.id, r]));

    // KPIs
    const satCount = state.bands.filter((b) => b.isSaturated).length;
    dom.kpiLanes.textContent = String(state.lanes.length);
    dom.kpiBands.textContent = String(state.bands.length);
    dom.kpiSaturated.textContent = String(satCount);
    dom.kpiSaturated.classList.toggle('warn', satCount > 0);
    dom.kpiBgMethod.textContent = BG_SHORT[state.params.bgMethod] || state.params.bgMethod;

    // Row filter dropdown
    const prevFilter = state.resultsRowFilter;
    dom.resultsRowFilter.innerHTML =
      `<option value="all" ${prevFilter === 'all' ? 'selected' : ''}>All Target Rows</option>` +
      state.rows
        .map(
          (r) =>
            `<option value="${escHtml(r.id)}" ${prevFilter === r.id ? 'selected' : ''}>${escHtml(r.name)}</option>`
        )
        .join('') +
      `<option value="row-ladder" ${prevFilter === 'row-ladder' ? 'selected' : ''}>MW Ladder</option>`;

    const filteredBands = state.bands.filter((b) => {
      if (state.resultsRowFilter === 'all') return true;
      return b.rowId === state.resultsRowFilter;
    });

    dom.resultsTableBody.innerHTML = filteredBands.length
      ? filteredBands
          .map((b) => {
            const lane = laneMap.get(b.laneId);
            const row = rowMap.get(b.rowId);
            const color = b.rowId === 'row-ladder' ? '#f59e0b' : row ? row.color : '#64748b';
            const rowLabel = b.rowId === 'row-ladder' ? 'Ladder' : row ? row.name : '—';
            const foldText = b.foldChange != null ? `${b.foldChange.toFixed(2)}×` : '—';
            const mwText = b.estimatedMwKda != null ? `${b.estimatedMwKda.toFixed(1)}` : '—';
            const qcBadge = b.isSaturated
              ? `<span class="badge badge-sat" title="${b.saturatedPct.toFixed(1)}% clipped pixels">SAT</span>`
              : `<span class="badge badge-ok">OK</span>`;
            const isSel = b.id === state.selectedBandId ? ' selected-row' : '';

            return `
              <tr class="clickable${isSel}" data-band-id="${escHtml(b.id)}">
                <td>${escHtml(lane ? lane.name : b.laneId)}</td>
                <td><span class="row-dot" style="background:${color}"></span>${escHtml(rowLabel)}</td>
                <td class="num">${formatCompact(b.rawVolume)}</td>
                <td class="num">${formatCompact(b.bgTotal)}</td>
                <td class="num"><strong>${formatCompact(b.netVolume)}</strong></td>
                <td class="num">${foldText}</td>
                <td class="num">${b.snr.toFixed(1)}</td>
                <td class="num">${mwText}</td>
                <td>${qcBadge}</td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="9" style="text-align:center;color:#64748b;padding:16px">No bands match filter.</td></tr>';

    // Group Summary Stats table
    const gStats = (state.analysis.groupStats || []).filter(
      (g) => state.resultsRowFilter === 'all' || g.rowId === state.resultsRowFilter
    );

    dom.groupStatsTableBody.innerHTML = gStats.length
      ? gStats
          .map((g) => {
            const foldCell =
              g.meanFold != null
                ? `${g.meanFold.toFixed(2)} ± ${(g.sdFold || 0).toFixed(2)}`
                : '—';
            const cvCell = g.cvPct != null ? `${g.cvPct.toFixed(1)}%` : '—';
            let pCell = '<span class="badge badge-muted">Ctrl</span>';
            if (!g.isReference) {
              if (g.pValue == null) {
                pCell = '<span class="badge badge-muted">n&lt;2</span>';
              } else {
                const stars = Charts.significanceStars(g.pValue);
                const pStr = g.pValue < 0.0001 ? '<0.0001' : g.pValue.toFixed(4);
                const cls = g.pValue < 0.05 ? 'badge-sig' : 'badge-muted';
                pCell = `<span class="badge ${cls}">${pStr} ${stars}</span>`;
              }
            }
            return `
              <tr>
                <td><span class="row-dot" style="background:${g.rowColor}"></span>${escHtml(g.rowName)}</td>
                <td>${escHtml(g.group)}</td>
                <td class="num">${g.n}</td>
                <td class="num">${foldCell}</td>
                <td class="num">${cvCell}</td>
                <td class="num">${pCell}</td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="6" style="text-align:center;color:#64748b;padding:14px">Assign groups to lanes for replicate statistics.</td></tr>';
  }

  function syncStatusFileMeta() {
    if (!state.rawImage) return;
    const polText = state.polarity === 'dark-on-light' ? 'Dark-on-Light' : 'Bright-on-Dark';
    dom.statusFileMeta.textContent = `${state.rawImage.fileName} · ${state.workW}×${state.workH} · ${state.rawImage.bitsPerSample}-bit · ${polText}`;
  }

  function syncAllUI() {
    syncStatusFileMeta();
    updateSelectedBandBar();
    renderBlotCanvas();
    syncProfileChart();
    syncQuantChart();
    syncLanesAndNormUI();
    syncResultsTables();
  }

  /* -------------------- Exports & Session Persistence -------------------- */

  function buildExportState() {
    const lcRow = state.rows.find((r) => r.id === state.normConfig.loadingRowId);
    return {
      imageMeta: state.rawImage
        ? {
            fileName: state.rawImage.fileName,
            width: state.workW,
            height: state.workH,
            bitsPerSample: state.rawImage.bitsPerSample,
            maxPossible: state.rawImage.maxPossible,
          }
        : {},
      demoId: state.demoId,
      channel: state.channel,
      polarityMode: state.polarityMode,
      polarity: state.polarity,
      transform: state.transform,
      roi: state.roi,
      bgRoi: state.bgRoi,
      params: state.params,
      normConfig: Object.assign({}, state.normConfig, { loadingRowName: lcRow ? lcRow.name : 'None' }),
      ladderPreset: state.ladderPreset,
      ladderKdaText: state.ladderKdaText,
      lanes: state.lanes,
      rows: state.rows,
      bands: state.bands,
      perRowResults: (state.analysis && state.analysis.perRowResults) || [],
      groupStats: (state.analysis && state.analysis.groupStats) || [],
    };
  }

  function handleExportXlsx() {
    const bytes = Exporter.generateXLSX(buildExportState());
    triggerDownload(
      new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      `${baseFileName()}_BlotQuant.xlsx`
    );
    showToast('Exported 4-sheet Excel workbook (.xlsx)');
  }

  function handleExportCsv() {
    const csv = Exporter.generateCSV(buildExportState());
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${baseFileName()}_BlotQuant.csv`);
    showToast('Exported band quantification CSV');
  }

  function handleExportPng() {
    dom.blotCanvas.toBlob((blob) => {
      if (!blob) return;
      triggerDownload(blob, `${baseFileName()}_annotated.png`);
      showToast('Downloaded annotated Western blot PNG');
    }, 'image/png');
  }

  function handleExportChartPng() {
    dom.quantChartCanvas.toBlob((blob) => {
      if (!blob) return;
      triggerDownload(blob, `${baseFileName()}_quant_chart.png`);
      showToast('Downloaded quantification chart PNG');
    }, 'image/png');
  }

  function handleSaveSession() {
    const json = Exporter.serializeSession(buildExportState());
    triggerDownload(new Blob([json], { type: 'application/json' }), `${baseFileName()}_session.json`);
    showToast('Saved portable BlotQuant session (.json)');
  }

  async function handleLoadSession(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const s = Exporter.parseSession(text);
      if (s.demoId && (!state.rawImage || state.demoId !== s.demoId)) {
        const demo = DemoGenerator.generateDemo(s.demoId);
        state.rawImage = demo;
        state.demoId = s.demoId;
      }
      state.channel = s.channel || 'gray';
      state.polarityMode = s.polarityMode || 'auto';
      state.transform = Object.assign({ rotate90: 0, flipH: false, flipV: false, fineAngleDeg: 0 }, s.transform);
      state.params = Object.assign({}, BlotEngine.DEFAULT_PARAMS, s.params);
      state.normConfig = Object.assign({}, state.normConfig, s.normConfig);
      state.roi = s.roi || state.roi;
      state.bgRoi = s.bgRoi || state.bgRoi;
      state.ladderPreset = s.ladderPreset || 'custom';
      state.ladderKdaText = s.ladderKdaText || '';
      dom.ladderKdaInput.value = state.ladderKdaText;
      state.lanes = s.lanes || [];
      state.rows = s.rows || [];
      state.bands = s.bands || [];

      syncToolbarInputs();
      rebuildWorkGray(false);
      fitZoomToViewport();
      runAnalysis(state.lanes.length ? 'quantify-only' : 'full');
      showToast(`Restored session (${file.name})`);
    } catch (err) {
      showToast(`Failed to load session: ${err.message || err}`);
    }
  }

  /* -------------------- Event Binding -------------------- */

  function bindTabs(btnPanePairs) {
    btnPanePairs.forEach(([btn, pane, onShow]) => {
      btn.addEventListener('click', () => {
        btnPanePairs.forEach(([b, p]) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
          p.classList.toggle('active', active);
        });
        if (onShow) onShow();
      });
    });
  }

  function bindEvents() {
    // Upload & Demo
    dom.btnUpload.addEventListener('click', () => dom.fileInput.click());
    dom.fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) loadImageFile(e.target.files[0]);
      e.target.value = '';
    });

    dom.btnLoadDemo.addEventListener('click', () => loadDemo(dom.demoSelect.value));
    dom.demoSelect.addEventListener('change', () => loadDemo(dom.demoSelect.value));
    dom.btnAutoDetect.addEventListener('click', () => {
      runAnalysis('full');
      showToast(`Detected ${state.lanes.length} lanes & ${state.bands.length} bands`);
    });

    // Drag & Drop image upload on viewport
    let dragCounter = 0;
    dom.canvasViewport.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      dom.dropOverlay.classList.add('visible');
    });
    dom.canvasViewport.addEventListener('dragover', (e) => e.preventDefault());
    dom.canvasViewport.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) dom.dropOverlay.classList.remove('visible');
    });
    dom.canvasViewport.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      dom.dropOverlay.classList.remove('visible');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        loadImageFile(e.dataTransfer.files[0]);
      }
    });

    // Exports & Session
    dom.btnExportXlsx.addEventListener('click', handleExportXlsx);
    dom.btnExportCsv.addEventListener('click', handleExportCsv);
    dom.btnExportPng.addEventListener('click', handleExportPng);
    dom.btnExportChartPng.addEventListener('click', handleExportChartPng);
    dom.btnPrint.addEventListener('click', () => window.print());
    dom.btnSaveSession.addEventListener('click', handleSaveSession);
    dom.btnLoadSession.addEventListener('click', () => dom.sessionFileInput.click());
    dom.sessionFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) handleLoadSession(e.target.files[0]);
      e.target.value = '';
    });

    // Tool Mode buttons
    [dom.toolSelect, dom.toolAddBand, dom.toolCropRoi, dom.toolBgRoi].forEach((btn) => {
      btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
    });

    // Polarity, Channel, LUT & Display
    dom.polaritySelect.addEventListener('change', () => {
      state.polarityMode = dom.polaritySelect.value;
      rebuildWorkGray(false);
      runAnalysis('full');
    });
    dom.channelSelect.addEventListener('change', () => {
      state.channel = dom.channelSelect.value;
      rebuildWorkGray(false);
      runAnalysis('full');
    });
    dom.lutSelect.addEventListener('change', () => {
      state.display.lut = dom.lutSelect.value;
      rebuildDisplayCanvas();
      renderBlotCanvas();
    });
    dom.displayContrastRange.addEventListener('input', () => {
      state.display.contrastClipPct = parseFloat(dom.displayContrastRange.value) || 0;
      rebuildDisplayCanvas();
      renderBlotCanvas();
    });
    dom.displayGammaRange.addEventListener('input', () => {
      state.display.gamma = parseFloat(dom.displayGammaRange.value) || 1;
      rebuildDisplayCanvas();
      renderBlotCanvas();
    });
    dom.btnResetDisplay.addEventListener('click', () => {
      state.display.contrastClipPct = 1;
      state.display.gamma = 1.0;
      state.display.lut = 'gray';
      dom.displayContrastRange.value = '1';
      dom.displayGammaRange.value = '1';
      dom.lutSelect.value = 'gray';
      rebuildDisplayCanvas();
      renderBlotCanvas();
    });

    // Rotation & Deskew
    dom.btnRotLeft.addEventListener('click', () => {
      state.transform.rotate90 = (state.transform.rotate90 + 3) % 4;
      rebuildWorkGray(true);
      fitZoomToViewport();
      runAnalysis('full');
    });
    dom.btnRotRight.addEventListener('click', () => {
      state.transform.rotate90 = (state.transform.rotate90 + 1) % 4;
      rebuildWorkGray(true);
      fitZoomToViewport();
      runAnalysis('full');
    });
    dom.btnAutoDeskew.addEventListener('click', () => {
      if (!state.workGray) return;
      // Estimate relative to un-deskewed image
      const prevAngle = state.transform.fineAngleDeg;
      state.transform.fineAngleDeg = 0;
      rebuildWorkGray(false);
      const est = ImageOps.estimateDeskewAngle(state.workGray, state.workW, state.workH, state.polarity, state.roi);
      state.transform.fineAngleDeg = est;
      dom.deskewRange.value = String(est);
      dom.deskewValue.textContent = `${est.toFixed(1)}°`;
      rebuildWorkGray(false);
      runAnalysis('full');
      showToast(
        Math.abs(est) < 0.1
          ? 'Blot is already horizontally aligned (0.0°)'
          : `Auto-straightened by ${est.toFixed(1)}° (was ${prevAngle.toFixed(1)}°)`
      );
    });
    dom.deskewRange.addEventListener('input', () => {
      const deg = parseFloat(dom.deskewRange.value) || 0;
      state.transform.fineAngleDeg = deg;
      dom.deskewValue.textContent = `${deg.toFixed(1)}°`;
      rebuildWorkGray(false);
      renderBlotCanvas();
    });
    dom.deskewRange.addEventListener('change', () => runAnalysis('full'));

    // Overlay Toggles & Zoom
    dom.chkShowLanes.addEventListener('change', () => {
      state.display.showLanes = dom.chkShowLanes.checked;
      renderBlotCanvas();
    });
    dom.chkShowBands.addEventListener('change', () => {
      state.display.showBands = dom.chkShowBands.checked;
      renderBlotCanvas();
    });
    dom.chkShowLabels.addEventListener('change', () => {
      state.display.showLabels = dom.chkShowLabels.checked;
      renderBlotCanvas();
    });
    dom.chkShowBgZones.addEventListener('change', () => {
      state.display.showBgZones = dom.chkShowBgZones.checked;
      renderBlotCanvas();
    });
    dom.chkShowSat.addEventListener('change', () => {
      state.display.showSat = dom.chkShowSat.checked;
      rebuildDisplayCanvas();
      renderBlotCanvas();
    });

    dom.btnZoomIn.addEventListener('click', () => {
      state.display.zoom = Math.min(3.5, Math.round((state.display.zoom + 0.15) * 20) / 20);
      dom.zoomLabel.textContent = `${Math.round(state.display.zoom * 100)}%`;
      renderBlotCanvas();
    });
    dom.btnZoomOut.addEventListener('click', () => {
      state.display.zoom = Math.max(0.25, Math.round((state.display.zoom - 0.15) * 20) / 20);
      dom.zoomLabel.textContent = `${Math.round(state.display.zoom * 100)}%`;
      renderBlotCanvas();
    });
    dom.btnZoomFit.addEventListener('click', () => {
      fitZoomToViewport();
      renderBlotCanvas();
    });

    // Canvas Mouse & Keyboard
    dom.blotCanvas.addEventListener('mousedown', onCanvasMouseDown);
    window.addEventListener('mousemove', onCanvasMouseMove);
    window.addEventListener('mouseup', onCanvasMouseUp);

    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedBandId) {
        e.preventDefault();
        deleteSelectedBand();
      } else if (e.key === 'Escape') {
        setActiveTool('select');
      }
    });

    dom.btnDeleteBand.addEventListener('click', deleteSelectedBand);
    dom.btnPropagateBand.addEventListener('click', () => {
      const b = state.bands.find((item) => item.id === state.selectedBandId);
      if (b) propagateBandAcrossLanes(b);
    });

    // Tabs (Analytics + Inspector)
    bindTabs([
      [dom.tabBtnProfile, dom.panelProfile, () => syncProfileChart()],
      [dom.tabBtnChart, dom.panelChart, () => syncQuantChart()],
    ]);
    bindTabs([
      [dom.tabBtnDetect, dom.inspectorDetect],
      [dom.tabBtnLanes, dom.inspectorLanes],
      [dom.tabBtnResults, dom.inspectorResults],
    ]);

    // Profile Navigation & Peak Clicking
    dom.profileLaneSelect.addEventListener('change', () => {
      state.selectedLaneId = dom.profileLaneSelect.value;
      renderBlotCanvas();
      syncProfileChart();
    });
    dom.btnPrevLane.addEventListener('click', () => {
      const idx = state.lanes.findIndex((l) => l.id === state.selectedLaneId);
      if (idx > 0) {
        state.selectedLaneId = state.lanes[idx - 1].id;
        renderBlotCanvas();
        syncProfileChart();
      }
    });
    dom.btnNextLane.addEventListener('click', () => {
      const idx = state.lanes.findIndex((l) => l.id === state.selectedLaneId);
      if (idx >= 0 && idx < state.lanes.length - 1) {
        state.selectedLaneId = state.lanes[idx + 1].id;
        renderBlotCanvas();
        syncProfileChart();
      }
    });
    dom.profileCanvas.addEventListener('click', (e) => {
      const rect = dom.profileCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = state.profileHitRegions.find((r) => x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2);
      if (hit) {
        state.selectedBandId = hit.bandId;
        updateSelectedBandBar();
        renderBlotCanvas();
        syncProfileChart();
        highlightSelectedRowInTable();
      }
    });

    // Quant Chart Selectors
    dom.chartRowSelect.addEventListener('change', () => {
      state.chartRowId = dom.chartRowSelect.value;
      syncQuantChart();
    });
    dom.chartMetricSelect.addEventListener('change', () => {
      state.chartMetric = dom.chartMetricSelect.value;
      syncQuantChart();
    });
    dom.chartViewSelect.addEventListener('change', () => {
      state.chartView = dom.chartViewSelect.value;
      syncQuantChart();
    });

    // Detect & Background Controls
    dom.bgMethodSelect.addEventListener('change', () => {
      state.params.bgMethod = dom.bgMethodSelect.value;
      updateBgMethodControls();
      runAnalysis('quantify-only');
    });
    dom.quantModeSelect.addEventListener('change', () => {
      state.params.quantMode = dom.quantModeSelect.value;
      runAnalysis('quantify-only');
    });
    dom.rollingBallRange.addEventListener('input', () => {
      state.params.rollingBallRadius = parseInt(dom.rollingBallRange.value, 10);
      dom.rollingBallVal.textContent = `${state.params.rollingBallRadius} px`;
      runAnalysis('quantify-only');
    });
    dom.flankMarginRange.addEventListener('input', () => {
      state.params.flankingMargin = parseInt(dom.flankMarginRange.value, 10);
      dom.flankMarginVal.textContent = `${state.params.flankingMargin} px`;
      runAnalysis('quantify-only');
    });
    dom.flankGapRange.addEventListener('input', () => {
      state.params.flankingGap = parseInt(dom.flankGapRange.value, 10);
      dom.flankGapVal.textContent = `${state.params.flankingGap} px`;
      runAnalysis('quantify-only');
    });

    dom.laneModeSelect.addEventListener('change', () => {
      state.params.laneCountMode = dom.laneModeSelect.value;
      dom.manualLaneCountInput.disabled = state.params.laneCountMode !== 'manual';
      if (state.params.laneCountMode === 'manual') {
        state.params.manualLaneCount = Math.max(1, parseInt(dom.manualLaneCountInput.value, 10) || 8);
      }
      runAnalysis('full');
    });
    dom.manualLaneCountInput.addEventListener('change', () => {
      state.params.manualLaneCount = Math.max(1, Math.min(32, parseInt(dom.manualLaneCountInput.value, 10) || 8));
      if (state.params.laneCountMode === 'manual') runAnalysis('full');
    });
    dom.laneWidthRange.addEventListener('input', () => {
      const pct = parseInt(dom.laneWidthRange.value, 10);
      state.params.laneWidthRatio = pct / 100;
      dom.laneWidthVal.textContent = `${pct}%`;
    });
    dom.laneWidthRange.addEventListener('change', () => runAnalysis('full'));

    dom.snrRange.addEventListener('input', () => {
      state.params.snrThreshold = parseFloat(dom.snrRange.value);
      dom.snrVal.textContent = `${state.params.snrThreshold.toFixed(1)} σ`;
    });
    dom.snrRange.addEventListener('change', () => runAnalysis('bands-only'));

    dom.smoothRange.addEventListener('input', () => {
      state.params.smoothSigma = parseFloat(dom.smoothRange.value);
      dom.smoothVal.textContent = `${state.params.smoothSigma.toFixed(1)} px`;
    });
    dom.smoothRange.addEventListener('change', () => runAnalysis('bands-only'));

    dom.minSepRange.addEventListener('input', () => {
      state.params.minBandSeparation = parseInt(dom.minSepRange.value, 10);
      dom.minSepVal.textContent = `${state.params.minBandSeparation} px`;
    });
    dom.minSepRange.addEventListener('change', () => runAnalysis('bands-only'));

    dom.minHeightRange.addEventListener('input', () => {
      state.params.minBandHeight = parseInt(dom.minHeightRange.value, 10);
      dom.minHeightVal.textContent = `${state.params.minBandHeight} px`;
    });
    dom.minHeightRange.addEventListener('change', () => runAnalysis('bands-only'));

    dom.btnRedetectAll.addEventListener('click', () => {
      runAnalysis('full');
      showToast(`Re-detected ${state.lanes.length} lanes & ${state.bands.length} bands`);
    });
    dom.btnRedetectBands.addEventListener('click', () => {
      runAnalysis('bands-only');
      showToast(`Re-detected ${state.bands.length} bands across existing lanes`);
    });
    dom.btnResetRoi.addEventListener('click', () => {
      rebuildWorkGray(true);
      runAnalysis('full');
      showToast('Reset Crop ROI to full blot');
    });

    // Normalization Controls
    dom.normModeSelect.addEventListener('change', () => {
      state.normConfig.mode = dom.normModeSelect.value;
      runAnalysis('quantify-only');
    });
    dom.loadingRowSelect.addEventListener('change', () => {
      state.normConfig.loadingRowId = dom.loadingRowSelect.value || null;
      runAnalysis('quantify-only');
    });
    dom.refTypeSelect.addEventListener('change', () => {
      state.normConfig.referenceType = dom.refTypeSelect.value;
      if (state.normConfig.referenceType === 'lane') {
        const first = state.lanes.find((l) => !l.isLadder && !l.excluded);
        state.normConfig.referenceLaneId = first ? first.id : null;
      }
      runAnalysis('quantify-only');
    });
    dom.refTargetSelect.addEventListener('change', () => {
      if (state.normConfig.referenceType === 'lane') {
        state.normConfig.referenceLaneId = dom.refTargetSelect.value;
      } else {
        state.normConfig.referenceGroup = dom.refTargetSelect.value;
      }
      runAnalysis('quantify-only');
    });

    // Target Row Editor (delegated)
    dom.rowEditorList.addEventListener('change', (e) => {
      if (e.target.classList.contains('row-name-input')) {
        const r = state.rows.find((item) => item.id === e.target.dataset.rowId);
        if (r) {
          r.name = e.target.value.trim() || r.name;
          runAnalysis('quantify-only');
        }
      }
    });
    dom.rowEditorList.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-fill-row');
      if (!btn) return;
      const rowId = btn.dataset.rowId;
      const sampleBand = state.bands.find((b) => b.rowId === rowId);
      if (sampleBand) propagateBandAcrossLanes(sampleBand);
    });

    // Lane Editor (delegated)
    dom.laneEditorBody.addEventListener('change', (e) => {
      const laneId = e.target.dataset.laneId;
      const lane = state.lanes.find((l) => l.id === laneId);
      if (!lane) return;

      if (e.target.classList.contains('lane-name-edit')) {
        lane.name = e.target.value.trim() || lane.name;
        runAnalysis('quantify-only');
      } else if (e.target.classList.contains('lane-group-edit')) {
        lane.group = e.target.value.trim() || 'Sample';
        runAnalysis('quantify-only');
      } else if (e.target.classList.contains('lane-ladder-chk')) {
        lane.isLadder = e.target.checked;
        // Re-group bands so ladder bands separate cleanly from target rows
        state.rows = BlotEngine.groupBandsIntoRows(state.bands, state.lanes, state.roi, state.params);
        runAnalysis('quantify-only');
      } else if (e.target.classList.contains('lane-excl-chk')) {
        lane.excluded = e.target.checked;
        runAnalysis('quantify-only');
      }
    });
    dom.laneEditorBody.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-del-lane');
      if (!btn) return;
      const laneId = btn.dataset.laneId;
      state.lanes = state.lanes.filter((l) => l.id !== laneId).map((l, idx) => Object.assign({}, l, { index: idx }));
      state.bands = state.bands.filter((b) => b.laneId !== laneId);
      runAnalysis('quantify-only');
    });

    dom.btnAddLane.addEventListener('click', () => {
      if (!state.roi) return;
      const w = state.lanes.length ? state.lanes[0].x2 - state.lanes[0].x1 : Math.round(state.roi.w / 8);
      const last = state.lanes[state.lanes.length - 1];
      const x1 = last ? Math.min(state.roi.x + state.roi.w - w, last.x2 + 6) : state.roi.x + 10;
      const x2 = Math.min(state.roi.x + state.roi.w, x1 + Math.max(12, w));
      const idx = state.lanes.length;
      state.lanes.push({
        id: `lane-${Date.now().toString(36).slice(-4)}`,
        index: idx,
        name: `Lane ${idx + 1}`,
        group: 'Sample',
        isLadder: false,
        excluded: false,
        x1,
        x2,
        centerX: 0.5 * (x1 + x2),
      });
      runAnalysis('bands-only');
    });

    // MW Ladder Calibration
    dom.ladderPresetSelect.addEventListener('change', () => {
      const key = dom.ladderPresetSelect.value;
      state.ladderPreset = key;
      const preset = BlotEngine.LADDER_PRESETS[key];
      if (preset) {
        state.ladderKdaText = preset.kda.join(', ');
        dom.ladderKdaInput.value = state.ladderKdaText;
        runAnalysis('quantify-only');
      }
    });
    dom.ladderKdaInput.addEventListener('change', () => {
      state.ladderKdaText = dom.ladderKdaInput.value;
      runAnalysis('quantify-only');
    });

    // Results Table Filter & Click-to-Select Band
    dom.resultsRowFilter.addEventListener('change', () => {
      state.resultsRowFilter = dom.resultsRowFilter.value;
      syncResultsTables();
    });
    dom.resultsTableBody.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-band-id]');
      if (!tr) return;
      const band = state.bands.find((b) => b.id === tr.dataset.bandId);
      if (!band) return;
      state.selectedBandId = band.id;
      state.selectedLaneId = band.laneId;
      updateSelectedBandBar();
      renderBlotCanvas();
      syncProfileChart();
      highlightSelectedRowInTable();
    });

    // Resize charts smoothly on window resize
    window.addEventListener('resize', () => {
      syncProfileChart();
      syncQuantChart();
    });
  }

  /* -------------------- Initialization -------------------- */

  function cacheDom() {
    const ids = [
      'fileInput',
      'btnUpload',
      'demoSelect',
      'btnLoadDemo',
      'btnAutoDetect',
      'btnExportXlsx',
      'btnExportCsv',
      'btnExportPng',
      'btnPrint',
      'btnSaveSession',
      'sessionFileInput',
      'btnLoadSession',
      'toolSelect',
      'toolAddBand',
      'toolCropRoi',
      'toolBgRoi',
      'polaritySelect',
      'channelSelect',
      'lutSelect',
      'displayContrastRange',
      'displayGammaRange',
      'btnResetDisplay',
      'btnRotLeft',
      'btnRotRight',
      'btnAutoDeskew',
      'deskewRange',
      'deskewValue',
      'chkShowLanes',
      'chkShowBands',
      'chkShowLabels',
      'chkShowBgZones',
      'chkShowSat',
      'btnZoomOut',
      'btnZoomFit',
      'btnZoomIn',
      'zoomLabel',
      'canvasViewport',
      'blotCanvas',
      'dropOverlay',
      'statusFileMeta',
      'statusCursor',
      'selectedBandBar',
      'selectedBandSummary',
      'btnPropagateBand',
      'btnDeleteBand',
      'tabBtnProfile',
      'tabBtnChart',
      'profileInfoBadge',
      'panelProfile',
      'panelChart',
      'btnPrevLane',
      'profileLaneSelect',
      'btnNextLane',
      'profileCanvas',
      'chartRowSelect',
      'chartMetricSelect',
      'chartViewSelect',
      'btnExportChartPng',
      'quantChartCanvas',
      'tabBtnDetect',
      'tabBtnLanes',
      'tabBtnResults',
      'inspectorDetect',
      'inspectorLanes',
      'inspectorResults',
      'bgMethodSelect',
      'bgMethodHint',
      'rollingBallControls',
      'rollingBallRange',
      'rollingBallVal',
      'flankingControls',
      'flankMarginRange',
      'flankMarginVal',
      'flankGapRange',
      'flankGapVal',
      'quantModeSelect',
      'laneModeSelect',
      'manualLaneCountInput',
      'laneWidthRange',
      'laneWidthVal',
      'snrRange',
      'snrVal',
      'smoothRange',
      'smoothVal',
      'minSepRange',
      'minSepVal',
      'minHeightRange',
      'minHeightVal',
      'btnRedetectAll',
      'btnRedetectBands',
      'btnResetRoi',
      'normModeSelect',
      'loadingRowField',
      'loadingRowSelect',
      'refTypeSelect',
      'refTargetSelect',
      'rowEditorList',
      'btnAddLane',
      'laneEditorBody',
      'ladderPresetSelect',
      'ladderKdaInput',
      'ladderFitStatus',
      'kpiLanes',
      'kpiBands',
      'kpiSaturated',
      'kpiBgMethod',
      'resultsRowFilter',
      'resultsTableBody',
      'groupStatsTableBody',
      'toast',
    ];
    for (const id of ids) {
      dom[id] = $(id);
    }
  }

  function init() {
    cacheDom();
    bindEvents();
    loadDemo('chemidoc-dose-response');
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
