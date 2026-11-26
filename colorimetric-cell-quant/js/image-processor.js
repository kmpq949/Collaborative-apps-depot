/**
 * ChromaQuant — Whole-Cell Colorimetric Brightfield Image Processor
 *
 * Designed for Thermo Fisher EVOS M7000 96-well brightfield colorimetric imaging
 * (primary default: Picrosirius Red collagen staining; also supports Oil Red O,
 * Crystal Violet/SRB, Alizarin Red S, Alcian Blue, and universal grayscale brightfield).
 *
 * Pipeline per well:
 *  1. Optional downscale to working resolution (fast interactive QC across 96 wells)
 *  2. Well ROI detection (auto circular well interior, full FOV, or manual circle)
 *  3. Local brightfield illumination / background surface estimation I0(x, y)
 *     (corrects EVOS shading/vignetting while protecting confluent stained regions)
 *  4. Beer-Lambert Optical Density (OD) or linear background-subtracted Intensity (AU)
 *     with stain-specific chromogen deconvolution (suppressing neutral gray shadows/bubbles)
 *  5. Whole-cell segmentation (Otsu / Triangle / Manual threshold + morphological cleanup)
 *  6. Whole-cell quantification: Mean Intensity, Integrated Intensity (IntDen),
 *     Whole-Cell Area (px & %), Well-Wide Mean, and automated QC artifact flags.
 */
