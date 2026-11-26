/**
 * SpotSight — Colorimetric Brightfield ELISPOT Image Processing Engine
 *
 * Pure-JavaScript pipeline engineered for EVOS M7000 96-well colorimetric ELISPOT images:
 *  1. Automated circular well membrane ROI detection (inward radial wall-boundary scan + edge inset)
 *  2. Beer-Lambert colorimetric optical density (OD) stain extraction (BCIP/NBT, AEC, TMB, Grayscale)
 *  3. Two-pass ROI-masked illumination / flat-field background subtraction
 *  4. Adaptive thresholding + connected components + marker-controlled watershed splitting of confluent spots
 *  5. Morphological & photometric spot quantification (SFU, area um^2, diameter, circularity, OD, IOD)
 */
(function (root) {
  'use strict';

  const STAIN_PRESETS = {
    bcip_nbt: {
      id: 'bcip_nbt',
      label: 'BCIP / NBT (Purple-Blue)',
      weights: [0.45, 0.45, 0.10],
      description: 'Alkaline phosphatase colorimetric substrate (standard PVDF ELISPOT)',
    },
    aec_red: {
      id: 'aec_red',
      label: 'AEC (Red-Brown)',
      weights: [0.10, 0.50, 0.40],
      description: 'HRP 3-amino-9-ethylcarbazole red substrate',
    },
    tmb_blue: {
      id: 'tmb_blue',
      label: 'TMB (Blue-Cyan)',
      weights: [0.65, 0.25, 0.10],
      description: 'HRP tetramethylbenzidine blue substrate',
    },
    grayscale: {
      id: 'grayscale',
      label: 'Grayscale / Luminance',
      weights: [0.299, 0.587, 0.114],
      description: 'Universal monochrome dark-on-light optical density',
    },
  };

  const DEFAULT_PARAMS = {
    stainPreset: 'bcip_nbt',
    roiMode: 'auto', // 'auto' | 'centered'
    roiMarginPct: 90, // % of detected membrane radius kept inside analysis ROI
    sensitivity: 0.085, // Delta-OD threshold above local background (lower = more sensitive)
    minSpotAreaUm2: 450, // ~24 um equivalent diameter
    maxSpotAreaUm2: 450000, // ~755 um equivalent diameter
    minCircularity: 0.35, // 0..1 (rejects fibers, scratches, edge crescents)
    watershedSplit: true, // Split touching/confluent spots via marker watershed
    splitSensitivity: 0.45, // 0..1 (higher splits closer peaks)
    wellDiameterUm: 6400, // Standard 96-well ELISPOT membrane diameter (6.4 mm)
    tntcCoveragePct: 38, // % ROI coverage above which well is flagged TNTC
    tntcMaxCount: 600, // Spot count above which well is flagged TNTC
  };

  // Precomputed Beer-Lambert optical density lookup table: -log10((v + 1) / 256)
  const OD_LUT = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    OD_LUT[i] = -Math.log10((i + 1) / 256);
  }

  /**
   * Computes Otsu's threshold on a 256-bin histogram.
   */
  function computeOtsuThreshold(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];

    let sumB = 0;
    let wB = 0;
    let maxVar = -1;
    let threshold = 128;

    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const diff = mB - mF;
      const betweenVar = wB * wF * diff * diff;
      if (betweenVar > maxVar) {
        maxVar = betweenVar;
        threshold = t;
      }
    }
    return threshold;
  }

  /**
   * Automatically detects the circular brightfield well membrane inside an EVOS M7000 image.
   * Uses Otsu dark/bright wall separation + inward radial boundary tracing (immune to spots inside well).
   */
  function detectWellROI(rgba, width, height, marginPct = 90) {
    const pixelCount = width * height;
    const lum = new Uint8Array(pixelCount);
    const hist = new Uint32Array(256);

    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const y = (rgba[o] * 77 + rgba[o + 1] * 150 + rgba[o + 2] * 29) >> 8;
      lum[i] = y;
      hist[y]++;
    }

    const otsuT = computeOtsuThreshold(hist, pixelCount);

    let brightSum = 0,
      brightCount = 0;
    let darkSum = 0,
      darkCount = 0;
    for (let i = 0; i < 256; i++) {
      if (i >= otsuT) {
        brightSum += i * hist[i];
        brightCount += hist[i];
      } else {
        darkSum += i * hist[i];
        darkCount += hist[i];
      }
    }

    const meanBright = brightCount ? brightSum / brightCount : 220;
    const meanDark = darkCount ? darkSum / darkCount : 40;
    const darkFraction = darkCount / pixelCount;

    // Check border luminance: if image is already cropped inside the bright membrane, fallback to centered circle
    let borderBright = 0;
    let borderTotal = 0;
    const stepX = Math.max(1, Math.floor(width / 64));
    const stepY = Math.max(1, Math.floor(height / 64));
    for (let x = 0; x < width; x += stepX) {
      if (lum[x] >= otsuT) borderBright++;
      if (lum[(height - 1) * width + x] >= otsuT) borderBright++;
      borderTotal += 2;
    }
    for (let y = 0; y < height; y += stepY) {
      if (lum[y * width] >= otsuT) borderBright++;
      if (lum[y * width + (width - 1)] >= otsuT) borderBright++;
      borderTotal += 2;
    }
    const borderBrightRatio = borderTotal ? borderBright / borderTotal : 0;

    const minDim = Math.min(width, height);
    if (darkFraction < 0.06 || meanBright - meanDark < 28 || borderBrightRatio > 0.72) {
      const detectedRadius = minDim * 0.48;
      return {
        cx: width * 0.5,
        cy: height * 0.5,
        detectedRadius,
        radius: detectedRadius * (marginPct / 100),
        method: 'centered-fallback',
        contrast: meanBright - meanDark,
      };
    }

    // Estimate rough membrane center from bright pixels (weighted toward interior)
    let sumX = 0,
      sumY = 0,
      cnt = 0;
    const stride = Math.max(1, Math.floor(minDim / 180));
    for (let y = 0; y < height; y += stride) {
      const rowOff = y * width;
      for (let x = 0; x < width; x += stride) {
        if (lum[rowOff + x] >= otsuT) {
          sumX += x;
          sumY += y;
          cnt++;
        }
      }
    }

    let cx = cnt > 0 ? sumX / cnt : width * 0.5;
    let cy = cnt > 0 ? sumY / cnt : height * 0.5;

    // Refine circle boundary by walking INWARD from image edges toward (cx, cy) along 72 rays.
    // Walking inward hits the dark well wall first and finds the exact wall-to-membrane edge,
    // completely unaffected by dark ELISPOT spots inside the membrane.
    const midThresh = meanDark + (meanBright - meanDark) * 0.45;
    const numRays = 72;
    const maxRayDist = Math.hypot(width, height) * 0.6;
    const boundaryPts = [];

    for (let k = 0; k < numRays; k++) {
      const angle = (k * 2 * Math.PI) / numRays;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);

      // Compute distance from (cx, cy) to image boundary along (dx, dy)
      let tMax = maxRayDist;
      if (dx > 1e-6) tMax = Math.min(tMax, (width - 2 - cx) / dx);
      else if (dx < -1e-6) tMax = Math.min(tMax, (1 - cx) / dx);
      if (dy > 1e-6) tMax = Math.min(tMax, (height - 2 - cy) / dy);
      else if (dy < -1e-6) tMax = Math.min(tMax, (1 - cy) / dy);
      if (tMax < 10) continue;

      // Require starting in dark border region, then find sustained bright membrane entry
      let consecutiveBright = 0;
      let hitR = -1;
      for (let r = Math.floor(tMax); r >= 8; r--) {
        const px = Math.round(cx + dx * r);
        const py = Math.round(cy + dy * r);
        if (px < 0 || px >= width || py < 0 || py >= height) continue;
        if (lum[py * width + px] >= midThresh) {
          consecutiveBright++;
          if (consecutiveBright >= 4) {
            hitR = r + 3;
            break;
          }
        } else {
          consecutiveBright = 0;
        }
      }

      if (hitR > minDim * 0.18 && hitR < tMax - 2) {
        boundaryPts.push({
          angle,
          r: hitR,
          x: cx + dx * hitR,
          y: cy + dy * hitR,
        });
      }
    }

    let detectedRadius = Math.sqrt(brightCount / Math.PI);

    if (boundaryPts.length >= 16) {
      // Algebraic circle fit (Kasa method) with 1 round of outlier rejection
      const fitCircle = (pts) => {
        let sx = 0,
          sy = 0,
          sxx = 0,
          syy = 0,
          sxy = 0,
          sxxx = 0,
          syyy = 0,
          sxxy = 0,
          sxyy = 0;
        const n = pts.length;
        for (const p of pts) {
          const x = p.x;
          const y = p.y;
          const xx = x * x;
          const yy = y * y;
          sx += x;
          sy += y;
          sxx += xx;
          syy += yy;
          sxy += x * y;
          sxxx += xx * x;
          syyy += yy * y;
          sxxy += xx * y;
          sxyy += x * yy;
        }
        const C = n * sxx - sx * sx;
        const D = n * sxy - sx * sy;
        const E = n * sxxx + n * sxyy - (sxx + syy) * sx;
        const G = n * syy - sy * sy;
        const H = n * sxxy + n * syyy - (sxx + syy) * sy;
        const denom = 2 * (C * G - D * D);
        if (Math.abs(denom) < 1e-6) return null;
        const a = (E * G - D * H) / denom;
        const b = (C * H - D * E) / denom;
        let rSum = 0;
        for (const p of pts) rSum += Math.hypot(p.x - a, p.y - b);
        return { cx: a, cy: b, r: rSum / n };
      };

      let fit = fitCircle(boundaryPts);
      if (fit && Number.isFinite(fit.r) && fit.r > minDim * 0.2 && fit.r < minDim * 0.6) {
        // Reject boundary outliers (> 6% radial deviation from initial circle fit)
        const residuals = boundaryPts.map((p) => Math.abs(Math.hypot(p.x - fit.cx, p.y - fit.cy) - fit.r));
        const sortedRes = [...residuals].sort((a, b) => a - b);
        const medRes = sortedRes[Math.floor(sortedRes.length / 2)];
        const tol = Math.max(fit.r * 0.05, medRes * 2.5, 3);
        const inliers = boundaryPts.filter((_, i) => residuals[i] <= tol);
        if (inliers.length >= 12) {
          const refined = fitCircle(inliers);
          if (refined && Number.isFinite(refined.r)) fit = refined;
        }
        cx = Math.max(width * 0.15, Math.min(width * 0.85, fit.cx));
        cy = Math.max(height * 0.15, Math.min(height * 0.85, fit.cy));
        detectedRadius = Math.max(minDim * 0.2, Math.min(minDim * 0.52, fit.r));
      }
    }

    return {
      cx,
      cy,
      detectedRadius,
      radius: detectedRadius * (marginPct / 100),
      method: 'auto-radial',
      contrast: meanBright - meanDark,
    };
  }

  /**
   * Separable horizontal + vertical box blur (O(W*H) regardless of radius).
   */
  function boxBlurSeparable(src, dst, tmp, width, height, radius) {
    const r = Math.max(1, Math.floor(radius));
    const diam = 2 * r + 1;
    const inv = 1 / diam;

    // Horizontal pass
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let acc = src[row] * (r + 1);
      for (let x = 1; x <= r; x++) {
        acc += src[row + Math.min(x, width - 1)];
      }
      tmp[row] = acc * inv;
      for (let x = 1; x < width; x++) {
        const addIdx = Math.min(x + r, width - 1);
        const subIdx = Math.max(x - r - 1, 0);
        acc += src[row + addIdx] - src[row + subIdx];
        tmp[row + x] = acc * inv;
      }
    }

    // Vertical pass
    for (let x = 0; x < width; x++) {
      let acc = tmp[x] * (r + 1);
      for (let y = 1; y <= r; y++) {
        acc += tmp[Math.min(y, height - 1) * width + x];
      }
      dst[x] = acc * inv;
      for (let y = 1; y < height; y++) {
        const addY = Math.min(y + r, height - 1);
        const subY = Math.max(y - r - 1, 0);
        acc += tmp[addY * width + x] - tmp[subY * width + x];
        dst[y * width + x] = acc * inv;
      }
    }
  }

  /**
   * Masked Gaussian-like blur (2-pass separable box blur with mask normalization so dark exterior
   * pixels outside the well ROI never bleed into background illumination estimates).
   */
  function maskedSmoothBackground(od, mask, width, height, radius) {
    const n = width * height;
    const numA = new Float32Array(n);
    const numB = new Float32Array(n);
    const denA = new Float32Array(n);
    const denB = new Float32Array(n);
    const tmp = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      if (mask[i]) {
        numA[i] = od[i];
        denA[i] = 1;
      }
    }

    boxBlurSeparable(numA, numB, tmp, width, height, radius);
    boxBlurSeparable(numB, numA, tmp, width, height, radius);

    boxBlurSeparable(denA, denB, tmp, width, height, radius);
    boxBlurSeparable(denB, denA, tmp, width, height, radius);

    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = denA[i] > 1e-4 ? numA[i] / denA[i] : 0;
    }
    return { bg: out, weight: denA };
  }

  /**
   * Fast 3x3 Gaussian smoothing [1,2,1]/4 separable.
   */
  function smooth3x3(src, width, height) {
    const n = width * height;
    const tmp = new Float32Array(n);
    const out = new Float32Array(n);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      tmp[row] = (src[row] * 3 + src[row + Math.min(1, width - 1)]) * 0.25;
      for (let x = 1; x < width - 1; x++) {
        tmp[row + x] = (src[row + x - 1] + 2 * src[row + x] + src[row + x + 1]) * 0.25;
      }
      if (width > 1) {
        tmp[row + width - 1] = (src[row + width - 2] + src[row + width - 1] * 3) * 0.25;
      }
    }

    for (let x = 0; x < width; x++) {
      out[x] = (tmp[x] * 3 + tmp[Math.min(1, height - 1) * width + x]) * 0.25;
      for (let y = 1; y < height - 1; y++) {
        out[y * width + x] = (tmp[(y - 1) * width + x] + 2 * tmp[y * width + x] + tmp[(y + 1) * width + x]) * 0.25;
      }
      if (height > 1) {
        out[(height - 1) * width + x] =
          (tmp[(height - 2) * width + x] + tmp[(height - 1) * width + x] * 3) * 0.25;
      }
    }
    return out;
  }

  /**
   * Computes approximate Chamfer distance transform inside a local component binary mask.
   */
  function computeDistanceTransform(mask, w, h) {
    const dist = new Float32Array(w * h);
    const INF = 1e6;
    for (let i = 0; i < w * h; i++) {
      dist[i] = mask[i] ? INF : 0;
    }
    // Forward pass
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (!mask[idx]) continue;
        let d = x === 0 || y === 0 ? 1 : dist[idx];
        if (x > 0) d = Math.min(d, dist[idx - 1] + 1);
        if (y > 0) d = Math.min(d, dist[idx - w] + 1);
        if (x > 0 && y > 0) d = Math.min(d, dist[idx - w - 1] + 1.414);
        if (x < w - 1 && y > 0) d = Math.min(d, dist[idx - w + 1] + 1.414);
        dist[idx] = d;
      }
    }
    // Backward pass
    for (let y = h - 1; y >= 0; y--) {
      for (let x = w - 1; x >= 0; x--) {
        const idx = y * w + x;
        if (!mask[idx]) continue;
        let d = x === w - 1 || y === h - 1 ? 1 : dist[idx];
        if (x < w - 1) d = Math.min(d, dist[idx + 1] + 1);
        if (y < h - 1) d = Math.min(d, dist[idx + w] + 1);
        if (x < w - 1 && y < h - 1) d = Math.min(d, dist[idx + w + 1] + 1.414);
        if (x > 0 && y < h - 1) d = Math.min(d, dist[idx + w - 1] + 1.414);
        dist[idx] = d;
      }
    }
    return dist;
  }

  /**
   * Max-heap priority queue for fast marker-controlled watershed flooding.
   */
  class MaxHeap {
    constructor() {
      this.keys = [];
      this.vals = [];
    }
    get size() {
      return this.keys.length;
    }
    push(key, val) {
      let i = this.keys.length;
      this.keys.push(key);
      this.vals.push(val);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.keys[p] >= this.keys[i]) break;
        const tk = this.keys[p];
        const tv = this.vals[p];
        this.keys[p] = this.keys[i];
        this.vals[p] = this.vals[i];
        this.keys[i] = tk;
        this.vals[i] = tv;
        i = p;
      }
    }
    pop() {
      const topVal = this.vals[0];
      const lastK = this.keys.pop();
      const lastV = this.vals.pop();
      if (this.keys.length > 0) {
        this.keys[0] = lastK;
        this.vals[0] = lastV;
        let i = 0;
        const n = this.keys.length;
        while (true) {
          let largest = i;
          const l = (i << 1) + 1;
          const r = l + 1;
          if (l < n && this.keys[l] > this.keys[largest]) largest = l;
          if (r < n && this.keys[r] > this.keys[largest]) largest = r;
          if (largest === i) break;
          const tk = this.keys[i];
          const tv = this.vals[i];
          this.keys[i] = this.keys[largest];
          this.vals[i] = this.vals[largest];
          this.keys[largest] = tk;
          this.vals[largest] = tv;
          i = largest;
        }
      }
      return topVal;
    }
  }

  /**
   * Splits a single touching/confluent connected component into sub-spots via marker-controlled watershed.
   * Returns a sub-label Uint16Array of size (bw * bh) where 0 = background, 1..K = split spot IDs,
   * or null if the component represents a single unsplit spot.
   */
  function splitComponentWatershed(compPixels, fullWidth, smoothSignal, minX, minY, bw, bh, minPeakDist, splitSensitivity) {
    const n = bw * bh;
    const mask = new Uint8Array(n);
    const localSig = new Float32Array(n);
    let maxSig = 0;

    for (let i = 0; i < compPixels.length; i++) {
      const gIdx = compPixels[i];
      const gx = gIdx % fullWidth;
      const gy = (gIdx - gx) / fullWidth;
      const lIdx = (gy - minY) * bw + (gx - minX);
      mask[lIdx] = 1;
      const s = smoothSignal[gIdx];
      localSig[lIdx] = s;
      if (s > maxSig) maxSig = s;
    }

    if (maxSig <= 0) return null;

    // Distance transform identifies component thickness; do not watershed-split thin hair/fiber artifacts
    const dist = computeDistanceTransform(mask, bw, bh);
    let maxDist = 0;
    for (let i = 0; i < n; i++) {
      if (dist[i] > maxDist) maxDist = dist[i];
    }
    const diag = Math.hypot(bw, bh);
    const fillRatio = compPixels.length / Math.max(1, bw * bh);
    if (maxDist < 2.2 || (diag > 14 && (2 * maxDist) / diag < 0.24 && fillRatio < 0.32)) {
      return null;
    }

    // Blend single-pass smoothed OD signal with gentle distance transform (breaks saturated plateaus without swallowing dimmer neighbors)
    const score = new Float32Array(n);
    const invSig = 1 / maxSig;
    const invDist = 1 / maxDist;
    for (let i = 0; i < n; i++) {
      if (mask[i]) {
        score[i] = 0.90 * (localSig[i] * invSig) + 0.10 * (dist[i] * invDist);
      }
    }

    // Find strict/plateau local maxima in a (2*r+1) window
    const peakWin = Math.max(1, Math.min(2, Math.round(minPeakDist * 0.45)));
    const candidates = [];
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const idx = y * bw + x;
        if (!mask[idx]) continue;
        const val = score[idx];
        if (val < 0.06) continue;

        let isMax = true;
        const y0 = Math.max(0, y - peakWin);
        const y1 = Math.min(bh - 1, y + peakWin);
        const x0 = Math.max(0, x - peakWin);
        const x1 = Math.min(bw - 1, x + peakWin);

        for (let ny = y0; ny <= y1 && isMax; ny++) {
          const row = ny * bw;
          for (let nx = x0; nx <= x1; nx++) {
            const nIdx = row + nx;
            if (nIdx === idx) continue;
            if (score[nIdx] > val) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) {
          candidates.push({ x, y, idx, val });
        }
      }
    }

    if (candidates.length < 2) return null;

    // Sort strongest peaks first and suppress peaks that are too close or lack a true valley/saddle
    candidates.sort((a, b) => b.val - a.val);
    const minDistSq = minPeakDist * minPeakDist;
    // Higher splitSensitivity -> lower valley depth required to accept a split
    const minValleyRatio = 0.02 + (1 - Math.max(0, Math.min(1, splitSensitivity))) * 0.11;

    const peaks = [];
    for (const c of candidates) {
      let keep = true;
      for (const p of peaks) {
        const dx = c.x - p.x;
        const dy = c.y - p.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minDistSq) {
          keep = false;
          break;
        }
        // Check straight-line profile between candidate peak and accepted peak for a saddle dip
        const steps = Math.max(4, Math.ceil(Math.sqrt(dSq)));
        let minLineVal = Math.min(c.val, p.val);
        for (let s = 1; s < steps; s++) {
          const sx = Math.round(p.x + (dx * s) / steps);
          const sy = Math.round(p.y + (dy * s) / steps);
          const v = score[sy * bw + sx];
          if (v < minLineVal) minLineVal = v;
        }
        const weakerPeak = Math.min(c.val, p.val);
        const dipDepth = (weakerPeak - minLineVal) / Math.max(weakerPeak, 1e-5);
        if (dipDepth < minValleyRatio) {
          keep = false;
          break;
        }
      }
      if (keep) {
        peaks.push(c);
        if (peaks.length >= 64) break;
      }
    }

    if (peaks.length < 2) return null;

    // Marker-controlled watershed flooding in descending score order
    const subLabels = new Uint16Array(n);
    const heap = new MaxHeap();

    for (let i = 0; i < peaks.length; i++) {
      const label = i + 1;
      subLabels[peaks[i].idx] = label;
      heap.push(score[peaks[i].idx], peaks[i].idx);
    }

    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];

    while (heap.size > 0) {
      const curIdx = heap.pop();
      const label = subLabels[curIdx];
      const cx = curIdx % bw;
      const cy = (curIdx - cx) / bw;

      for (let d = 0; d < 8; d++) {
        const nx = cx + dirs[d][0];
        const ny = cy + dirs[d][1];
        if (nx < 0 || nx >= bw || ny < 0 || ny >= bh) continue;
        const nIdx = ny * bw + nx;
        if (!mask[nIdx] || subLabels[nIdx] !== 0) continue;
        subLabels[nIdx] = label;
        heap.push(score[nIdx], nIdx);
      }
    }

    return { subLabels, count: peaks.length };
  }

  /**
   * Computes median and MAD (median absolute deviation) of an array of numbers.
   */
  function medianAndMAD(values) {
    if (!values.length) return { median: 0, mad: 0 };
    const sorted = Float32Array.from(values).sort();
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
    const devs = new Float32Array(sorted.length);
    for (let i = 0; i < sorted.length; i++) {
      devs[i] = Math.abs(sorted[i] - median);
    }
    devs.sort();
    const mad = devs.length % 2 ? devs[mid] : 0.5 * (devs[mid - 1] + devs[mid]);
    return { median, mad };
  }

  /**
   * Main well analysis pipeline.
   *
   * @param {Object} imageData - { width, height, rgba: Uint8ClampedArray }
   * @param {Object} userParams - Analysis parameter overrides (merged with DEFAULT_PARAMS)
   * @param {Object|null} customRoi - Optional manual ROI override { cx, cy, radius, detectedRadius }
   * @returns {Object} Full analysis result including ROI, spots array, well summary metrics, and compact signal preview.
   */
  function analyzeWellImage(imageData, userParams = {}, customRoi = null) {
    const params = { ...DEFAULT_PARAMS, ...userParams };
    const { width, height, rgba } = imageData;
    const n = width * height;

    // 1. Determine Circular Well ROI
    let roi;
    if (customRoi && Number.isFinite(customRoi.cx) && Number.isFinite(customRoi.cy) && customRoi.radius > 10) {
      roi = {
        cx: customRoi.cx,
        cy: customRoi.cy,
        radius: customRoi.radius,
        detectedRadius: customRoi.detectedRadius || customRoi.radius / Math.max(0.5, params.roiMarginPct / 100),
        method: 'manual',
      };
    } else if (params.roiMode === 'centered') {
      const detR = Math.min(width, height) * 0.48;
      roi = {
        cx: width * 0.5,
        cy: height * 0.5,
        detectedRadius: detR,
        radius: detR * (params.roiMarginPct / 100),
        method: 'centered',
      };
    } else {
      roi = detectWellROI(rgba, width, height, params.roiMarginPct);
    }

    // Physical calibration (um per pixel based on standard 6.4 mm 96-well diameter)
    const umPerPx = params.wellDiameterUm / Math.max(20, 2 * roi.detectedRadius);
    const pxAreaUm2 = umPerPx * umPerPx;

    // Build circular ROI mask
    const roiMask = new Uint8Array(n);
    const rSq = roi.radius * roi.radius;
    let roiPixelCount = 0;
    const yMinRoi = Math.max(0, Math.floor(roi.cy - roi.radius));
    const yMaxRoi = Math.min(height - 1, Math.ceil(roi.cy + roi.radius));
    const xMinRoi = Math.max(0, Math.floor(roi.cx - roi.radius));
    const xMaxRoi = Math.min(width - 1, Math.ceil(roi.cx + roi.radius));

    for (let y = yMinRoi; y <= yMaxRoi; y++) {
      const dy = y - roi.cy;
      const dySq = dy * dy;
      const row = y * width;
      for (let x = xMinRoi; x <= xMaxRoi; x++) {
        const dx = x - roi.cx;
        if (dx * dx + dySq <= rSq) {
          roiMask[row + x] = 1;
          roiPixelCount++;
        }
      }
    }

    // 2. Colorimetric Stain Optical Density extraction
    const preset = STAIN_PRESETS[params.stainPreset] || STAIN_PRESETS.bcip_nbt;
    const [wR, wG, wB] = preset.weights;
    const od = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      if (!roiMask[i]) continue;
      const o = i * 4;
      od[i] = wR * OD_LUT[rgba[o]] + wG * OD_LUT[rgba[o + 1]] + wB * OD_LUT[rgba[o + 2]];
    }

    // 3. Two-pass ROI-masked local illumination background subtraction
    const bgRadius = Math.max(10, Math.min(48, Math.round(roi.radius * 0.12)));
    const pass1 = maskedSmoothBackground(od, roiMask, width, height, bgRadius);

    // Exclude prominent dark spot pixels before pass 2 so dense spots don't pull down local background
    const memMask = new Uint8Array(n);
    let memCount = 0;
    for (let i = 0; i < n; i++) {
      if (roiMask[i] && od[i] - pass1.bg[i] < Math.max(0.045, params.sensitivity * 0.7)) {
        memMask[i] = 1;
        memCount++;
      }
    }

    let bg = pass1.bg;
    if (memCount > roiPixelCount * 0.15) {
      const pass2 = maskedSmoothBackground(od, memMask, width, height, bgRadius);
      bg = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        if (!roiMask[i]) continue;
        bg[i] = pass2.weight[i] > 0.08 ? pass2.bg[i] : pass1.bg[i];
      }
    }

    // Compute local background-subtracted delta-OD signal
    const signal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (roiMask[i]) {
        const diff = od[i] - bg[i];
        signal[i] = diff > 0 ? diff : 0;
      }
    }

    const smoothSignal = smooth3x3(signal, width, height);

    // Estimate membrane noise floor inside background pixels
    const sampleStep = Math.max(1, Math.floor(roiPixelCount / 4000));
    const bgSamples = [];
    for (let i = 0; i < n; i += sampleStep) {
      if (memMask[i]) bgSamples.push(smoothSignal[i]);
    }
    const noiseStats = medianAndMAD(bgSamples);
    const noiseSigma = noiseStats.mad * 1.4826;
    const effectiveThreshold = Math.max(params.sensitivity, noiseStats.median + 2.2 * noiseSigma);

    // 4. Connected-component labeling (8-connected) on thresholded foreground inside ROI
    const fgMask = new Uint8Array(n);
    let fgPixelCount = 0;
    for (let i = 0; i < n; i++) {
      if (roiMask[i] && smoothSignal[i] >= effectiveThreshold) {
        fgMask[i] = 1;
        fgPixelCount++;
      }
    }

    const visited = new Uint8Array(n);
    const queue = new Int32Array(Math.max(16, fgPixelCount));
    const minAreaPx = Math.max(3, params.minSpotAreaUm2 / pxAreaUm2);
    const maxAreaPx = Math.max(minAreaPx + 1, params.maxSpotAreaUm2 / pxAreaUm2);
    const minSpotRadiusPx = Math.sqrt(minAreaPx / Math.PI);
    const minPeakDist = Math.max(
      2.5,
      minSpotRadiusPx * (1.85 - Math.max(0, Math.min(1, params.splitSensitivity)) * 0.85)
    );
    const minSplitAreaPx = Math.max(14, minAreaPx * 2.1);

    const spots = [];
    let nextSpotId = 1;
    let totalAcceptedAreaPx = 0;

    // Helper to measure & validate one spot given its list of global pixel indices
    const evaluateSpotPixels = (pixels, wasSplit) => {
      const areaPx = pixels.length;
      if (areaPx < minAreaPx || areaPx > maxAreaPx) return;

      let sumX = 0,
        sumY = 0,
        sumW = 0;
      let sumOD = 0,
        peakOD = 0;
      let minX = width,
        minY = height,
        maxX = 0,
        maxY = 0;

      // Mark membership in a small local box for exact 4-edge Crofton perimeter calculation
      for (let i = 0; i < areaPx; i++) {
        const gIdx = pixels[i];
        const x = gIdx % width;
        const y = (gIdx - x) / width;
        const s = signal[gIdx];
        const w = Math.max(s, 1e-4);
        sumX += x * w;
        sumY += y * w;
        sumW += w;
        sumOD += s;
        if (s > peakOD) peakOD = s;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const localMask = new Uint8Array(bw * bh);
      for (let i = 0; i < areaPx; i++) {
        const gIdx = pixels[i];
        const x = gIdx % width;
        const y = (gIdx - x) / width;
        localMask[(y - minY) * bw + (x - minX)] = 1;
      }

      // Count exposed 4-connected pixel edges -> Crofton perimeter P = edges * (pi / 4)
      let exposedEdges = 0;
      for (let i = 0; i < areaPx; i++) {
        const gIdx = pixels[i];
        const lx = (gIdx % width) - minX;
        const ly = (gIdx - (gIdx % width)) / width - minY;
        const lIdx = ly * bw + lx;
        if (lx === 0 || !localMask[lIdx - 1]) exposedEdges++;
        if (lx === bw - 1 || !localMask[lIdx + 1]) exposedEdges++;
        if (ly === 0 || !localMask[lIdx - bw]) exposedEdges++;
        if (ly === bh - 1 || !localMask[lIdx + bw]) exposedEdges++;
      }

      const perimeterPx = Math.max(1, exposedEdges * (Math.PI / 4));
      const circularity = Math.min(1, (4 * Math.PI * areaPx) / (perimeterPx * perimeterPx));
      if (circularity < params.minCircularity) return;

      const areaUm2 = areaPx * pxAreaUm2;
      const diameterUm = 2 * Math.sqrt(areaUm2 / Math.PI);
      const cx = sumX / sumW;
      const cy = sumY / sumW;
      const eqRadiusPx = Math.sqrt(areaPx / Math.PI);

      totalAcceptedAreaPx += areaPx;
      spots.push({
        id: nextSpotId++,
        x: cx,
        y: cy,
        radiusPx: eqRadiusPx,
        areaPx,
        areaUm2,
        diameterUm,
        meanOD: sumOD / areaPx,
        peakOD,
        iod: sumOD * pxAreaUm2, // Integrated Optical Density weighted by physical area (OD * um^2)
        circularity,
        bbox: { minX, minY, maxX, maxY },
        split: wasSplit,
        manual: false,
      });
    };

    const neighborOffsets = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];

    for (let y = yMinRoi; y <= yMaxRoi; y++) {
      const row = y * width;
      for (let x = xMinRoi; x <= xMaxRoi; x++) {
        const startIdx = row + x;
        if (!fgMask[startIdx] || visited[startIdx]) continue;

        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = startIdx;
        visited[startIdx] = 1;

        let minX = x,
          maxX = x,
          minY = y,
          maxY = y;

        while (qHead < qTail) {
          const cur = queue[qHead++];
          const cx = cur % width;
          const cy = (cur - cx) / width;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (let d = 0; d < 8; d++) {
            const nx = cx + neighborOffsets[d][0];
            const ny = cy + neighborOffsets[d][1];
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const nIdx = ny * width + nx;
            if (fgMask[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue[qTail++] = nIdx;
            }
          }
        }

        const compPixels = queue.subarray(0, qTail);
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;

        if (params.watershedSplit && compPixels.length >= minSplitAreaPx && bw >= 5 && bh >= 5) {
          const splitRes = splitComponentWatershed(
            compPixels,
            width,
            smoothSignal,
            minX,
            minY,
            bw,
            bh,
            minPeakDist,
            params.splitSensitivity
          );
          if (splitRes && splitRes.count >= 2) {
            const buckets = Array.from({ length: splitRes.count + 1 }, () => []);
            for (let i = 0; i < compPixels.length; i++) {
              const gIdx = compPixels[i];
              const gx = gIdx % width;
              const gy = (gIdx - gx) / width;
              const lbl = splitRes.subLabels[(gy - minY) * bw + (gx - minX)];
              if (lbl > 0) buckets[lbl].push(gIdx);
            }
            for (let lbl = 1; lbl <= splitRes.count; lbl++) {
              if (buckets[lbl].length > 0) {
                evaluateSpotPixels(buckets[lbl], true);
              }
            }
            continue;
          }
        }

        evaluateSpotPixels(compPixels, false);
      }
    }

    // 5. Well-level summary metrics
    const count = spots.length;
    const coveragePct = roiPixelCount > 0 ? (totalAcceptedAreaPx / roiPixelCount) * 100 : 0;
    const rawFgCoveragePct = roiPixelCount > 0 ? (fgPixelCount / roiPixelCount) * 100 : 0;
    const isTNTC = rawFgCoveragePct >= params.tntcCoveragePct || count >= params.tntcMaxCount;

    let meanAreaUm2 = 0;
    let medianAreaUm2 = 0;
    let meanDiameterUm = 0;
    let meanOD = 0;
    let totalIOD = 0;

    if (count > 0) {
      const areas = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        areas[i] = spots[i].areaUm2;
        meanAreaUm2 += spots[i].areaUm2;
        meanDiameterUm += spots[i].diameterUm;
        meanOD += spots[i].meanOD;
        totalIOD += spots[i].iod;
      }
      meanAreaUm2 /= count;
      meanDiameterUm /= count;
      meanOD /= count;
      areas.sort();
      const mid = count >> 1;
      medianAreaUm2 = count % 2 ? areas[mid] : 0.5 * (areas[mid - 1] + areas[mid]);
    }

    // Quantize signal map to Uint8 (0..255) for optional interactive heatmap visualization in Inspector
    const signalPreview = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (roiMask[i]) {
        signalPreview[i] = Math.min(255, Math.round((smoothSignal[i] / 0.55) * 255));
      }
    }

    return {
      width,
      height,
      roi,
      umPerPx,
      effectiveThreshold,
      noiseSigma,
      spots,
      signalPreview,
      metrics: {
        spotCount: count,
        meanAreaUm2,
        medianAreaUm2,
        meanDiameterUm,
        meanOD,
        totalIOD,
        coveragePct,
        rawFgCoveragePct,
        isTNTC,
      },
    };
  }

  /**
   * Recomputes summary metrics for a well after manual spot additions or removals.
   */
  function summarizeSpots(spots, roiRadius, umPerPx, params = DEFAULT_PARAMS) {
    const count = spots.length;
    const roiAreaUm2 = Math.PI * roiRadius * roiRadius * umPerPx * umPerPx;
    let sumArea = 0;
    let sumDiam = 0;
    let sumOD = 0;
    let totalIOD = 0;
    const areas = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const s = spots[i];
      areas[i] = s.areaUm2;
      sumArea += s.areaUm2;
      sumDiam += s.diameterUm;
      sumOD += s.meanOD;
      totalIOD += s.iod;
    }

    let medianAreaUm2 = 0;
    if (count > 0) {
      areas.sort();
      const mid = count >> 1;
      medianAreaUm2 = count % 2 ? areas[mid] : 0.5 * (areas[mid - 1] + areas[mid]);
    }

    const coveragePct = roiAreaUm2 > 0 ? (sumArea / roiAreaUm2) * 100 : 0;
    const isTNTC = coveragePct >= (params.tntcCoveragePct || 38) || count >= (params.tntcMaxCount || 600);

    return {
      spotCount: count,
      meanAreaUm2: count ? sumArea / count : 0,
      medianAreaUm2,
      meanDiameterUm: count ? sumDiam / count : 0,
      meanOD: count ? sumOD / count : 0,
      totalIOD,
      coveragePct,
      isTNTC,
    };
  }

  const api = {
    STAIN_PRESETS,
    DEFAULT_PARAMS,
    detectWellROI,
    analyzeWellImage,
    summarizeSpots,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SpotSight = root.SpotSight || {};
    root.SpotSight.ImageProcessor = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
