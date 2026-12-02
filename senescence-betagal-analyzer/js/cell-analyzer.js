/**
 * SeneQuant — Brightfield Single-Cell Detection & SA-β-Gal (X-gal) Blue Quantification Engine
 *
 * Scientific Algorithm:
 *  1. White-Balance & Illumination Normalization:
 *     - Estimates illumination background RGB (I_bg) from top-percentile bright neutral pixels,
 *       or via optional tile-based flat-field shading estimation for uneven 96/384-well menisci.
 *     - Removes camera/lamp color cast (e.g. cool cyan or warm tungsten brightfield tint).
 *  2. Beer–Lambert SA-β-Gal Chromogen Unmixing (5,5'-dibromo-4,4'-dichloro-indigo / X-gal):
 *     - Converts each pixel to optical density OD_c = max(0, -log10(I_c / I_bg,c)).
 *     - Projects onto the X-gal indigo-blue basis vector orthogonalized against achromatic
 *       brightfield attenuation [1,1,1]/sqrt(3):
 *         XgalOD = max(0, 1.7021 * OD_R - 0.5924 * OD_G - 1.1098 * OD_B)
 *       Guarantees XgalOD == 0 on any neutral gray/unstained cell or dark dust/shadow,
 *       while remaining strictly linear with X-gal chromogen concentration.
 *     - Also supports Red–Blue OD Difference (OD_R - OD_B) and White-Balanced Blue Excess.
 *  3. Unified Brightfield / Phase-Contrast Single-Cell Segmentation:
 *     - Detects BOTH unstained (SA-β-gal−) AND blue-stained (SA-β-gal+) single cells using:
 *       (a) Local phase-contrast interior darkness (Difference-of-Boxes DoG luminance)
 *       (b) Brightfield optical density (achromOD) gated by local gradient/texture so empty
 *           plastic in sparse wells produces zero false cells
 *       (c) X-gal blue chromogen presence
 *       (d) Bright phase-halo suppression along intercellular borders
 *     - Splits touching cells via Chamfer Distance Transform + local-maxima seed detection +
 *       min-heap Marker-Controlled Watershed guided by bright phase-halo ridges.
 *  4. Single-Cell & Well-Level Morphometric + Histochemical Quantification:
 *     - Per cell: Area (px² & µm²), Equiv. Diameter, Circularity, Mean/Median/P90/Max/Integrated
 *       X-gal OD, % Blue-Stained Cell Area, 4-tier Grade (−, +, ++, +++), Positive call.
 *     - Per well: Total/Pos/Neg cells, % SA-β-gal+, H-Score (0–300), Mean & Integrated Blue OD,
 *       Senescent Hypertrophy Ratio (Pos Area / Neg Area), Confluency %, QC Flag.
 */
