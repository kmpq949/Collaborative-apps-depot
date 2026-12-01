/**
 * BlotQuant — Image Operations, Polarity Detection, Deskew, and Display LUT Engine
 *
 * Strictly separates raw quantitative pixel arrays (unmodified Float64 intensities)
 * from display rendering (contrast, gamma, invert, false-color LUTs, saturation overlay).
 */
(function (root) {
  'use strict';

  /**
   * Extracts a Float64Array channel from a raw image object.
   * channel: 'gray' | 'red' | 'green' | 'blue'
   */
  function extractChannel(rawImage, channel) {
    const ch = channel || 'gray';
    if (ch !== 'gray' && rawImage.rawChannels) {
      if (ch === 'red' && rawImage.rawChannels.r) return rawImage.rawChannels.r;
      if (ch === 'green' && rawImage.rawChannels.g) return rawImage.rawChannels.g;
      if (ch === 'blue' && rawImage.rawChannels.b) return rawImage.rawChannels.b;
    }
    if (rawImage.rawGray) return rawImage.rawGray;

    const pixelCount = rawImage.width * rawImage.height;
    const out = new Float64Array(pixelCount);
    const rgba = rawImage.rgba;
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      if (ch === 'red') out[i] = rgba[o];
      else if (ch === 'green') out[i] = rgba[o + 1];
      else if (ch === 'blue') out[i] = rgba[o + 2];
      else out[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
    }
    return out;
  }

  /**
   * Computes sorted quantile samples from a Float64Array (subsampled for speed on large blots).
   */
  function computeDistributionStats(gray, roi, width, height) {
    const x0 = roi ? Math.max(0, Math.floor(roi.x)) : 0;
    const y0 = roi ? Math.max(0, Math.floor(roi.y)) : 0;
    const x1 = roi ? Math.min(width, Math.ceil(roi.x + roi.w)) : width;
    const y1 = roi ? Math.min(height, Math.ceil(roi.y + roi.h)) : height;
    const rw = Math.max(1, x1 - x0);
    const rh = Math.max(1, y1 - y0);
    const total = rw * rh;
    const stride = Math.max(1, Math.floor(Math.sqrt(total / 25000)));

    const samples = [];
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;

    for (let y = y0; y < y1; y += stride) {
      const row = y * width;
      for (let x = x0; x < x1; x += stride) {
        const v = gray[row + x];
        samples.push(v);
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
      }
    }

    samples.sort((a, b) => a - b);
    const n = samples.length || 1;
    const q = (p) => samples[Math.min(n - 1, Math.max(0, Math.floor(p * (n - 1))))];

    const p01 = q(0.01);
    const p05 = q(0.05);
    const p25 = q(0.25);
    const median = q(0.5);
    const p75 = q(0.75);
    const p95 = q(0.95);
    const p99 = q(0.99);
    const mean = sum / n;

    return { min, max, mean, median, p01, p05, p25, p75, p95, p99, iqr: p75 - p25 };
  }

  /**
   * Automatically detects whether Western blot bands are:
   *  - 'dark-on-light': classic ECL film / inverted ChemiDoc / HRP / Ponceau (dark bands, bright background)
   *  - 'bright-on-dark': LI-COR fluorescence / raw uninverted CCD chemiluminescence (bright bands, dark background)
   *
   * Uses background median location + tail asymmetry (bands occupy a minority of membrane area,
   * creating a pronounced heavy tail away from the membrane background median).
   */
  function detectPolarity(gray, width, height, maxPossible, roi) {
    const stats = computeDistributionStats(gray, roi, width, height);
    const darkTail = stats.median - stats.p01;
    const brightTail = stats.p99 - stats.median;
    const midPoint = (maxPossible || stats.max || 255) * 0.5;

    // Combine tail prominence (strongest indicator since bands are sparse) and background brightness level
    let score = 0;
    if (darkTail > brightTail * 1.15) score += 2;
    else if (brightTail > darkTail * 1.15) score -= 2;

    if (stats.median > midPoint * 1.1) score += 1;
    else if (stats.median < midPoint * 0.9) score -= 1;

    const polarity = score >= 0 ? 'dark-on-light' : 'bright-on-dark';
    const confidence = Math.min(
      0.99,
      0.55 + 0.44 * (Math.abs(darkTail - brightTail) / Math.max(1e-6, darkTail + brightTail))
    );

    return {
      polarity,
      confidence,
      stats,
    };
  }

  /**
   * Applies geometric transforms (90-deg steps, flips, and fine deskew angle in degrees)
   * using bilinear interpolation with border clamping (preserves native intensity range).
   */
  function transformGray(gray, width, height, opts) {
    const rotate90 = (((opts && opts.rotate90) || 0) % 4 + 4) % 4; // 0, 1, 2, 3 clockwise
    const flipH = Boolean(opts && opts.flipH);
    const flipV = Boolean(opts && opts.flipV);
    const fineAngleDeg = (opts && opts.fineAngleDeg) || 0;

    // Fast path: no transform
    if (rotate90 === 0 && !flipH && !flipV && Math.abs(fineAngleDeg) < 1e-4) {
      return { gray, width, height };
    }

    // Step 1: exact 90-degree rotation + flip (lossless)
    const outW = rotate90 % 2 === 1 ? height : width;
    const outH = rotate90 % 2 === 1 ? width : height;
    const step1 = new Float64Array(outW * outH);

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        let sx = x;
        let sy = y;
        if (flipH) sx = outW - 1 - sx;
        if (flipV) sy = outH - 1 - sy;

        let origX = sx;
        let origY = sy;
        if (rotate90 === 1) {
          origX = sy;
          origY = height - 1 - sx;
        } else if (rotate90 === 2) {
          origX = width - 1 - sx;
          origY = height - 1 - sy;
        } else if (rotate90 === 3) {
          origX = width - 1 - sy;
          origY = sx;
        }
        step1[y * outW + x] = gray[origY * width + origX];
      }
    }

    if (Math.abs(fineAngleDeg) < 1e-4) {
      return { gray: step1, width: outW, height: outH };
    }

    // Step 2: fine deskew rotation around image center via bilinear interpolation
    // Fill out-of-bounds pixels with the image median (membrane background) so edges never create false peaks
    const bgFill = computeDistributionStats(step1, null, outW, outH).median;
    const rad = (-fineAngleDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    const cx = (outW - 1) * 0.5;
    const cy = (outH - 1) * 0.5;

    const out = new Float64Array(outW * outH);
    for (let y = 0; y < outH; y++) {
      const dy = y - cy;
      for (let x = 0; x < outW; x++) {
        const dx = x - cx;
        const sx = cx + dx * cosA - dy * sinA;
        const sy = cy + dx * sinA + dy * cosA;

        if (sx < 0 || sx >= outW - 1 || sy < 0 || sy >= outH - 1) {
          out[y * outW + x] = bgFill;
          continue;
        }
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const fx = sx - x0;
        const fy = sy - y0;
        const row0 = y0 * outW + x0;
        const row1 = row0 + outW;
        const v00 = step1[row0];
        const v10 = step1[row0 + 1];
        const v01 = step1[row1];
        const v11 = step1[row1 + 1];
        out[y * outW + x] =
          (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      }
    }

    return { gray: out, width: outW, height: outH };
  }

  /**
   * Estimates a small deskew angle (-6° to +6°) by maximizing horizontal band alignment
   * (variance of row-averaged signal profile — perfectly horizontal bands produce sharpest horizontal projection peaks).
   */
  function estimateDeskewAngle(gray, width, height, polarity, roi) {
    const x0 = roi ? Math.max(0, Math.floor(roi.x)) : Math.floor(width * 0.08);
    const y0 = roi ? Math.max(0, Math.floor(roi.y)) : Math.floor(height * 0.08);
    const x1 = roi ? Math.min(width, Math.ceil(roi.x + roi.w)) : Math.ceil(width * 0.92);
    const y1 = roi ? Math.min(height, Math.ceil(roi.y + roi.h)) : Math.ceil(height * 0.92);
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw < 20 || rh < 20) return 0;

    // Downsample for fast Radon-like angle scan
    const step = Math.max(1, Math.floor(Math.max(rw, rh) / 220));
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    const sign = polarity === 'dark-on-light' ? -1 : 1;

    let bestAngle = 0;
    let bestScore = -Infinity;

    for (let deg = -6; deg <= 6.001; deg += 0.25) {
      const rad = (deg * Math.PI) / 180;
      const tanA = Math.tan(rad);
      const bins = Math.ceil(rh / step);
      const sums = new Float64Array(bins);
      const counts = new Int32Array(bins);

      for (let y = y0; y < y1; y += step) {
        const row = y * width;
        for (let x = x0; x < x1; x += step) {
          const yRot = y - (x - cx) * tanA;
          const b = Math.floor((yRot - y0) / step);
          if (b >= 0 && b < bins) {
            sums[b] += sign * gray[row + x];
            counts[b]++;
          }
        }
      }

      // Compute gradient energy of horizontal projection (sharper aligned bands -> higher gradient energy)
      let prev = null;
      let gradEnergy = 0;
      for (let b = 0; b < bins; b++) {
        if (counts[b] < 3) continue;
        const mean = sums[b] / counts[b];
        if (prev !== null) {
          const d = mean - prev;
          gradEnergy += d * d;
        }
        prev = mean;
      }

      if (gradEnergy > bestScore) {
        bestScore = gradEnergy;
        bestAngle = deg;
      }
    }

    // Round to nearest 0.1 degree; ignore sub-0.25° jitter
    return Math.abs(bestAngle) < 0.25 ? 0 : Math.round(bestAngle * 10) / 10;
  }

  /**
   * False-color LUT tables (256 x RGB) for Western blot inspection.
   */
  function buildFireLUT() {
    const lut = new Uint8Array(256 * 3);
    const stops = [
      [0, 0, 0, 0],
      [42, 32, 0, 96],
      [96, 130, 0, 145],
      [148, 220, 45, 35],
      [204, 250, 165, 10],
      [255, 255, 255, 240],
    ];
    for (let i = 0; i < 256; i++) {
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let k = 0; k < stops.length - 1; k++) {
        if (i >= stops[k][0] && i <= stops[k + 1][0]) {
          s0 = stops[k];
          s1 = stops[k + 1];
          break;
        }
      }
      const t = s1[0] === s0[0] ? 0 : (i - s0[0]) / (s1[0] - s0[0]);
      lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * t);
      lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * t);
      lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * t);
    }
    return lut;
  }

  function buildViridisLUT() {
    const lut = new Uint8Array(256 * 3);
    const stops = [
      [0, 68, 1, 84],
      [64, 59, 82, 139],
      [128, 33, 145, 140],
      [192, 94, 201, 98],
      [255, 253, 231, 37],
    ];
    for (let i = 0; i < 256; i++) {
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let k = 0; k < stops.length - 1; k++) {
        if (i >= stops[k][0] && i <= stops[k + 1][0]) {
          s0 = stops[k];
          s1 = stops[k + 1];
          break;
        }
      }
      const t = s1[0] === s0[0] ? 0 : (i - s0[0]) / (s1[0] - s0[0]);
      lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * t);
      lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * t);
      lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * t);
    }
    return lut;
  }

  const FIRE_LUT = buildFireLUT();
  const VIRIDIS_LUT = buildViridisLUT();

  /**
   * Renders a Float64 gray image into an 8-bit RGBA display buffer with contrast/gamma/LUT
   * WITHOUT touching the underlying quantitative array.
   */
  function renderDisplayRGBA(gray, width, height, opts) {
    const o = opts || {};
    const maxPossible = o.maxPossible || 255;
    const minVal = o.displayMin != null ? o.displayMin : 0;
    const maxVal = o.displayMax != null ? o.displayMax : maxPossible;
    const gamma = o.gamma || 1.0;
    const lut = o.lut || 'gray'; // 'gray' | 'inverted' | 'fire' | 'viridis' | 'saturation'
    const polarity = o.polarity || 'dark-on-light';
    const highlightSaturation = Boolean(o.highlightSaturation || lut === 'saturation');

    const span = Math.max(1e-6, maxVal - minVal);
    const invGamma = 1 / Math.max(0.15, Math.min(4.0, gamma));
    const n = width * height;
    const rgba = new Uint8ClampedArray(n * 4);

    // Saturation thresholds in raw intensity space
    const satLowThresh = maxPossible * 0.004; // near 0 for dark-on-light clipped bands
    const satHighThresh = maxPossible * 0.996; // near maxPossible for bright-on-dark clipped bands

    for (let i = 0; i < n; i++) {
      const raw = gray[i];
      let norm = (raw - minVal) / span;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      if (gamma !== 1.0) norm = Math.pow(norm, invGamma);

      const idx = Math.round(norm * 255);
      const out = i * 4;

      const isSat =
        highlightSaturation &&
        ((polarity === 'dark-on-light' && raw <= satLowThresh) ||
          (polarity === 'bright-on-dark' && raw >= satHighThresh));

      if (isSat) {
        rgba[out] = 239;
        rgba[out + 1] = 45;
        rgba[out + 2] = 68;
        rgba[out + 3] = 255;
      } else if (lut === 'inverted') {
        const v = 255 - idx;
        rgba[out] = v;
        rgba[out + 1] = v;
        rgba[out + 2] = v;
        rgba[out + 3] = 255;
      } else if (lut === 'fire') {
        const fi = polarity === 'dark-on-light' ? 255 - idx : idx;
        rgba[out] = FIRE_LUT[fi * 3];
        rgba[out + 1] = FIRE_LUT[fi * 3 + 1];
        rgba[out + 2] = FIRE_LUT[fi * 3 + 2];
        rgba[out + 3] = 255;
      } else if (lut === 'viridis') {
        const vi = polarity === 'dark-on-light' ? 255 - idx : idx;
        rgba[out] = VIRIDIS_LUT[vi * 3];
        rgba[out + 1] = VIRIDIS_LUT[vi * 3 + 1];
        rgba[out + 2] = VIRIDIS_LUT[vi * 3 + 2];
        rgba[out + 3] = 255;
      } else {
        rgba[out] = idx;
        rgba[out + 1] = idx;
        rgba[out + 2] = idx;
        rgba[out + 3] = 255;
      }
    }

    return rgba;
  }

  const api = {
    extractChannel,
    computeDistributionStats,
    detectPolarity,
    transformGray,
    estimateDeskewAngle,
    renderDisplayRGBA,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BlotQuant = root.BlotQuant || {};
    root.BlotQuant.ImageOps = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