(function (root) {
  'use strict';

  const STAIN_PRESETS = {
    'sirius-red-deconv': {
      id: 'sirius-red-deconv',
      name: 'Sirius Red (Color Deconvolution — Collagen)',
      shortName: 'Sirius Red (Deconv)',
      description: 'Isolates crimson-pink Picrosirius Red absorbance (~540 nm) while suppressing neutral gray bubbles and well-rim shadows.',
      // Projects RGB optical density onto Sirius Red chromogen vector
      weights: { r: -1.05, g: 1.08, b: 0.22 },
      auWeights: { r: -0.75, g: 1.05, b: 0.25 },
      defaultFloorOD: 0.018,
      defaultFloorAU: 4.5,
      overlayColor: [190, 18, 60], // Sirius crimson
    },
    'sirius-red-green': {
      id: 'sirius-red-green',
      name: 'Sirius Red (Green-Channel 540 nm OD)',
      shortName: 'Sirius Red (Green)',
      description: 'Classic single green-channel optical density (-log10(G / G0)) for Picrosirius Red staining.',
      weights: { r: 0.0, g: 1.0, b: 0.0 },
      auWeights: { r: 0.0, g: 1.0, b: 0.0 },
      defaultFloorOD: 0.018,
      defaultFloorAU: 4.5,
      overlayColor: [190, 18, 60],
    },
    'oil-red-o': {
      id: 'oil-red-o',
      name: 'Oil Red O (Lipid Droplets)',
      shortName: 'Oil Red O',
      description: 'Red-orange chromogen absorbance optimized for intracellular neutral lipid quantification.',
      weights: { r: -0.95, g: 0.85, b: 0.42 },
      auWeights: { r: -0.7, g: 0.82, b: 0.42 },
      defaultFloorOD: 0.025,
      defaultFloorAU: 6.0,
      overlayColor: [217, 70, 23],
    },
    'crystal-violet': {
      id: 'crystal-violet',
      name: 'Crystal Violet / SRB (Cell Biomass)',
      shortName: 'Crystal Violet',
      description: 'Purple-magenta stain absorbance for whole-cell proliferation, cytotoxicity, and biomass assays.',
      weights: { r: 0.22, g: 0.98, b: -0.45 },
      auWeights: { r: 0.2, g: 0.95, b: -0.35 },
      defaultFloorOD: 0.022,
      defaultFloorAU: 5.5,
      overlayColor: [126, 34, 206],
    },
    'alizarin-red': {
      id: 'alizarin-red',
      name: 'Alizarin Red S (Calcification)',
      shortName: 'Alizarin Red S',
      description: 'Orange-red calcium deposit quantification in osteogenic differentiation assays.',
      weights: { r: -0.88, g: 0.72, b: 0.56 },
      auWeights: { r: -0.65, g: 0.7, b: 0.52 },
      defaultFloorOD: 0.028,
      defaultFloorAU: 7.0,
      overlayColor: [180, 83, 9],
    },
    'alcian-blue': {
      id: 'alcian-blue',
      name: 'Alcian Blue (Glycosaminoglycans)',
      shortName: 'Alcian Blue',
      description: 'Cyan-blue proteoglycan stain isolation via red-channel absorption minus blue transmittance.',
      weights: { r: 1.05, g: 0.18, b: -0.92 },
      auWeights: { r: 1.0, g: 0.2, b: -0.72 },
      defaultFloorOD: 0.025,
      defaultFloorAU: 6.0,
      overlayColor: [2, 132, 199],
    },
    'brightfield-od': {
      id: 'brightfield-od',
      name: 'Universal Grayscale Brightfield OD',
      shortName: 'Grayscale OD',
      description: 'Luminance optical density for monochrome EVOS M7000 captures or neutral chromogens.',
      weights: { r: 0.299, g: 0.587, b: 0.114 },
      auWeights: { r: 0.299, g: 0.587, b: 0.114 },
      defaultFloorOD: 0.022,
      defaultFloorAU: 5.5,
      overlayColor: [15, 118, 110],
    },
  };

  const DEFAULT_PARAMS = {
    stainPreset: 'sirius-red-deconv',
    signalScale: 'od', // 'od' (Beer-Lambert Optical Density) or 'au' (0-255 background-subtracted AU)
    backgroundMode: 'local-surface', // 'local-surface' | 'flat-well' | 'fixed-white'
    roiMode: 'auto-circle', // 'auto-circle' (auto circular well OR full-FOV if no well wall) | 'full-fov' | 'manual-circle'
    roiMarginPct: 4, // inward trim (%) from detected well rim or FOV border
    manualCxFrac: 0.5,
    manualCyFrac: 0.5,
    manualRadiusFrac: 0.42,
    thresholdMethod: 'auto-otsu', // 'auto-otsu' | 'auto-triangle' | 'manual'
    thresholdSensitivity: 1.0, // multiplier on auto threshold (0.4 .. 2.2)
    manualThreshold: 0.02, // used when thresholdMethod === 'manual'
    minCellAreaPx: 12, // minimum connected region area in working pixels
    morphCleanup: true, // remove 1-px noise, close tiny gaps, fill pale nuclear holes
    maxWorkingSize: 360, // crisp working resolution for 4:3 EVOS M7000 images (360x270)
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  /**
   * Bilinearly downscales RGBA pixel data if width or height exceeds maxSize.
   */
  function downscaleRGBA(rgba, width, height, maxSize) {
    if (!maxSize || (width <= maxSize && height <= maxSize)) {
      return { rgba, width, height, scale: 1 };
    }
    const scale = maxSize / Math.max(width, height);
    const dstW = Math.max(16, Math.round(width * scale));
    const dstH = Math.max(16, Math.round(height * scale));
    const dst = new Uint8ClampedArray(dstW * dstH * 4);

    const xRatio = width / dstW;
    const yRatio = height / dstH;

    for (let y = 0; y < dstH; y++) {
      const srcY = (y + 0.5) * yRatio - 0.5;
      const y0 = clamp(Math.floor(srcY), 0, height - 1);
      const y1 = clamp(y0 + 1, 0, height - 1);
      const fy = clamp(srcY - y0, 0, 1);

      for (let x = 0; x < dstW; x++) {
        const srcX = (x + 0.5) * xRatio - 0.5;
        const x0 = clamp(Math.floor(srcX), 0, width - 1);
        const x1 = clamp(x0 + 1, 0, width - 1);
        const fx = clamp(srcX - x0, 0, 1);

        const i00 = (y0 * width + x0) * 4;
        const i10 = (y0 * width + x1) * 4;
        const i01 = (y1 * width + x0) * 4;
        const i11 = (y1 * width + x1) * 4;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const o = (y * dstW + x) * 4;
        dst[o] = Math.round(rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11);
        dst[o + 1] = Math.round(rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11);
        dst[o + 2] = Math.round(rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11);
        dst[o + 3] = 255;
      }
    }

    return { rgba: dst, width: dstW, height: dstH, scale };
  }

  /**
   * Detects whether an RGBA buffer is effectively monochrome (single-channel grayscale).
   */
  function isMonochromeImage(rgba, width, height) {
    const total = width * height;
    const step = Math.max(1, Math.floor(total / 1200));
    let diffSum = 0;
    let count = 0;
    for (let i = 0; i < total; i += step) {
      const o = i * 4;
      diffSum += Math.abs(rgba[o] - rgba[o + 1]) + Math.abs(rgba[o + 1] - rgba[o + 2]);
      count++;
    }
    return count > 0 && diffSum / count < 2.0;
  }

  /**
   * Computes a percentile from an array of numbers (0..100).
   */
  function percentile(values, p) {
    if (!values || values.length === 0) return 0;
    const sorted = Float32Array.from(values).sort();
    const idx = clamp((p / 100) * (sorted.length - 1), 0, sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  /**
   * Detects circular brightfield well ROI or full-FOV ROI.
   * Returns { type: 'circle'|'rect', cx, cy, radius, x0, y0, x1, y1, detectedRim: boolean }.
   */
  function detectWellROI(rgba, width, height, params) {
    const mode = params.roiMode || 'auto-circle';
    const marginFrac = clamp((params.roiMarginPct ?? 8) / 100, 0, 0.35);

    if (mode === 'full-fov') {
      const padX = Math.round(width * Math.min(marginFrac * 0.5, 0.1));
      const padY = Math.round(height * Math.min(marginFrac * 0.5, 0.1));
      return {
        type: 'rect',
        cx: width / 2,
        cy: height / 2,
        radius: Math.min(width, height) * 0.5,
        x0: padX,
        y0: padY,
        x1: width - 1 - padX,
        y1: height - 1 - padY,
        detectedRim: false,
      };
    }

    if (mode === 'manual-circle') {
      const minDim = Math.min(width, height);
      return {
        type: 'circle',
        cx: clamp(params.manualCxFrac ?? 0.5, 0.1, 0.9) * width,
        cy: clamp(params.manualCyFrac ?? 0.5, 0.1, 0.9) * height,
        radius: clamp(params.manualRadiusFrac ?? 0.42, 0.08, 0.5) * minDim,
        detectedRim: false,
      };
    }

    // Auto-circle mode: check if corners are significantly darker than center (well wall / circular aperture)
    const lum = (x, y) => {
      const o = (y * width + x) * 4;
      return 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
    };

    const patch = Math.max(4, Math.floor(Math.min(width, height) * 0.08));
    let cornerSum = 0;
    let cornerN = 0;
    const corners = [
      [0, 0],
      [width - patch, 0],
      [0, height - patch],
      [width - patch, height - patch],
    ];
    for (const [cx0, cy0] of corners) {
      for (let y = cy0; y < cy0 + patch; y += 2) {
        for (let x = cx0; x < cx0 + patch; x += 2) {
          cornerSum += lum(x, y);
          cornerN++;
        }
      }
    }
    const cornerMean = cornerN ? cornerSum / cornerN : 200;

    // Sample bright center region (top 75th percentile to ignore stained cells in center)
    const centerVals = [];
    const cStartX = Math.floor(width * 0.25);
    const cEndX = Math.floor(width * 0.75);
    const cStartY = Math.floor(height * 0.25);
    const cEndY = Math.floor(height * 0.75);
    const step = Math.max(1, Math.floor(Math.min(width, height) / 40));
    for (let y = cStartY; y < cEndY; y += step) {
      for (let x = cStartX; x < cEndX; x += step) {
        centerVals.push(lum(x, y));
      }
    }
    const centerBright = percentile(centerVals, 85);

    // If corners are noticeably darker than the bright center, find the bright circular well interior
    if (centerBright - cornerMean > 32) {
      const thresh = cornerMean + (centerBright - cornerMean) * 0.42;
      let sumX = 0;
      let sumY = 0;
      let count = 0;
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          if (lum(x, y) >= thresh) {
            sumX += x;
            sumY += y;
            count++;
          }
        }
      }
      if (count > width * height * 0.04) {
        const cx = sumX / count;
        const cy = sumY / count;
        // Estimate outer bright well radius via radial distance 92nd percentile of bright pixels
        const areaEquivRadius = Math.sqrt((count * 4) / Math.PI);
        const maxPossible = Math.min(cx, cy, width - cx, height - cy);
        const rawRadius = Math.min(areaEquivRadius, maxPossible * 1.04);
        const radius = Math.max(12, rawRadius * (1 - marginFrac));
        return {
          type: 'circle',
          cx,
          cy,
          radius,
          detectedRim: true,
        };
      }
    }

    // No dark well border detected (e.g., EVOS M7000 10x/20x 4:3 brightfield interior FOV)
    // Use Full FOV rectangle with gentle border trim so cells near edges are preserved!
    const padX = Math.round(width * Math.min(marginFrac * 0.4, 0.08));
    const padY = Math.round(height * Math.min(marginFrac * 0.4, 0.08));
    return {
      type: 'rect',
      cx: width / 2,
      cy: height / 2,
      radius: Math.min(width, height) * 0.5,
      x0: padX,
      y0: padY,
      x1: width - 1 - padX,
      y1: height - 1 - padY,
      detectedRim: false,
    };
  }

  /**
   * Builds a binary Uint8Array mask of ROI pixels and returns { mask, count }.
   */
  function buildRoiMask(width, height, roi) {
    const mask = new Uint8Array(width * height);
    let count = 0;

    if (roi.type === 'rect') {
      const x0 = clamp(Math.floor(roi.x0), 0, width - 1);
      const y0 = clamp(Math.floor(roi.y0), 0, height - 1);
      const x1 = clamp(Math.floor(roi.x1), 0, width - 1);
      const y1 = clamp(Math.floor(roi.y1), 0, height - 1);
      for (let y = y0; y <= y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x <= x1; x++) {
          mask[rowOff + x] = 1;
          count++;
        }
      }
    } else {
      const r2 = roi.radius * roi.radius;
      const cx = roi.cx;
      const cy = roi.cy;
      for (let y = 0; y < height; y++) {
        const dy = y - cy;
        const dy2 = dy * dy;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const dx = x - cx;
          if (dx * dx + dy2 <= r2) {
            mask[rowOff + x] = 1;
            count++;
          }
        }
      }
    }

    return { mask, count };
  }

  /**
   * Estimates smooth per-pixel brightfield illumination background I0(x, y) in R, G, B.
   * Uses a coarse 6x6 grid of high-percentile bright pixels inside the ROI, protected against
   * confluent staining drop-off by clamping each cell to >= 88% of global 94th percentile.
   */
  function estimateBackgroundSurface(rgba, width, height, roiMask, mode) {
    const total = width * height;
    const rVals = [];
    const gVals = [];
    const bVals = [];
    const step = Math.max(1, Math.floor(total / 6000));

    for (let i = 0; i < total; i += step) {
      if (!roiMask[i]) continue;
      const o = i * 4;
      rVals.push(rgba[o]);
      gVals.push(rgba[o + 1]);
      bVals.push(rgba[o + 2]);
    }

    const globalR = Math.max(40, percentile(rVals, 94) || 235);
    const globalG = Math.max(40, percentile(gVals, 94) || 235);
    const globalB = Math.max(40, percentile(bVals, 94) || 235);

    const bgR = new Float32Array(total);
    const bgG = new Float32Array(total);
    const bgB = new Float32Array(total);

    if (mode === 'fixed-white') {
      bgR.fill(245);
      bgG.fill(245);
      bgB.fill(245);
      return {
        bgR,
        bgG,
        bgB,
        summary: { r: 245, g: 245, b: 245, lum: 245 },
      };
    }

    if (mode === 'flat-well') {
      bgR.fill(globalR);
      bgG.fill(globalG);
      bgB.fill(globalB);
      return {
        bgR,
        bgG,
        bgB,
        summary: {
          r: globalR,
          g: globalG,
          b: globalB,
          lum: 0.299 * globalR + 0.587 * globalG + 0.114 * globalB,
        },
      };
    }

    // Local 6x6 shading grid
    const gridN = 6;
    const gridR = new Float32Array(gridN * gridN);
    const gridG = new Float32Array(gridN * gridN);
    const gridB = new Float32Array(gridN * gridN);

    const minAllowedR = globalR * 0.88;
    const minAllowedG = globalG * 0.88;
    const minAllowedB = globalB * 0.88;

    for (let gy = 0; gy < gridN; gy++) {
      const y0 = Math.floor((gy * height) / gridN);
      const y1 = Math.floor(((gy + 1) * height) / gridN);
      for (let gx = 0; gx < gridN; gx++) {
        const x0 = Math.floor((gx * width) / gridN);
        const x1 = Math.floor(((gx + 1) * width) / gridN);
        const cellR = [];
        const cellG = [];
        const cellB = [];
        for (let y = y0; y < y1; y += 2) {
          const rowOff = y * width;
          for (let x = x0; x < x1; x += 2) {
            const idx = rowOff + x;
            if (!roiMask[idx]) continue;
            const o = idx * 4;
            cellR.push(rgba[o]);
            cellG.push(rgba[o + 1]);
            cellB.push(rgba[o + 2]);
          }
        }
        const gi = gy * gridN + gx;
        if (cellR.length >= 8) {
          gridR[gi] = Math.max(minAllowedR, percentile(cellR, 90));
          gridG[gi] = Math.max(minAllowedG, percentile(cellG, 90));
          gridB[gi] = Math.max(minAllowedB, percentile(cellB, 90));
        } else {
          gridR[gi] = globalR;
          gridG[gi] = globalG;
          gridB[gi] = globalB;
        }
      }
    }

    // Light 3x3 smoothing pass on the coarse grid so illumination transitions are silky smooth
    const smR = new Float32Array(gridN * gridN);
    const smG = new Float32Array(gridN * gridN);
    const smB = new Float32Array(gridN * gridN);
    for (let gy = 0; gy < gridN; gy++) {
      for (let gx = 0; gx < gridN; gx++) {
        let sR = 0;
        let sG = 0;
        let sB = 0;
        let wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = gy + dy;
          if (ny < 0 || ny >= gridN) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= gridN) continue;
            const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            const ni = ny * gridN + nx;
            sR += gridR[ni] * w;
            sG += gridG[ni] * w;
            sB += gridB[ni] * w;
            wSum += w;
          }
        }
        const gi = gy * gridN + gx;
        smR[gi] = sR / wSum;
        smG[gi] = sG / wSum;
        smB[gi] = sB / wSum;
      }
    }

    // Bilinearly interpolate coarse grid to every pixel
    for (let y = 0; y < height; y++) {
      const fy = ((y + 0.5) / height) * gridN - 0.5;
      const gy0 = clamp(Math.floor(fy), 0, gridN - 1);
      const gy1 = clamp(gy0 + 1, 0, gridN - 1);
      const ty = clamp(fy - gy0, 0, 1);
      const rowOff = y * width;

      for (let x = 0; x < width; x++) {
        const fx = ((x + 0.5) / width) * gridN - 0.5;
        const gx0 = clamp(Math.floor(fx), 0, gridN - 1);
        const gx1 = clamp(gx0 + 1, 0, gridN - 1);
        const tx = clamp(fx - gx0, 0, 1);

        const i00 = gy0 * gridN + gx0;
        const i10 = gy0 * gridN + gx1;
        const i01 = gy1 * gridN + gx0;
        const i11 = gy1 * gridN + gx1;

        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;

        const idx = rowOff + x;
        bgR[idx] = smR[i00] * w00 + smR[i10] * w10 + smR[i01] * w01 + smR[i11] * w11;
        bgG[idx] = smG[i00] * w00 + smG[i10] * w10 + smG[i01] * w01 + smG[i11] * w11;
        bgB[idx] = smB[i00] * w00 + smB[i10] * w10 + smB[i01] * w01 + smB[i11] * w11;
      }
    }

    return {
      bgR,
      bgG,
      bgB,
      summary: {
        r: globalR,
        g: globalG,
        b: globalB,
        lum: 0.299 * globalR + 0.587 * globalG + 0.114 * globalB,
      },
    };
  }

  /**
   * Computes Otsu threshold over ROI signal values using a 256-bin histogram.
   */
  function computeOtsuThreshold(signal, roiMask, maxVal) {
    if (maxVal <= 1e-6) return 0;
    const bins = 256;
    const hist = new Uint32Array(bins);
    let total = 0;
    const scale = (bins - 1) / maxVal;

    for (let i = 0; i < signal.length; i++) {
      if (!roiMask[i]) continue;
      const b = clamp(Math.floor(signal[i] * scale), 0, bins - 1);
      hist[b]++;
      total++;
    }
    if (total === 0) return 0;

    let sumAll = 0;
    for (let i = 0; i < bins; i++) sumAll += i * hist[i];

    let sumBg = 0;
    let wBg = 0;
    let bestVar = -1;
    let bestBin = 0;

    for (let t = 0; t < bins; t++) {
      wBg += hist[t];
      if (wBg === 0) continue;
      const wFg = total - wBg;
      if (wFg === 0) break;
      sumBg += t * hist[t];
      const mBg = sumBg / wBg;
      const mFg = (sumAll - sumBg) / wFg;
      const diff = mBg - mFg;
      const between = wBg * wFg * diff * diff;
      if (between > bestVar) {
        bestVar = between;
        bestBin = t;
      }
    }

    return (bestBin / (bins - 1)) * maxVal;
  }

  /**
   * Computes Triangle (Zack) threshold — effective for sparse stained cells on clean background.
   */
  function computeTriangleThreshold(signal, roiMask, maxVal) {
    if (maxVal <= 1e-6) return 0;
    const bins = 256;
    const hist = new Uint32Array(bins);
    const scale = (bins - 1) / maxVal;
    for (let i = 0; i < signal.length; i++) {
      if (!roiMask[i]) continue;
      const b = clamp(Math.floor(signal[i] * scale), 0, bins - 1);
      hist[b]++;
    }

    let peakBin = 0;
    let peakVal = 0;
    let lastNonZero = 0;
    for (let i = 0; i < bins; i++) {
      if (hist[i] > peakVal) {
        peakVal = hist[i];
        peakBin = i;
      }
      if (hist[i] > 0) lastNonZero = i;
    }

    if (lastNonZero <= peakBin + 1) return (peakBin / (bins - 1)) * maxVal;

    // Distance from line connecting (peakBin, peakVal) to (lastNonZero, 0)
    const x1 = peakBin;
    const y1 = peakVal;
    const x2 = lastNonZero;
    const y2 = 0;
    const denom = Math.hypot(x2 - x1, y2 - y1) || 1;

    let bestDist = -1;
    let bestBin = peakBin;
    for (let b = peakBin; b <= lastNonZero; b++) {
      const dist = Math.abs((y2 - y1) * b - (x2 - x1) * hist[b] + x2 * y1 - y2 * x1) / denom;
      if (dist > bestDist) {
        bestDist = dist;
        bestBin = b;
      }
    }

    return (bestBin / (bins - 1)) * maxVal;
  }

  /**
   * 3x3 binary morphological opening (erode -> dilate) then mild closing (dilate -> erode)
   * constrained within roiMask.
   */
  function morphOpenClose(mask, roiMask, width, height) {
    const total = width * height;
    const tmp = new Uint8Array(total);
    const out = new Uint8Array(total);

    // Erode (keep pixel if >= 5 of 9 neighbors are on — gentle opening that preserves thin fibers)
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        if (!mask[i]) continue;
        const n =
          mask[i - width - 1] +
          mask[i - width] +
          mask[i - width + 1] +
          mask[i - 1] +
          mask[i] +
          mask[i + 1] +
          mask[i + width - 1] +
          mask[i + width] +
          mask[i + width + 1];
        if (n >= 4) tmp[i] = 1;
      }
    }

    // Dilate back & fill 1-pixel pinholes inside cell cytoplasm
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        if (!roiMask[i]) continue;
        if (tmp[i]) {
          out[i] = 1;
          continue;
        }
        const n = tmp[i - width] + tmp[i - 1] + tmp[i + 1] + tmp[i + width];
        if (n >= 3) out[i] = 1;
      }
    }

    return out;
  }

  /**
   * Filters out connected components smaller than minAreaPx using iterative flood fill.
   */
  function filterSmallComponents(mask, width, height, minAreaPx) {
    if (!minAreaPx || minAreaPx <= 1) return mask;
    const total = width * height;
    const visited = new Uint8Array(total);
    const out = new Uint8Array(total);
    const queue = new Int32Array(total);
    const comp = [];

    for (let i = 0; i < total; i++) {
      if (!mask[i] || visited[i]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      visited[i] = 1;
      comp.length = 0;

      while (head < tail) {
        const cur = queue[head++];
        comp.push(cur);
        const x = cur % width;
        const y = (cur - x) / width;

        if (x > 0 && mask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (x + 1 < width && mask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (y > 0 && mask[cur - width] && !visited[cur - width]) {
          visited[cur - width] = 1;
          queue[tail++] = cur - width;
        }
        if (y + 1 < height && mask[cur + width] && !visited[cur + width]) {
          visited[cur + width] = 1;
          queue[tail++] = cur + width;
        }
      }

      if (comp.length >= minAreaPx) {
        for (let k = 0; k < comp.length; k++) {
          out[comp[k]] = 1;
        }
      }
    }

    return out;
  }

  /**
   * Fills small enclosed background holes inside segmented whole cells (such as pale unstained nuclei)
   * up to maxHolePx while leaving large extracellular background regions untouched.
   */
  function fillSmallHoles(mask, roiMask, width, height, maxHolePx) {
    const total = width * height;
    const visited = new Uint8Array(total);
    const out = new Uint8Array(mask);
    const queue = new Int32Array(total);
    const comp = [];

    for (let i = 0; i < total; i++) {
      if (mask[i] || !roiMask[i] || visited[i]) continue;
      let head = 0;
      let tail = 0;
      let touchesBorder = false;
      queue[tail++] = i;
      visited[i] = 1;
      comp.length = 0;

      while (head < tail) {
        const cur = queue[head++];
        comp.push(cur);
        const x = cur % width;
        const y = (cur - x) / width;

        if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
          touchesBorder = true;
        }

        const neighbors = [cur - 1, cur + 1, cur - width, cur + width];
        for (let k = 0; k < 4; k++) {
          const nb = neighbors[k];
          if (nb < 0 || nb >= total) continue;
          if ((k === 0 && x === 0) || (k === 1 && x === width - 1)) continue;
          if (!roiMask[nb]) {
            touchesBorder = true;
            continue;
          }
          if (!mask[nb] && !visited[nb]) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }

      if (!touchesBorder && comp.length <= maxHolePx) {
        for (let k = 0; k < comp.length; k++) {
          out[comp[k]] = 1;
        }
      }
    }

    return out;
  }

  /**
   * Main entry point: analyzes a single well brightfield image (RGBA Uint8ClampedArray).
   *
   * @param {Object} imageInput { rgba: Uint8ClampedArray|Uint8Array, width: number, height: number }
   * @param {Object} userParams Analysis configuration overrides
   * @returns {Object} Whole-cell metrics, QC flags, ROI, and overlay buffers
   */
  function analyzeWellImage(imageInput, userParams) {
    const params = { ...DEFAULT_PARAMS, ...(userParams || {}) };
    const { rgba, width, height, scale } = downscaleRGBA(
      imageInput.rgba,
      imageInput.width,
      imageInput.height,
      params.maxWorkingSize
    );

    const monochrome = isMonochromeImage(rgba, width, height);
    const requestedPreset = STAIN_PRESETS[params.stainPreset] || STAIN_PRESETS['sirius-red-deconv'];
    const effectivePreset = monochrome ? STAIN_PRESETS['brightfield-od'] : requestedPreset;

    const roi = detectWellROI(rgba, width, height, params);
    const { mask: roiMask, count: roiAreaPx } = buildRoiMask(width, height, roi);
    const bg = estimateBackgroundSurface(rgba, width, height, roiMask, params.backgroundMode);

    const total = width * height;
    const signal = new Float32Array(total);
    const isOD = params.signalScale !== 'au';
    const w = isOD ? effectivePreset.weights : effectivePreset.auWeights;

    const LN10_INV = 1 / Math.LN10;
    let maxSignal = 0;
    let wellSignalSum = 0;
    let neutralDarkPx = 0;
    let saturatedPx = 0;

    for (let i = 0; i < total; i++) {
      if (!roiMask[i]) continue;
      const o = i * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];

      const r0 = Math.max(bg.bgR[i], 1);
      const g0 = Math.max(bg.bgG[i], 1);
      const b0 = Math.max(bg.bgB[i], 1);

      if (r <= 2 && g <= 2 && b <= 2) saturatedPx++;

      let s = 0;
      if (isOD) {
        const odR = Math.max(0, -Math.log(Math.max(r, 1) / r0) * LN10_INV);
        const odG = Math.max(0, -Math.log(Math.max(g, 1) / g0) * LN10_INV);
        const odB = Math.max(0, -Math.log(Math.max(b, 1) / b0) * LN10_INV);

        // Detect neutral dark non-chromogenic artifacts (bubbles/rim/dust): high OD across ALL 3 channels
        if (odR > 0.28 && odG > 0.28 && odB > 0.28 && Math.abs(odR - odG) < 0.14) {
          neutralDarkPx++;
        }

        s = w.r * odR + w.g * odG + w.b * odB;
        if (s < 0) s = 0;
        if (s > 3.0) s = 3.0;
      } else {
        const dR = Math.max(0, r0 - r);
        const dG = Math.max(0, g0 - g);
        const dB = Math.max(0, b0 - b);

        if (dR > 95 && dG > 95 && dB > 95 && Math.abs(dR - dG) < 28) {
          neutralDarkPx++;
        }

        s = w.r * dR + w.g * dG + w.b * dB;
        if (s < 0) s = 0;
        if (s > 255) s = 255;
      }

      signal[i] = s;
      wellSignalSum += s;
      if (s > maxSignal) maxSignal = s;
    }

    // Determine whole-cell segmentation threshold
    const noiseFloor = isOD ? effectivePreset.defaultFloorOD : effectivePreset.defaultFloorAU;
    const sens = clamp(Number(params.thresholdSensitivity) || 1.0, 0.35, 2.5);
    let thresholdUsed = noiseFloor;

    if (params.thresholdMethod === 'manual') {
      thresholdUsed = Math.max(0.001, Number(params.manualThreshold) || noiseFloor);
    } else if (params.thresholdMethod === 'auto-triangle') {
      const tri = computeTriangleThreshold(signal, roiMask, maxSignal);
      thresholdUsed = Math.max(noiseFloor, tri * sens);
    } else {
      // Auto Otsu blended gently downward so faint peripheral rose-pink cell cytoplasm is captured
      const otsu = computeOtsuThreshold(signal, roiMask, maxSignal);
      thresholdUsed = Math.max(noiseFloor, otsu * 0.45 * sens);
    }

    // Build initial binary whole-cell mask
    let cellMask = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (roiMask[i] && signal[i] >= thresholdUsed) {
        cellMask[i] = 1;
      }
    }

    if (params.morphCleanup) {
      cellMask = morphOpenClose(cellMask, roiMask, width, height);
      cellMask = fillSmallHoles(cellMask, roiMask, width, height, 60);
    }
    if (params.minCellAreaPx > 1) {
      cellMask = filterSmallComponents(cellMask, width, height, params.minCellAreaPx);
    }

    // Quantify whole-cell Mean & Integrated Intensity
    let wholeCellAreaPx = 0;
    let wholeCellIntegratedIntensity = 0;
    let wholeCellMaxSignal = 0;
    const cellSignalSamples = [];

    for (let i = 0; i < total; i++) {
      if (!cellMask[i]) continue;
      const s = signal[i];
      wholeCellAreaPx++;
      wholeCellIntegratedIntensity += s;
      if (s > wholeCellMaxSignal) wholeCellMaxSignal = s;
      if (wholeCellAreaPx % 4 === 0) cellSignalSamples.push(s);
    }

    const wholeCellMeanIntensity = wholeCellAreaPx > 0 ? wholeCellIntegratedIntensity / wholeCellAreaPx : 0;
    const wholeCellMedianIntensity = cellSignalSamples.length > 0 ? percentile(cellSignalSamples, 50) : 0;
    const wholeCellAreaPct = roiAreaPx > 0 ? (wholeCellAreaPx / roiAreaPx) * 100 : 0;
    const wellMeanIntensity = roiAreaPx > 0 ? wellSignalSum / roiAreaPx : 0;
    // Resolution-normalized Integrated Intensity (per 10,000 ROI pixels so mixed FOV sizes stay directly comparable)
    const normalizedIntegratedIntensity = roiAreaPx > 0 ? (wholeCellIntegratedIntensity / roiAreaPx) * 10000 : 0;

    // Automated QC Flagging
    const qcFlags = [];
    const neutralArtifactPct = roiAreaPx > 0 ? (neutralDarkPx / roiAreaPx) * 100 : 0;
    const saturatedPct = roiAreaPx > 0 ? (saturatedPx / roiAreaPx) * 100 : 0;

    if (bg.summary.lum < 125) {
      qcFlags.push({ code: 'low-illumination', label: 'Low illumination', severity: 'warning' });
    }
    if (neutralArtifactPct > 0.45) {
      qcFlags.push({ code: 'artifact', label: 'Bubble / debris artifact', severity: 'warning' });
    }
    if (saturatedPct > 3.0) {
      qcFlags.push({ code: 'saturated', label: 'Over-saturated pixels', severity: 'warning' });
    }
    if (monochrome && params.stainPreset !== 'brightfield-od') {
      qcFlags.push({ code: 'monochrome', label: 'Grayscale fallback', severity: 'info' });
    }

    return {
      width,
      height,
      origWidth: imageInput.width,
      origHeight: imageInput.height,
      scale,
      signalScale: isOD ? 'od' : 'au',
      stainPreset: effectivePreset.id,
      roi,
      roiAreaPx,
      wholeCellAreaPx,
      wholeCellAreaPct,
      wholeCellMeanIntensity,
      wholeCellMedianIntensity,
      wholeCellIntegratedIntensity,
      normalizedIntegratedIntensity,
      wholeCellMaxSignal,
      wellMeanIntensity,
      thresholdUsed,
      backgroundRGB: bg.summary,
      neutralArtifactPct,
      qcFlags,
      // Visual buffers for interactive Well QC Inspector
      workingRGBA: rgba,
      signalMap: signal,
      roiMask,
      cellMask,
      bgR: bg.bgR,
      bgG: bg.bgG,
      bgB: bg.bgB,
    };
  }

  /**
   * Aggregates metrics across multiple EVOS M7000 fields of view (FOVs) from the same well.
   */
  function aggregateMultiFieldResults(fieldResults) {
    if (!fieldResults || fieldResults.length === 0) return null;
    if (fieldResults.length === 1) {
      return { ...fieldResults[0], fieldCount: 1 };
    }
    const n = fieldResults.length;
    const avg = (fn) => fieldResults.reduce((s, r) => s + fn(r), 0) / n;
    const primary = fieldResults[0];
    const flagMap = new Map();
    for (const r of fieldResults) {
      for (const f of r.qcFlags || []) flagMap.set(f.code, f);
    }
    return {
      ...primary,
      fieldCount: n,
      wholeCellMeanIntensity: avg((r) => r.wholeCellMeanIntensity),
      wholeCellMedianIntensity: avg((r) => r.wholeCellMedianIntensity),
      wholeCellIntegratedIntensity: avg((r) => r.wholeCellIntegratedIntensity),
      normalizedIntegratedIntensity: avg((r) => r.normalizedIntegratedIntensity),
      wholeCellAreaPx: Math.round(avg((r) => r.wholeCellAreaPx)),
      wholeCellAreaPct: avg((r) => r.wholeCellAreaPct),
      wellMeanIntensity: avg((r) => r.wellMeanIntensity),
      neutralArtifactPct: avg((r) => r.neutralArtifactPct),
      qcFlags: [...flagMap.values()],
    };
  }

  /**
   * Renders an interactive QC inspection image into an RGBA buffer for the Well Inspector canvas.
   * Modes: 'original' | 'mask-overlay' | 'signal-heatmap' | 'background' | 'split'
   */
  function renderInspectorView(analysis, mode, showRoiRing) {
    const { width, height, workingRGBA, signalMap, cellMask, roiMask, roi, stainPreset, signalScale, bgR, bgG, bgB } = analysis;
    const out = new Uint8ClampedArray(width * height * 4);
    const preset = STAIN_PRESETS[stainPreset] || STAIN_PRESETS['sirius-red-deconv'];
    const [ovR, ovG, ovB] = preset.overlayColor;
    let peakSig = 0;
    for (let i = 0; i < signalMap.length; i += 4) {
      if (roiMask[i] && signalMap[i] > peakSig) peakSig = signalMap[i];
    }
    const normMax = signalScale === 'au' ? Math.max(45, Math.min(180, peakSig * 0.95)) : Math.max(0.16, Math.min(0.85, peakSig * 0.95));

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const i = rowOff + x;
        const o = i * 4;
        const r = workingRGBA[o];
        const g = workingRGBA[o + 1];
        const b = workingRGBA[o + 2];

        const activeMode = mode === 'split' ? (x < width / 2 ? 'original' : 'mask-overlay') : mode;

        if (activeMode === 'original') {
          out[o] = r;
          out[o + 1] = g;
          out[o + 2] = b;
          out[o + 3] = 255;
        } else if (activeMode === 'background') {
          out[o] = clamp(Math.round(bgR[i]), 0, 255);
          out[o + 1] = clamp(Math.round(bgG[i]), 0, 255);
          out[o + 2] = clamp(Math.round(bgB[i]), 0, 255);
          out[o + 3] = 255;
        } else if (activeMode === 'signal-heatmap') {
          if (!roiMask[i]) {
            out[o] = 22;
            out[o + 1] = 28;
            out[o + 2] = 38;
            out[o + 3] = 255;
          } else {
            const t = clamp(signalMap[i] / normMax, 0, 1);
            // Scientific magma-rose colormap (slate -> violet -> crimson -> amber -> cream)
            let cr, cg, cb;
            if (t < 0.25) {
              const u = t / 0.25;
              cr = Math.round(18 + u * 72);
              cg = Math.round(24 + u * 16);
              cb = Math.round(48 + u * 62);
            } else if (t < 0.6) {
              const u = (t - 0.25) / 0.35;
              cr = Math.round(90 + u * 125);
              cg = Math.round(40 - u * 15);
              cb = Math.round(110 - u * 45);
            } else {
              const u = (t - 0.6) / 0.4;
              cr = Math.round(215 + u * 40);
              cg = Math.round(25 + u * 210);
              cb = Math.round(65 + u * 145);
            }
            out[o] = cr;
            out[o + 1] = cg;
            out[o + 2] = cb;
            out[o + 3] = 255;
          }
        } else {
          // 'mask-overlay': highlight segmented whole-cell boundary & soft translucent tint
          if (!roiMask[i]) {
            out[o] = Math.round(r * 0.55);
            out[o + 1] = Math.round(g * 0.55);
            out[o + 2] = Math.round(b * 0.55);
            out[o + 3] = 255;
          } else if (cellMask[i]) {
            // Check if boundary pixel of whole-cell mask
            const isEdge =
              x === 0 ||
              x === width - 1 ||
              y === 0 ||
              y === height - 1 ||
              !cellMask[i - 1] ||
              !cellMask[i + 1] ||
              !cellMask[i - width] ||
              !cellMask[i + width];
            const alpha = isEdge ? 0.82 : 0.28;
            out[o] = Math.round(r * (1 - alpha) + ovR * alpha);
            out[o + 1] = Math.round(g * (1 - alpha) + ovG * alpha);
            out[o + 2] = Math.round(b * (1 - alpha) + ovB * alpha);
            out[o + 3] = 255;
          } else {
            out[o] = r;
            out[o + 1] = g;
            out[o + 2] = b;
            out[o + 3] = 255;
          }
        }

        // Split divider line
        if (mode === 'split' && Math.abs(x - Math.floor(width / 2)) <= 0) {
          out[o] = 15;
          out[o + 1] = 23;
          out[o + 2] = 42;
          out[o + 3] = 255;
        }
      }
    }

    // Optional ROI outline ring
    if (showRoiRing && roi) {
      if (roi.type === 'circle') {
        const steps = Math.max(180, Math.round(2 * Math.PI * roi.radius));
        for (let s = 0; s < steps; s++) {
          const theta = (s / steps) * 2 * Math.PI;
          const x = Math.round(roi.cx + roi.radius * Math.cos(theta));
          const y = Math.round(roi.cy + roi.radius * Math.sin(theta));
          if (x >= 0 && x < width && y >= 0 && y < height) {
            const o = (y * width + x) * 4;
            out[o] = 14;
            out[o + 1] = 165;
            out[o + 2] = 233;
            out[o + 3] = 255;
          }
        }
      } else if (roi.type === 'rect') {
        for (let x = roi.x0; x <= roi.x1; x++) {
          for (const y of [roi.y0, roi.y1]) {
            const o = (y * width + x) * 4;
            out[o] = 14;
            out[o + 1] = 165;
            out[o + 2] = 233;
            out[o + 3] = 255;
          }
        }
        for (let y = roi.y0; y <= roi.y1; y++) {
          for (const x of [roi.x0, roi.x1]) {
            const o = (y * width + x) * 4;
            out[o] = 14;
            out[o + 1] = 165;
            out[o + 2] = 233;
            out[o + 3] = 255;
          }
        }
      }
    }

    return out;
  }

  const api = {
    STAIN_PRESETS,
    DEFAULT_PARAMS,
    downscaleRGBA,
    isMonochromeImage,
    detectWellROI,
    estimateBackgroundSurface,
    computeOtsuThreshold,
    computeTriangleThreshold,
    analyzeWellImage,
    aggregateMultiFieldResults,
    renderInspectorView,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChromaQuant = root.ChromaQuant || {};
    root.ChromaQuant.ImageProcessor = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