(function (root) {
  'use strict';

  // Beer–Lambert 2-component spectral unmixing weights for X-gal indigo-blue vs achromatic brightfield
  // Derived from unit X-gal vector v1 = normalize(0.885, 0.375, 0.260) & v2 = (1,1,1)/sqrt(3):
  // wX = (v1 - (v1·v2)*v2) / (1 - (v1·v2)^2), sum(wX) === 0.
  const XGAL_WEIGHTS = Object.freeze({
    r: 1.7021,
    g: -0.5924,
    b: -1.1098,
  });

  const DEFAULT_SETTINGS = Object.freeze({
    stainMode: 'beer_lambert', // 'beer_lambert' | 'od_rb' | 'wb_blue'
    flatFieldCorrection: true,
    brightfieldMode: 'phase_brightfield', // 'phase_brightfield' | 'transmitted_dark' | 'blue_only'
    expectedCellDiameterPx: 20, // Typical single-cell diameter in working pixels
    cellSensitivity: 0.5, // 0..1 higher detects fainter unstained cells
    splitSensitivity: 0.52, // 0..1 higher splits touching cells more aggressively
    minCellAreaPx: 38,
    maxCellAreaPx: 12000,
    excludeBorderCells: false,
    positivityMetric: 'mean_od', // 'mean_od' | 'p90_od' | 'blue_area_pct'
    positivityThreshold: 0.22, // X-gal OD threshold (or % when metric==='blue_area_pct')
    pixelBlueFloor: 0.14, // Pixel-level X-gal OD floor for "% cell area stained"
    umPerPixel: 0, // 0 = uncalibrated (pixels); >0 reports area in µm²
    maxAnalysisWidth: 960, // Downscale very large images for fast interactive plate screening
  });

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function mergeSettings(userSettings) {
    return { ...DEFAULT_SETTINGS, ...(userSettings || {}) };
  }

  /**
   * Downscales an RGBA ImageData-like object if width > maxWidth using area averaging.
   * Preserves native aspect ratio and returns { width, height, data, scale }.
   */
  function resampleImageData(rgba, width, height, maxWidth) {
    if (!maxWidth || width <= maxWidth) {
      return { width, height, data: rgba, scale: 1 };
    }
    const scale = maxWidth / width;
    const dstW = Math.max(1, Math.round(width * scale));
    const dstH = Math.max(1, Math.round(height * scale));
    const out = new Uint8ClampedArray(dstW * dstH * 4);
    const invScaleX = width / dstW;
    const invScaleY = height / dstH;

    for (let dy = 0; dy < dstH; dy++) {
      const y0 = Math.floor(dy * invScaleY);
      const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((dy + 1) * invScaleY)));
      for (let dx = 0; dx < dstW; dx++) {
        const x0 = Math.floor(dx * invScaleX);
        const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((dx + 1) * invScaleX)));
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let count = 0;
        for (let sy = y0; sy < y1; sy++) {
          let idx = (sy * width + x0) * 4;
          for (let sx = x0; sx < x1; sx++) {
            sr += rgba[idx];
            sg += rgba[idx + 1];
            sb += rgba[idx + 2];
            idx += 4;
            count++;
          }
        }
        const di = (dy * dstW + dx) * 4;
        out[di] = Math.round(sr / count);
        out[di + 1] = Math.round(sg / count);
        out[di + 2] = Math.round(sb / count);
        out[di + 3] = 255;
      }
    }
    return { width: dstW, height: dstH, data: out, scale };
  }

  /**
   * Fast O(N) separable sliding-window box blur on Float32Array.
   */
  function boxBlurFloat(src, width, height, radius) {
    const r = Math.max(1, Math.round(radius));
    const n = width * height;
    const tmp = new Float32Array(n);
    const dst = new Float32Array(n);
    const inv = 1 / (2 * r + 1);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = src[row] * (r + 1);
      for (let k = 1; k <= r; k++) {
        sum += src[row + (k < width ? k : width - 1)];
      }
      for (let x = 0; x < width; x++) {
        tmp[row + x] = sum * inv;
        const addIdx = x + r + 1 < width ? x + r + 1 : width - 1;
        const subIdx = x - r > 0 ? x - r : 0;
        sum += src[row + addIdx] - src[row + subIdx];
      }
    }

    for (let x = 0; x < width; x++) {
      let sum = tmp[x] * (r + 1);
      for (let k = 1; k <= r; k++) {
        sum += tmp[(k < height ? k : height - 1) * width + x];
      }
      for (let y = 0; y < height; y++) {
        dst[y * width + x] = sum * inv;
        const addY = y + r + 1 < height ? y + r + 1 : height - 1;
        const subY = y - r > 0 ? y - r : 0;
        sum += tmp[addY * width + x] - tmp[subY * width + x];
      }
    }
    return dst;
  }

  /**
   * Estimates global white-balanced brightfield background RGB (96th–99th percentile bright neutral pixels)
   * and optional coarse tile flat-field surface for illumination shading correction.
   */
  function estimateBackground(rgba, width, height, useFlatField) {
    const n = width * height;
    const lum = new Float32Array(n);

    // 256-bin luminance histogram to find the 95th percentile cutoff in O(N)
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const l = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      lum[i] = l / 255;
      hist[clamp(Math.round(l), 0, 255)]++;
    }

    const target = Math.floor(n * 0.95);
    let acc = 0;
    let brightCutoff = 220;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= target) {
        brightCutoff = b;
        break;
      }
    }

    // Collect RGB of brightest 5% pixels (preferring low-chroma pixels if available)
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;
    let fallbackR = 0;
    let fallbackG = 0;
    let fallbackB = 0;
    let fallbackCount = 0;

    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l >= brightCutoff - 0.5) {
        fallbackR += r;
        fallbackG += g;
        fallbackB += b;
        fallbackCount++;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (chroma <= 42) {
          sumR += r;
          sumG += g;
          sumB += b;
          count++;
        }
      }
    }

    const useFallback = count < Math.max(20, n * 0.005);
    const bgR = clamp(Math.round((useFallback ? fallbackR / Math.max(1, fallbackCount) : sumR / count) || 235), 40, 255);
    const bgG = clamp(Math.round((useFallback ? fallbackG / Math.max(1, fallbackCount) : sumG / count) || 235), 40, 255);
    const bgB = clamp(Math.round((useFallback ? fallbackB / Math.max(1, fallbackCount) : sumB / count) || 235), 40, 255);
    const bgLum = (0.299 * bgR + 0.587 * bgG + 0.114 * bgB) / 255;

    // Optional coarse 6×6 tile local flat-field illumination map (handles 96/384-well meniscus vignetting)
    let flatLum = null;
    if (useFlatField && width >= 64 && height >= 64) {
      const gx = 6;
      const gy = 6;
      const tileBg = new Float32Array(gx * gy);
      const tileW = width / gx;
      const tileH = height / gy;

      for (let ty = 0; ty < gy; ty++) {
        const y0 = Math.floor(ty * tileH);
        const y1 = Math.min(height, Math.ceil((ty + 1) * tileH));
        for (let tx = 0; tx < gx; tx++) {
          const x0 = Math.floor(tx * tileW);
          const x1 = Math.min(width, Math.ceil((tx + 1) * tileW));
          const thist = new Uint32Array(256);
          let tcount = 0;
          for (let y = y0; y < y1; y++) {
            const row = y * width;
            for (let x = x0; x < x1; x++) {
              thist[clamp(Math.round(lum[row + x] * 255), 0, 255)]++;
              tcount++;
            }
          }
          const tTarget = Math.floor(tcount * 0.94);
          let tAcc = 0;
          let tVal = bgLum * 255;
          for (let b = 0; b < 256; b++) {
            tAcc += thist[b];
            if (tAcc >= tTarget) {
              tVal = b;
              break;
            }
          }
          // Bound tile background close to global background so an ultra-dense blue cluster doesn't distort shading
          tileBg[ty * gx + tx] = clamp(tVal / 255, bgLum * 0.72, Math.min(1.0, bgLum * 1.12));
        }
      }

      // Bilinear interpolation of coarse tile surface
      flatLum = new Float32Array(n);
      for (let y = 0; y < height; y++) {
        const fy = clamp((y + 0.5) / tileH - 0.5, 0, gy - 1);
        const y0 = Math.floor(fy);
        const y1 = Math.min(gy - 1, y0 + 1);
        const wy = fy - y0;
        for (let x = 0; x < width; x++) {
          const fx = clamp((x + 0.5) / tileW - 0.5, 0, gx - 1);
          const x0 = Math.floor(fx);
          const x1 = Math.min(gx - 1, x0 + 1);
          const wx = fx - x0;
          const v00 = tileBg[y0 * gx + x0];
          const v10 = tileBg[y0 * gx + x1];
          const v01 = tileBg[y1 * gx + x0];
          const v11 = tileBg[y1 * gx + x1];
          const v0 = v00 * (1 - wx) + v10 * wx;
          const v1 = v01 * (1 - wx) + v11 * wx;
          flatLum[y * width + x] = v0 * (1 - wy) + v1 * wy;
        }
      }
    }

    return { bgR, bgG, bgB, bgLum, lum, flatLum };
  }

  /**
   * Computes pixel-level SA-β-gal blue chromogen map (`xgalOD`) and brightfield optical density (`achromOD`).
   */
  function computeOpticalMaps(rgba, width, height, bgInfo, stainMode) {
    const n = width * height;
    const xgalOD = new Float32Array(n);
    const achromOD = new Float32Array(n);
    const { bgR, bgG, bgB, bgLum, lum, flatLum } = bgInfo;

    const invLog10 = 1 / Math.LN10;
    const invBgR = 1 / bgR;
    const invBgG = 1 / bgG;
    const invBgB = 1 / bgB;

    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const r = rgba[p] > 1 ? rgba[p] : 1;
      const g = rgba[p + 1] > 1 ? rgba[p + 1] : 1;
      const b = rgba[p + 2] > 1 ? rgba[p + 2] : 1;

      const localScale = flatLum ? bgLum / Math.max(0.05, flatLum[i]) : 1;
      const nr = r * invBgR * localScale;
      const ng = g * invBgG * localScale;
      const nb = b * invBgB * localScale;

      const odR = nr < 1 ? -Math.log(nr) * invLog10 : 0;
      const odG = ng < 1 ? -Math.log(ng) * invLog10 : 0;
      const odB = nb < 1 ? -Math.log(nb) * invLog10 : 0;

      let xv = 0;
      if (stainMode === 'od_rb') {
        xv = odR - odB;
      } else if (stainMode === 'wb_blue') {
        xv = clamp(nb, 0, 1.2) - clamp(nr, 0, 1.2);
      } else {
        // Default: Beer–Lambert 2-component spectral unmixing (strictly zero on neutral gray)
        xv = XGAL_WEIGHTS.r * odR + XGAL_WEIGHTS.g * odG + XGAL_WEIGHTS.b * odB;
      }
      xgalOD[i] = xv > 0 ? xv : 0;

      const refLum = flatLum ? flatLum[i] : bgLum;
      const lRatio = Math.max(0.004, lum[i]) / Math.max(0.05, refLum);
      achromOD[i] = lRatio < 1 ? -Math.log(lRatio) * invLog10 : 0;
    }

    return { xgalOD, achromOD };
  }

  /**
   * Computes Sobel gradient magnitude (normalized 0..1) for intracellular texture / edge confirmation.
   */
  function computeGradientMagnitude(lum, width, height) {
    const n = width * height;
    const grad = new Float32Array(n);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      const prev = row - width;
      const next = row + width;
      for (let x = 1; x < width - 1; x++) {
        const gx =
          -lum[prev + x - 1] +
          lum[prev + x + 1] -
          2 * lum[row + x - 1] +
          2 * lum[row + x + 1] -
          lum[next + x - 1] +
          lum[next + x + 1];
        const gy =
          -lum[prev + x - 1] -
          2 * lum[prev + x] -
          lum[prev + x + 1] +
          lum[next + x - 1] +
          2 * lum[next + x] +
          lum[next + x + 1];
        grad[row + x] = Math.sqrt(gx * gx + gy * gy) * 0.25;
      }
    }
    return grad;
  }

  /**
   * 3x3 morphological majority filter (removes 1-pixel isolated noise without closing phase-halo gaps).
   */
  function cleanForegroundMask(mask, width, height) {
    const n = width * height;
    const out = new Uint8Array(n);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        const count =
          mask[i - width - 1] +
          mask[i - width] +
          mask[i - width + 1] +
          mask[i - 1] +
          mask[i] +
          mask[i + 1] +
          mask[i + width - 1] +
          mask[i + width] +
          mask[i + width + 1];
        if (mask[i]) {
          out[i] = count >= 4 ? 1 : 0;
        } else {
          out[i] = count >= 7 ? 1 : 0;
        }
      }
    }
    return out;
  }

  /**
   * Fast 2-pass Chamfer Euclidean Distance Transform on binary foreground mask.
   */
  function chamferDistanceTransform(fg, width, height) {
    const n = width * height;
    const dist = new Float32Array(n);
    const INF = 1e6;
    const SQRT2 = 1.41421356;

    for (let i = 0; i < n; i++) {
      dist[i] = fg[i] ? INF : 0;
    }

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        if (!fg[i]) continue;
        let d = dist[i];
        if (x > 0 && dist[i - 1] + 1 < d) d = dist[i - 1] + 1;
        if (y > 0 && dist[i - width] + 1 < d) d = dist[i - width] + 1;
        if (x > 0 && y > 0 && dist[i - width - 1] + SQRT2 < d) d = dist[i - width - 1] + SQRT2;
        if (x < width - 1 && y > 0 && dist[i - width + 1] + SQRT2 < d) d = dist[i - width + 1] + SQRT2;
        dist[i] = d;
      }
    }

    for (let y = height - 1; y >= 0; y--) {
      const row = y * width;
      for (let x = width - 1; x >= 0; x--) {
        const i = row + x;
        if (!fg[i]) continue;
        let d = dist[i];
        if (x < width - 1 && dist[i + 1] + 1 < d) d = dist[i + 1] + 1;
        if (y < height - 1 && dist[i + width] + 1 < d) d = dist[i + width] + 1;
        if (x < width - 1 && y < height - 1 && dist[i + width + 1] + SQRT2 < d) d = dist[i + width + 1] + SQRT2;
        if (x > 0 && y < height - 1 && dist[i + width - 1] + SQRT2 < d) d = dist[i + width - 1] + SQRT2;
        dist[i] = d;
      }
    }
    return dist;
  }

  /**
   * Compact binary min-heap for O(N log N) marker-controlled watershed.
   */
  class MinHeap {
    constructor(capacity) {
      this.keys = new Float32Array(capacity);
      this.vals = new Int32Array(capacity);
      this.size = 0;
    }
    push(key, val) {
      if (this.size >= this.keys.length) {
        const nextCap = this.keys.length * 2;
        const nk = new Float32Array(nextCap);
        const nv = new Int32Array(nextCap);
        nk.set(this.keys);
        nv.set(this.vals);
        this.keys = nk;
        this.vals = nv;
      }
      let i = this.size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.keys[p] <= key) break;
        this.keys[i] = this.keys[p];
        this.vals[i] = this.vals[p];
        i = p;
      }
      this.keys[i] = key;
      this.vals[i] = val;
    }
    popVal() {
      const top = this.vals[0];
      const lastK = this.keys[--this.size];
      const lastV = this.vals[this.size];
      if (this.size > 0) {
        let i = 0;
        const half = this.size >> 1;
        while (i < half) {
          let c = (i << 1) + 1;
          const r = c + 1;
          if (r < this.size && this.keys[r] < this.keys[c]) c = r;
          if (lastK <= this.keys[c]) break;
          this.keys[i] = this.keys[c];
          this.vals[i] = this.vals[c];
          i = c;
        }
        this.keys[i] = lastK;
        this.vals[i] = lastV;
      }
      return top;
    }
  }

  /**
   * Assigns histochemical SA-β-gal grade (0=Neg, 1=Weak+, 2=Mod++, 3=Strong+++) and positive flag
   * for a single cell object given threshold settings.
   */
  function classifyCell(cell, settings) {
    const metric = settings.positivityMetric || 'mean_od';
    const thr = Math.max(0.01, Number(settings.positivityThreshold) || 0.22);

    let val = cell.meanXgalOD;
    if (metric === 'p90_od') {
      val = cell.p90XgalOD;
    } else if (metric === 'blue_area_pct') {
      val = cell.blueAreaPct;
    }

    let grade = 0;
    if (val >= thr) {
      if (metric === 'blue_area_pct') {
        const span = Math.max(10, 100 - thr);
        if (val >= thr + span * 0.66) grade = 3;
        else if (val >= thr + span * 0.33) grade = 2;
        else grade = 1;
      } else {
        if (val >= thr * 2.8) grade = 3;
        else if (val >= thr * 1.75) grade = 2;
        else grade = 1;
      }
    }

    return {
      ...cell,
      grade,
      isPositive: grade > 0,
      classificationValue: val,
    };
  }

  /**
   * Computes well-level summary metrics from an array of single cells (ignoring excluded cells).
   */
  function summarizeCells(cells, width, height, settings, bgInfo) {
    const active = (cells || []).filter((c) => !c.excluded);
    const totalCells = active.length;
    const gradeCounts = { neg: 0, weak: 0, mod: 0, strong: 0 };

    let positiveCells = 0;
    let sumBlueAll = 0;
    let sumBluePos = 0;
    let sumP90All = 0;
    let sumIntODAll = 0;
    let sumIntODPos = 0;
    let sumAreaAll = 0;
    let sumAreaPos = 0;
    let sumAreaNeg = 0;
    let totalForegroundPx = 0;

    const allMeans = [];
    for (const c of active) {
      allMeans.push(c.meanXgalOD);
      sumBlueAll += c.meanXgalOD;
      sumP90All += c.p90XgalOD;
      sumIntODAll += c.integratedXgalOD;
      sumAreaAll += c.areaPx;
      totalForegroundPx += c.areaPx;

      if (c.grade === 0) {
        gradeCounts.neg++;
        sumAreaNeg += c.areaPx;
      } else {
        positiveCells++;
        sumBluePos += c.meanXgalOD;
        sumIntODPos += c.integratedXgalOD;
        sumAreaPos += c.areaPx;
        if (c.grade === 1) gradeCounts.weak++;
        else if (c.grade === 2) gradeCounts.mod++;
        else gradeCounts.strong++;
      }
    }

    const negativeCells = totalCells - positiveCells;
    const pctPositive = totalCells > 0 ? (100 * positiveCells) / totalCells : 0;
    const hScore =
      totalCells > 0
        ? (100 * (gradeCounts.weak + 2 * gradeCounts.mod + 3 * gradeCounts.strong)) / totalCells
        : 0;

    allMeans.sort((a, b) => a - b);
    const medianBlueIntensityAll =
      totalCells > 0
        ? totalCells % 2 === 1
          ? allMeans[totalCells >> 1]
          : 0.5 * (allMeans[(totalCells >> 1) - 1] + allMeans[totalCells >> 1])
        : 0;

    const meanBlueIntensityAll = totalCells > 0 ? sumBlueAll / totalCells : 0;
    const meanBlueIntensityPos = positiveCells > 0 ? sumBluePos / positiveCells : 0;
    const meanP90BlueIntensity = totalCells > 0 ? sumP90All / totalCells : 0;
    const meanIntegratedOD = totalCells > 0 ? sumIntODAll / totalCells : 0;
    const meanCellAreaAll = totalCells > 0 ? sumAreaAll / totalCells : 0;
    const meanCellAreaPos = positiveCells > 0 ? sumAreaPos / positiveCells : 0;
    const meanCellAreaNeg = negativeCells > 0 ? sumAreaNeg / negativeCells : 0;
    const hypertrophyRatio = meanCellAreaNeg > 0 && positiveCells > 0 ? meanCellAreaPos / meanCellAreaNeg : 1;

    const totalPixels = Math.max(1, width * height);
    const confluencyPct = (100 * totalForegroundPx) / totalPixels;

    let qcFlag = 'OK';
    if (totalCells === 0) qcFlag = 'No Cells';
    else if (totalCells < 15) qcFlag = 'Low Cell Count';
    else if (confluencyPct > 92) qcFlag = 'Over-Confluent';

    const umPx = Number(settings && settings.umPerPixel) || 0;
    const areaScaleUm2 = umPx > 0 ? umPx * umPx : 0;

    return {
      totalCells,
      excludedCells: (cells || []).length - totalCells,
      positiveCells,
      negativeCells,
      pctPositive,
      hScore,
      gradeCounts,
      meanBlueIntensityAll,
      meanBlueIntensityPos,
      medianBlueIntensityAll,
      meanP90BlueIntensity,
      meanIntegratedOD,
      totalIntegratedOD: sumIntODAll,
      totalIntegratedODPos: sumIntODPos,
      meanCellAreaAll,
      meanCellAreaPos,
      meanCellAreaNeg,
      meanCellAreaAllUm2: areaScaleUm2 > 0 ? meanCellAreaAll * areaScaleUm2 : null,
      meanCellAreaPosUm2: areaScaleUm2 > 0 ? meanCellAreaPos * areaScaleUm2 : null,
      meanCellAreaNegUm2: areaScaleUm2 > 0 ? meanCellAreaNeg * areaScaleUm2 : null,
      hypertrophyRatio,
      confluencyPct,
      qcFlag,
      bgRGB: bgInfo ? [bgInfo.bgR, bgInfo.bgG, bgInfo.bgB] : null,
    };
  }

  /**
   * Re-classifies already segmented cells instantly when the user slides the positivity threshold
   * or toggles cell exclusions — zero re-segmentation lag.
   */
  function reclassifyResult(result, userSettings) {
    if (!result) return null;
    const settings = mergeSettings(userSettings);
    const nextCells = result.cells.map((c) => classifyCell(c, settings));
    const summary = summarizeCells(nextCells, result.width, result.height, settings, result.bgInfo);
    return {
      ...result,
      settings,
      cells: nextCells,
      summary,
    };
  }

  /**
   * Main entry point: analyzes an RGBA brightfield microscopy image to detect individual cells
   * and quantify SA-β-gal blue staining intensity per cell and across the FOV.
   *
   * @param {Uint8ClampedArray|Uint8Array} rgbaInput - RGBA pixel buffer (length = origWidth * origHeight * 4)
   * @param {number} origWidth
   * @param {number} origHeight
   * @param {Object} userSettings
   * @returns {Object} Complete single-cell analysis result including labelMap & xgalOD map for canvas rendering
   */
  function analyzeImage(rgbaInput, origWidth, origHeight, userSettings) {
    const settings = mergeSettings(userSettings);
    const { width, height, data: rgba, scale } = resampleImageData(
      rgbaInput,
      origWidth,
      origHeight,
      settings.maxAnalysisWidth
    );
    const n = width * height;

    // 1. Background & white-balance illumination estimation
    const bgInfo = estimateBackground(rgba, width, height, settings.flatFieldCorrection);

    // 2. Beer–Lambert SA-β-gal blue optical density & brightfield attenuation
    const { xgalOD, achromOD } = computeOpticalMaps(rgba, width, height, bgInfo, settings.stainMode);

    // 3. Multi-scale luminance contrast & gradient for brightfield/phase-contrast cell detection
    const diam = clamp(Number(settings.expectedCellDiameterPx) || 20, 8, 90);
    const blurSmallR = clamp(Math.round(diam * 0.08), 1, 3);
    const blurLargeR = clamp(Math.round(diam * 0.55), 5, 28);
    const lumSmall = boxBlurFloat(bgInfo.lum, width, height, blurSmallR);
    const lumLarge = boxBlurFloat(bgInfo.lum, width, height, blurLargeR);
    const gradMag = computeGradientMagnitude(bgInfo.lum, width, height);
    const gradSmooth = boxBlurFloat(gradMag, width, height, clamp(Math.round(diam * 0.16), 2, 6));

    // Sensitivity maps [0..1] -> thresholds (higher sensitivity = lower thresholds)
    const sens = clamp(Number(settings.cellSensitivity) ?? 0.5, 0, 1);
    const achromThr = 0.065 - sens * 0.045; // 0.065 (strict) -> 0.020 (sensitive), default ~0.0425
    const darkThr = 0.032 - sens * 0.022; // local DoG darkness threshold, default ~0.021
    const haloCutRatio = 0.90 + sens * 0.04; // bright phase-halo boundary cutoff
    const gradGate = 0.016 - sens * 0.008; // texture floor rejecting flat empty well plastic
    const xgalFgFloor = Math.min(0.11, Math.max(0.055, settings.pixelBlueFloor * 0.65));

    const localDark = new Float32Array(n);
    const rawFg = new Uint8Array(n);
    const bfMode = settings.brightfieldMode || 'phase_brightfield';

    for (let i = 0; i < n; i++) {
      const ld = lumLarge[i] - lumSmall[i];
      localDark[i] = ld;
      const xv = xgalOD[i];
      const ac = achromOD[i];
      const refLum = bgInfo.flatLum ? bgInfo.flatLum[i] : bgInfo.bgLum;

      if (bfMode === 'blue_only') {
        if (xv >= xgalFgFloor) rawFg[i] = 1;
      } else if (bfMode === 'transmitted_dark') {
        if (xv >= xgalFgFloor) {
          rawFg[i] = 1;
        } else if (ac >= achromThr && (gradSmooth[i] >= gradGate || ac >= achromThr * 1.9)) {
          rawFg[i] = 1;
        }
      } else {
        // Default: unified phase-contrast + brightfield cell detector
        const isBrightHalo = bgInfo.lum[i] > refLum * haloCutRatio || (ld < -0.042 && xv < 0.08);
        if (xv >= xgalFgFloor) {
          rawFg[i] = 1;
        } else if (!isBrightHalo) {
          const hasTexture = gradSmooth[i] >= gradGate;
          if (ac >= achromThr * 1.45) {
            rawFg[i] = 1;
          } else if (hasTexture && (ac >= achromThr || ld >= darkThr)) {
            rawFg[i] = 1;
          }
        }
      }
    }

    const fg = cleanForegroundMask(rawFg, width, height);

    // 4. Distance transform & smoothed seed-score map
    const dist = chamferDistanceTransform(fg, width, height);
    const distSmoothR = clamp(Math.round(diam * 0.12), 1, 4);
    const distSmooth = boxBlurFloat(dist, width, height, distSmoothR);
    let maxDist = 0;
    for (let i = 0; i < n; i++) {
      if (distSmooth[i] > maxDist) maxDist = distSmooth[i];
    }
    if (maxDist < 1) maxDist = 1;

    const score = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (fg[i]) {
        const nd = distSmooth[i] / maxDist;
        const nk = clamp((localDark[i] + 0.04) / 0.24, 0, 1);
        const nx = clamp(xgalOD[i] / 0.8, 0, 1);
        score[i] = 0.68 * nd + 0.22 * nk + 0.10 * nx;
      }
    }

    // 5. Local maxima seed detection with splitSensitivity-controlled spacing
    const splitSens = clamp(Number(settings.splitSensitivity) ?? 0.52, 0, 1);
    const seedRadius = clamp(Math.round(diam * (0.58 - splitSens * 0.30)), 3, 28);
    const minDistFromEdge = clamp(diam * 0.11, 1.8, 6.0);
    const r2 = seedRadius * seedRadius;

    const candidates = [];
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        if (!fg[i] || dist[i] < minDistFromEdge) continue;
        const sv = score[i];
        if (sv <= 0.04) continue;

        let isMax = true;
        const y0 = Math.max(0, y - seedRadius);
        const y1 = Math.min(height - 1, y + seedRadius);
        const x0 = Math.max(0, x - seedRadius);
        const x1 = Math.min(width - 1, x + seedRadius);
        for (let ny = y0; ny <= y1 && isMax; ny++) {
          const dy = ny - y;
          const dy2 = dy * dy;
          const nrow = ny * width;
          for (let nx = x0; nx <= x1; nx++) {
            const dx = nx - x;
            if (dx * dx + dy2 > r2) continue;
            const ni = nrow + nx;
            if (score[ni] > sv || (score[ni] === sv && ni < i)) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) {
          candidates.push({ x, y, i, score: sv });
        }
      }
    }

    // Enforce minimum seed-to-seed distance greedily from strongest peaks
    candidates.sort((a, b) => b.score - a.score);
    const minSpacing2 = (seedRadius * 1.15) * (seedRadius * 1.15);
    const seeds = [];
    for (const c of candidates) {
      let tooClose = false;
      for (let k = 0; k < seeds.length; k++) {
        const dx = c.x - seeds[k].x;
        const dy = c.y - seeds[k].y;
        if (dx * dx + dy * dy < minSpacing2) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) seeds.push(c);
    }

    // 6. Marker-controlled watershed on foreground guided by bright phase halos + inverse EDT
    const labelMap = new Int32Array(n);
    const heap = new MinHeap(Math.max(256, seeds.length * 8));
    for (let s = 0; s < seeds.length; s++) {
      const lbl = s + 1;
      const idx = seeds[s].i;
      labelMap[idx] = lbl;
      const elev = lumSmall[idx] - 0.28 * (distSmooth[idx] / maxDist);
      heap.push(elev, idx);
    }

    while (heap.size > 0) {
      const idx = heap.popVal();
      const lbl = labelMap[idx];
      const x = idx % width;
      const y = (idx - x) / width;

      // 4-connected propagation
      if (x > 0) {
        const ni = idx - 1;
        if (fg[ni] && labelMap[ni] === 0) {
          labelMap[ni] = lbl;
          heap.push(lumSmall[ni] - 0.28 * (distSmooth[ni] / maxDist), ni);
        }
      }
      if (x < width - 1) {
        const ni = idx + 1;
        if (fg[ni] && labelMap[ni] === 0) {
          labelMap[ni] = lbl;
          heap.push(lumSmall[ni] - 0.28 * (distSmooth[ni] / maxDist), ni);
        }
      }
      if (y > 0) {
        const ni = idx - width;
        if (fg[ni] && labelMap[ni] === 0) {
          labelMap[ni] = lbl;
          heap.push(lumSmall[ni] - 0.28 * (distSmooth[ni] / maxDist), ni);
        }
      }
      if (y < height - 1) {
        const ni = idx + width;
        if (fg[ni] && labelMap[ni] === 0) {
          labelMap[ni] = lbl;
          heap.push(lumSmall[ni] - 0.28 * (distSmooth[ni] / maxDist), ni);
        }
      }
    }

    // Catch any small disconnected foreground islands that did not contain a seed (e.g., small isolated cells)
    let nextLabel = seeds.length + 1;
    const queue = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (fg[i] && labelMap[i] === 0) {
        const lbl = nextLabel++;
        let head = 0;
        let tail = 0;
        labelMap[i] = lbl;
        queue[tail++] = i;
        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % width;
          const cy = (cur - cx) / width;
          if (cx > 0 && fg[cur - 1] && labelMap[cur - 1] === 0) {
            labelMap[cur - 1] = lbl;
            queue[tail++] = cur - 1;
          }
          if (cx < width - 1 && fg[cur + 1] && labelMap[cur + 1] === 0) {
            labelMap[cur + 1] = lbl;
            queue[tail++] = cur + 1;
          }
          if (cy > 0 && fg[cur - width] && labelMap[cur - width] === 0) {
            labelMap[cur - width] = lbl;
            queue[tail++] = cur - width;
          }
          if (cy < height - 1 && fg[cur + width] && labelMap[cur + width] === 0) {
            labelMap[cur + width] = lbl;
            queue[tail++] = cur + width;
          }
        }
      }
    }

    // 7. Extract per-cell morphometrics & SA-β-gal blue intensity measurements
    const numRaw = nextLabel - 1;
    const areas = new Int32Array(numRaw + 1);
    const perimeters = new Int32Array(numRaw + 1);
    const sumX = new Float64Array(numRaw + 1);
    const sumY = new Float64Array(numRaw + 1);
    const sumXgal = new Float64Array(numRaw + 1);
    const maxXgal = new Float32Array(numRaw + 1);
    const bluePx = new Int32Array(numRaw + 1);
    const sumR = new Float64Array(numRaw + 1);
    const sumG = new Float64Array(numRaw + 1);
    const sumB = new Float64Array(numRaw + 1);
    const minX = new Int32Array(numRaw + 1).fill(width);
    const maxX = new Int32Array(numRaw + 1).fill(0);
    const minY = new Int32Array(numRaw + 1).fill(height);
    const maxY = new Int32Array(numRaw + 1).fill(0);
    const touchesBorder = new Uint8Array(numRaw + 1);
    const pixelBlueFloor = Math.max(0.02, Number(settings.pixelBlueFloor) || 0.14);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const lbl = labelMap[i];
        if (lbl === 0) continue;

        areas[lbl]++;
        sumX[lbl] += x;
        sumY[lbl] += y;
        const xv = xgalOD[i];
        sumXgal[lbl] += xv;
        if (xv > maxXgal[lbl]) maxXgal[lbl] = xv;
        if (xv >= pixelBlueFloor) bluePx[lbl]++;

        const p = i * 4;
        sumR[lbl] += rgba[p];
        sumG[lbl] += rgba[p + 1];
        sumB[lbl] += rgba[p + 2];

        if (x < minX[lbl]) minX[lbl] = x;
        if (x > maxX[lbl]) maxX[lbl] = x;
        if (y < minY[lbl]) minY[lbl] = y;
        if (y > maxY[lbl]) maxY[lbl] = y;

        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
          touchesBorder[lbl] = 1;
          perimeters[lbl]++;
        } else if (
          labelMap[i - 1] !== lbl ||
          labelMap[i + 1] !== lbl ||
          labelMap[i - width] !== lbl ||
          labelMap[i + width] !== lbl
        ) {
          perimeters[lbl]++;
        }
      }
    }

    // Filter valid cells & build compact remapping table for labelMap (clean 1..K IDs)
    const minArea = Math.max(8, Math.round(Number(settings.minCellAreaPx) || 38));
    const maxArea = Math.max(minArea + 10, Math.round(Number(settings.maxCellAreaPx) || 12000));
    const remap = new Int32Array(numRaw + 1);
    let validCount = 0;

    for (let lbl = 1; lbl <= numRaw; lbl++) {
      const a = areas[lbl];
      if (a < minArea || a > maxArea) continue;
      if (settings.excludeBorderCells && touchesBorder[lbl]) continue;
      remap[lbl] = ++validCount;
    }

    // Collect per-cell X-gal pixel values for exact median & 90th percentile (perinuclear staining sensitivity)
    const cellXgalBins = new Array(validCount + 1);
    const cellFillPos = new Int32Array(validCount + 1);
    for (let lbl = 1; lbl <= numRaw; lbl++) {
      const id = remap[lbl];
      if (id > 0) {
        cellXgalBins[id] = new Float32Array(areas[lbl]);
      }
    }

    for (let i = 0; i < n; i++) {
      const oldLbl = labelMap[i];
      if (oldLbl === 0) continue;
      const id = remap[oldLbl];
      labelMap[i] = id;
      if (id > 0) {
        cellXgalBins[id][cellFillPos[id]++] = xgalOD[i];
      }
    }

    const umPx = Number(settings.umPerPixel) || 0;
    const areaScaleUm2 = umPx > 0 ? (umPx / scale) * (umPx / scale) : 0;

    const cells = [];
    for (let lbl = 1; lbl <= numRaw; lbl++) {
      const id = remap[lbl];
      if (id === 0) continue;
      const area = areas[lbl];
      const perim = Math.max(1, perimeters[lbl]);
      const vals = cellXgalBins[id];
      vals.sort();
      const medianXgalOD = vals[Math.floor((area - 1) * 0.5)];
      const p90XgalOD = vals[Math.floor((area - 1) * 0.9)];
      const meanXgalOD = sumXgal[lbl] / area;
      const integratedXgalOD = sumXgal[lbl];
      const blueAreaPct = (100 * bluePx[lbl]) / area;
      const equivDiameterPx = 2 * Math.sqrt(area / Math.PI);
      const circularity = clamp((4 * Math.PI * area) / (perim * perim), 0, 1);

      const rawCell = {
        id,
        centroidX: sumX[lbl] / area,
        centroidY: sumY[lbl] / area,
        bbox: {
          x: minX[lbl],
          y: minY[lbl],
          w: maxX[lbl] - minX[lbl] + 1,
          h: maxY[lbl] - minY[lbl] + 1,
        },
        areaPx: area,
        areaUm2: areaScaleUm2 > 0 ? area * areaScaleUm2 : null,
        equivDiameterPx,
        circularity,
        meanXgalOD,
        medianXgalOD,
        p90XgalOD,
        maxXgalOD: maxXgal[lbl],
        integratedXgalOD,
        blueAreaPct,
        meanR: Math.round(sumR[lbl] / area),
        meanG: Math.round(sumG[lbl] / area),
        meanB: Math.round(sumB[lbl] / area),
        touchesBorder: Boolean(touchesBorder[lbl]),
        excluded: false,
      };
      cells.push(classifyCell(rawCell, settings));
    }

    const summary = summarizeCells(cells, width, height, settings, bgInfo);

    return {
      width,
      height,
      origWidth,
      origHeight,
      scale,
      settings,
      bgInfo: {
        bgR: bgInfo.bgR,
        bgG: bgInfo.bgG,
        bgB: bgInfo.bgB,
        bgLum: bgInfo.bgLum,
      },
      rgba,
      xgalOD,
      labelMap,
      cells,
      summary,
    };
  }

  /**
   * Pools multiple Field-of-View (FOV) analysis results belonging to the same well
   * into a unified well-level summary while preserving individual FOV access.
   */
  function poolFovResults(fovResults, settings) {
    const valid = (fovResults || []).filter(Boolean);
    if (valid.length === 0) return null;
    if (valid.length === 1) {
      return {
        ...valid[0].summary,
        fovCount: 1,
      };
    }

    const allCells = [];
    let totalW = 0;
    let totalAreaPx = 0;
    for (const r of valid) {
      totalAreaPx += r.width * r.height;
      totalW += r.width;
      for (const c of r.cells) {
        allCells.push(c);
      }
    }
    const pooled = summarizeCells(allCells, totalW || 1, Math.max(1, Math.round(totalAreaPx / Math.max(1, totalW))), settings || valid[0].settings, valid[0].bgInfo);
    return {
      ...pooled,
      fovCount: valid.length,
    };
  }

  const api = {
    XGAL_WEIGHTS,
    DEFAULT_SETTINGS,
    mergeSettings,
    estimateBackground,
    computeOpticalMaps,
    classifyCell,
    summarizeCells,
    reclassifyResult,
    analyzeImage,
    poolFovResults,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SeneQuant = root.SeneQuant || {};
    root.SeneQuant.CellAnalyzer = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
