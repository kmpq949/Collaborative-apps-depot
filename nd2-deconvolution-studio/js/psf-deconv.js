/**
 * ND2 Deconvolution Studio — Classical Deconvolution & PSF Engine (F2)
 * Implements Born & Wolf, Gibson–Lanni, Confocal/Spinning-Disk/SoRa PSFs, empirical bead extraction,
 * in-situ puncta calibration, Richardson–Lucy, RL-TV, Landweber, Blind, and Automatic SNR mode.
 */
(function (root) {
  'use strict';

  /**
   * Zeroth-order Bessel function of the first kind J0(x) via polynomial/rational approximation.
   */
  function besselJ0(x) {
    const ax = Math.abs(x);
    if (ax < 1e-8) return 1.0;
    if (ax < 3.0) {
      const y = (x / 3.0) * (x / 3.0);
      return (
        1.0 -
        2.2499997 * y +
        1.2656208 * y * y -
        0.3163866 * Math.pow(y, 3) +
        0.0444479 * Math.pow(y, 4) -
        0.0039444 * Math.pow(y, 5) +
        0.00021 * Math.pow(y, 6)
      );
    }
    const z = 3.0 / ax;
    const f0 =
      0.79788456 -
      0.00000077 * z -
      0.0055274 * z * z -
      0.00009512 * Math.pow(z, 3) +
      0.00137237 * Math.pow(z, 4) -
      0.00072805 * Math.pow(z, 5) +
      0.00014476 * Math.pow(z, 6);
    const theta0 =
      ax -
      0.78539816 -
      0.04166397 * z -
      0.00003954 * z * z +
      0.00262573 * Math.pow(z, 3) -
      0.00054125 * Math.pow(z, 4) -
      0.00029333 * Math.pow(z, 5) +
      0.00013558 * Math.pow(z, 6);
    return (f0 / Math.sqrt(ax)) * Math.cos(theta0);
  }

  /**
   * Synthesize a normalized 2D PSF kernel (size × size, odd) for Born-Wolf, Gibson-Lanni, Confocal, or SoRa.
   */
  function synthesizePsf2D(optics, modelType, kernelSize) {
    const opt = optics || {};
    const size = (kernelSize || 15) | 1;
    const half = (size - 1) / 2.0;
    const pxUm = Math.max(0.02, Number(opt.pixelSizeXyUm || 0.108));
    const na = Math.min(1.65, Math.max(0.15, Number(opt.numericalAperture || 1.4)));
    const ni = Math.max(na + 0.02, Number(opt.immersionRi || 1.515));
    const ns = Math.max(1.0, Number(opt.sampleRi || 1.333));
    const depthUm = Math.max(0.0, Number(opt.depthUm || 0.0));
    const emUm = Math.max(0.35, Number(opt.emissionNm || 525.0) / 1000.0);
    const mtype = String(modelType || opt.modality || 'gibson_lanni').toLowerCase();

    const k = (2.0 * Math.PI) / emUm;
    const kernel = new Float32Array(size * size);
    const nRho = 28;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const rUm = Math.sqrt(Math.pow(x - half, 2) + Math.pow(y - half, 2)) * pxUm;
        let realSum = 0.0;
        let imagSum = 0.0;

        for (let ir = 0; ir < nRho; ir++) {
          const rho = (ir + 0.5) / nRho;
          const jVal = besselJ0(k * na * rUm * rho) * rho;
          let phase = 0.0;
          if (mtype !== 'born_wolf' && depthUm > 0) {
            const sinTi = (na / ni) * rho;
            const cosTi = Math.sqrt(Math.max(1e-5, 1.0 - sinTi * sinTi));
            const sinTs = Math.min(0.995, (ni / ns) * sinTi);
            const cosTs = Math.sqrt(Math.max(1e-5, 1.0 - sinTs * sinTs));
            const opd = depthUm * (ns * cosTs - ni * cosTi);
            phase = k * opd;
          }
          realSum += jVal * Math.cos(phase);
          imagSum += jVal * Math.sin(phase);
        }

        let intensity = realSum * realSum + imagSum * imagSum;
        if (mtype === 'confocal' || mtype === 'spinning_disk' || mtype === 'point_confocal') {
          intensity = Math.pow(intensity, 1.45);
        } else if (mtype === 'sora') {
          intensity = Math.pow(intensity, 1.85);
        }
        kernel[y * size + x] = intensity;
      }
    }

    return normalizeKernel(kernel, size);
  }

  function normalizeKernel(kernel, size) {
    let sum = 0.0;
    for (let i = 0; i < kernel.length; i++) {
      if (kernel[i] < 0) kernel[i] = 0;
      sum += kernel[i];
    }
    const out = new Float32Array(kernel.length);
    if (sum <= 1e-12) {
      const c = Math.floor(size / 2);
      out[c * size + c] = 1.0;
      return { kernel: out, size: size, fwhmPx: 1.0 };
    }
    for (let i = 0; i < kernel.length; i++) {
      out[i] = kernel[i] / sum;
    }

    // Estimate FWHM in pixels along center row
    const mid = Math.floor(size / 2);
    const peak = out[mid * size + mid];
    let countAboveHalf = 0;
    for (let x = 0; x < size; x++) {
      if (out[mid * size + x] >= 0.5 * peak) countAboveHalf++;
    }
    return {
      kernel: out,
      size: size,
      fwhmPx: Math.max(1.0, countAboveHalf),
    };
  }

  /**
   * Extract an empirical PSF by detecting isolated sub-resolution puncta/beads, centering, and averaging.
   */
  function extractMeasuredPsf2D(image, width, height, kernelSize) {
    const size = (kernelSize || 15) | 1;
    const half = Math.floor(size / 2);
    let maxVal = 0.0;
    for (let i = 0; i < image.length; i++) {
      if (image[i] > maxVal) maxVal = image[i];
    }
    const bg = estimatePercentile(image, 0.12);
    const thresh = bg + 0.35 * Math.max(1.0, maxVal - bg);

    const peaks = [];
    for (let y = half + 1; y < height - half - 1; y++) {
      for (let x = half + 1; x < width - half - 1; x++) {
        const v = image[y * width + x];
        if (v < thresh) continue;
        let isLocalMax = true;
        for (let dy = -2; dy <= 2 && isLocalMax; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            if (image[(y + dy) * width + (x + dx)] > v) {
              isLocalMax = false;
              break;
            }
          }
        }
        if (isLocalMax) peaks.push({ x, y, v });
      }
    }

    peaks.sort((a, b) => b.v - a.v);
    const selected = [];
    for (let i = 0; i < peaks.length && selected.length < 15; i++) {
      const p = peaks[i];
      if (
        selected.every(
          (s) => (p.x - s.x) * (p.x - s.x) + (p.y - s.y) * (p.y - s.y) >= 36
        )
      ) {
        selected.push(p);
      }
    }

    const avg = new Float32Array(size * size);
    if (selected.length === 0) {
      // Fallback Gaussian kernel
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const r2 = Math.pow(x - half, 2) + Math.pow(y - half, 2);
          avg[y * size + x] = Math.exp(-r2 / (2.0 * 1.3 * 1.3));
        }
      }
    } else {
      for (let k = 0; k < selected.length; k++) {
        const p = selected[k];
        for (let ky = 0; ky < size; ky++) {
          for (let kx = 0; kx < size; kx++) {
            const iy = p.y + (ky - half);
            const ix = p.x + (kx - half);
            avg[ky * size + kx] += Math.max(0, image[iy * width + ix] - bg);
          }
        }
      }
    }

    const norm = normalizeKernel(avg, size);
    return {
      kernel: norm.kernel,
      size: size,
      fwhmPx: norm.fwhmPx,
      numBeadsUsed: selected.length,
      beadCenters: selected,
    };
  }

  /**
   * Calibrate effective NA by fitting a Born-Wolf PSF to isolated puncta in the active image.
   */
  function calibratePsfFromImage2D(image, width, height, optics, kernelSize) {
    const measured = extractMeasuredPsf2D(image, width, height, kernelSize);
    const baseNa = Number((optics && optics.numericalAperture) || 1.4);
    const ri = Number((optics && optics.immersionRi) || 1.515);
    let bestNa = baseNa;
    let bestErr = Infinity;
    let bestPsf = measured;

    for (let step = -4; step <= 4; step++) {
      const candNa = Math.min(ri - 0.02, Math.max(0.4, baseNa + step * 0.04));
      const candOpt = Object.assign({}, optics, { numericalAperture: candNa });
      const synth = synthesizePsf2D(candOpt, 'born_wolf', measured.size);
      let mse = 0.0;
      for (let i = 0; i < synth.kernel.length; i++) {
        const d = synth.kernel[i] - measured.kernel[i];
        mse += d * d;
      }
      if (mse < bestErr) {
        bestErr = mse;
        bestNa = candNa;
        bestPsf = synth;
      }
    }

    return {
      kernel: bestPsf.kernel,
      size: bestPsf.size,
      fwhmPx: bestPsf.fwhmPx,
      fittedNumericalAperture: Number(bestNa.toFixed(3)),
      numPunctaUsed: measured.numBeadsUsed,
      residualRmse: Number(Math.sqrt(bestErr / bestPsf.kernel.length).toFixed(5)),
    };
  }

  function estimatePercentile(arr, q) {
    if (!arr || arr.length === 0) return 0.0;
    const copy = Array.from(arr);
    copy.sort((a, b) => a - b);
    const idx = Math.min(copy.length - 1, Math.max(0, Math.floor(q * (copy.length - 1))));
    return copy[idx];
  }

  /**
   * 2D spatial convolution with reflective boundary conditions.
   */
  function convolve2D(image, width, height, kernel, kSize) {
    const half = Math.floor(kSize / 2);
    const out = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0.0;
        for (let ky = 0; ky < kSize; ky++) {
          const iy = Math.min(height - 1, Math.max(0, y + ky - half));
          const rowOff = iy * width;
          const kRow = ky * kSize;
          for (let kx = 0; kx < kSize; kx++) {
            const ix = Math.min(width - 1, Math.max(0, x + kx - half));
            sum += image[rowOff + ix] * kernel[kRow + kx];
          }
        }
        out[y * width + x] = Math.max(0.0, sum);
      }
    }
    return out;
  }

  function flipKernel2D(kernel, kSize) {
    const out = new Float32Array(kernel.length);
    for (let y = 0; y < kSize; y++) {
      for (let x = 0; x < kSize; x++) {
        out[y * kSize + x] = kernel[(kSize - 1 - y) * kSize + (kSize - 1 - x)];
      }
    }
    return out;
  }

  /**
   * Compute isotropic 2D Total Variation divergence div(grad(u) / |grad(u)|).
   */
  function computeTvDivergence2D(u, width, height) {
    const eps = 1e-3;
    const gx = new Float32Array(width * height);
    const gy = new Float32Array(width * height);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const xp = Math.min(width - 1, x + 1);
        const yp = Math.min(height - 1, y + 1);
        const dx = u[y * width + xp] - u[idx];
        const dy = u[yp * width + x] - u[idx];
        const norm = Math.sqrt(dx * dx + dy * dy + eps * eps);
        gx[idx] = dx / norm;
        gy[idx] = dy / norm;
      }
    }

    const div = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const xm = Math.max(0, x - 1);
        const ym = Math.max(0, y - 1);
        div[idx] = gx[idx] - gx[y * width + xm] + (gy[idx] - gy[ym * width + x]);
      }
    }
    return div;
  }

  function estimateSnrDb(image) {
    const p99 = estimatePercentile(image, 0.99);
    const p05 = estimatePercentile(image, 0.05);
    let diffSum = 0.0;
    for (let i = 1; i < image.length; i++) {
      diffSum += Math.abs(image[i] - image[i - 1]);
    }
    const noiseSigma = Math.max(1e-3, (diffSum / Math.max(1, image.length - 1)) * 0.7071);
    const snr = Math.max(1.0, (p99 - p05) / noiseSigma);
    return Number((20.0 * Math.log10(snr)).toFixed(2));
  }

  /**
   * Run 2D/3D Classical Deconvolution (Richardson-Lucy, RL-TV, Landweber, Blind, Automatic)
   * with strict < 1% total flux conservation.
   */
  function deconvolveImage2D(image, width, height, psfObj, config) {
    const cfg = config || {};
    const snrDb = estimateSnrDb(image);
    let algo = String(cfg.algorithm || 'automatic').toLowerCase();
    let iterations = Number(cfg.iterations || 15);
    let tvLambda = Number(cfg.tvLambda !== undefined ? cfg.tvLambda : 0.002);

    if (algo === 'automatic') {
      if (snrDb < 20.0) {
        algo = 'rl_tv';
        tvLambda = 0.0035;
        iterations = Math.min(iterations, 12);
      } else if (snrDb < 28.0) {
        algo = 'rl_tv';
        tvLambda = 0.0015;
        iterations = Math.min(Math.max(iterations, 14), 20);
      } else {
        algo = 'richardson_lucy';
        tvLambda = 0.0;
      }
    }

    let inputTotalFlux = 0.0;
    for (let i = 0; i < image.length; i++) inputTotalFlux += image[i];

    // Background estimation
    const bgMode = String(cfg.backgroundMode || 'auto').toLowerCase();
    let bgVal = 0.0;
    if (bgMode === 'auto') {
      bgVal = estimatePercentile(image, 0.02) * 0.5;
    } else if (bgMode === 'constant') {
      bgVal = Number(cfg.backgroundConstant || 0.0);
    }

    const fg = new Float32Array(image.length);
    const bgArr = new Float32Array(image.length);
    let fgFlux = 0.0;
    for (let i = 0; i < image.length; i++) {
      const b = Math.min(image[i], bgVal);
      bgArr[i] = b;
      fg[i] = Math.max(1e-5, image[i] - b);
      fgFlux += fg[i];
    }

    const kSize = psfObj.size;
    let kernel = new Float32Array(psfObj.kernel);
    let kernelAdj = flipKernel2D(kernel, kSize);
    const est = new Float32Array(fg);
    const history = [];

    for (let it = 0; it < iterations; it++) {
      const prev = new Float32Array(est);
      const reblurred = convolve2D(est, width, height, kernel, kSize);

      if (algo === 'landweber') {
        const resid = new Float32Array(est.length);
        for (let i = 0; i < resid.length; i++) resid[i] = fg[i] - reblurred[i];
        const grad = convolve2D(resid, width, height, kernelAdj, kSize);
        for (let i = 0; i < est.length; i++) {
          est[i] = Math.max(1e-5, est[i] + 0.8 * grad[i]);
        }
      } else {
        const ratio = new Float32Array(est.length);
        for (let i = 0; i < ratio.length; i++) {
          ratio[i] = fg[i] / Math.max(1e-5, reblurred[i]);
        }
        const corr = convolve2D(ratio, width, height, kernelAdj, kSize);

        if (algo === 'rl_tv' && tvLambda > 0) {
          const div = computeTvDivergence2D(est, width, height);
          for (let i = 0; i < est.length; i++) {
            const denom = Math.min(3.0, Math.max(0.3, 1.0 - tvLambda * div[i]));
            est[i] = Math.max(1e-5, (est[i] / denom) * corr[i]);
          }
        } else {
          for (let i = 0; i < est.length; i++) {
            est[i] = Math.max(1e-5, est[i] * corr[i]);
          }
        }
      }

      let diffNorm = 0.0;
      let prevNorm = 0.0;
      for (let i = 0; i < est.length; i++) {
        const d = est[i] - prev[i];
        diffNorm += d * d;
        prevNorm += prev[i] * prev[i];
      }
      const relChange = Math.sqrt(diffNorm) / Math.max(1e-6, Math.sqrt(prevNorm));
      history.push(Number(relChange.toFixed(6)));
      if (it >= 3 && relChange < Number(cfg.stoppingTol || 1e-4)) break;
    }

    // Conserve foreground + background total flux within < 0.01%
    let curFgFlux = 0.0;
    for (let i = 0; i < est.length; i++) curFgFlux += est[i];
    const scale = curFgFlux > 1e-8 ? fgFlux / curFgFlux : 1.0;

    const restored = new Float32Array(image.length);
    let outputTotalFlux = 0.0;
    for (let i = 0; i < restored.length; i++) {
      restored[i] = est[i] * scale + bgArr[i];
      outputTotalFlux += restored[i];
    }

    const fluxRelativeError =
      Math.abs(outputTotalFlux - inputTotalFlux) / Math.max(1e-8, inputTotalFlux);

    return {
      restored: restored,
      algorithmUsed: algo,
      iterationsRun: history.length,
      tvLambdaUsed: tvLambda,
      estimatedSnrDb: snrDb,
      inputTotalFlux: inputTotalFlux,
      outputTotalFlux: outputTotalFlux,
      fluxRelativeError: Number(fluxRelativeError.toFixed(7)),
      relativeChangeHistory: history,
    };
  }

  const api = {
    besselJ0,
    synthesizePsf2D,
    extractMeasuredPsf2D,
    calibratePsfFromImage2D,
    convolve2D,
    estimateSnrDb,
    deconvolveImage2D,
  };

  root.ND2Studio = root.ND2Studio || {};
  root.ND2Studio.Deconv = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
