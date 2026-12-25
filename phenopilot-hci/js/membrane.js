/* PhenoPilot HCI — Closed-Loop Dim Plasma Membrane Tracing Engine
 * Inspired by MembraneColoc Studio (Cy7/CellBrite dim plasma membranes):
 *   1. Multi-scale 2D Hessian ridge enhancement (detects thin curvilinear boundaries even at low SNR)
 *   2. Noise-calibrated ridge support threshold (MAD-based so dim stains aren't lost & noise isn't traced)
 *   3. Closed-loop priority-queue watershed seeded from nuclei, stopped cleanly along membrane ridges
 *   4. Membrane completeness QC (% boundary pixels supported by ridge) & membrane-vs-cytoplasm signal ratio
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /** Compute 2D Hessian ridge response (-min eigenvalue for bright ridges) at a single scale sigma. */
  function hessianRidge(img, w, h, sigma) {
    const sm = PP.vision.gaussian(img, w, h, sigma);
    const out = new Float32Array(w * h);
    const s2 = sigma * sigma;
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        const c = sm[p];
        const dxx = sm[p - 1] - 2 * c + sm[p + 1];
        const dyy = sm[p - w] - 2 * c + sm[p + w];
        const dxy = 0.25 * (sm[p + w + 1] - sm[p + w - 1] - sm[p - w + 1] + sm[p - w - 1]);
        const tr = dxx + dyy;
        const disc = Math.sqrt(Math.max(0, (dxx - dyy) * (dxx - dyy) + 4 * dxy * dxy));
        const l1 = 0.5 * (tr - disc); // most negative eigenvalue = strong bright ridge
        const l2 = 0.5 * (tr + disc);
        if (l1 < 0) {
          // Suppress isotropic bright blobs (puncta) slightly while preserving elongated ridges
          const rb = Math.abs(l2) / (Math.abs(l1) + 1e-6);
          const ridge = -l1 * s2 * Math.exp(-0.5 * rb * rb * 0.45);
          out[p] = ridge > 0 ? ridge : 0;
        }
      }
    }
    return out;
  }

  /** Multi-scale Hessian ridge map across scales [1.0, 1.8, 2.8] normalized to signal noise. */
  function multiScaleRidge(raw, w, h, scales = [1.0, 1.8, 2.8]) {
    const bg = PP.vision.subtractTileBg(raw, w, h, Math.min(w, h) / 3);
    const best = new Float32Array(w * h);
    for (const s of scales) {
      const r = hessianRidge(bg, w, h, s);
      for (let i = 0; i < best.length; i++) if (r[i] > best[i]) best[i] = r[i];
    }
    // Noise-calibrated support score (z above background ridge median/MAD)
    const sample = [];
    const step = Math.max(1, Math.floor(best.length / 4000));
    for (let i = 0; i < best.length; i += step) sample.push(best[i]);
    sample.sort((a, b) => a - b);
    const med = sample[Math.floor(sample.length * 0.5)] || 0;
    const devs = sample.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = 1.4826 * (devs[Math.floor(devs.length * 0.5)] || 1) || (PP.vision.percentile(best, 0.9) * 0.1) || 1;
    const support = new Float32Array(w * h);
    for (let i = 0; i < best.length; i++) {
      const z = (best[i] - med) / mad;
      support[i] = z > 1.8 ? z : 0;
    }
    return { ridge: best, support, bg, med, mad };
  }

  /** Closed-loop plasma membrane segmentation guided by Hessian ridge barriers & nuclear seeds. */
  function traceMembranes(nucLabels, nucCount, memRaw, w, h, diam) {
    const V = PP.vision;
    const { ridge, support, bg } = multiScaleRidge(memRaw, w, h, [1.0, 1.8, 2.6]);
    const maxRadius = Math.max(10, Math.round((diam || 18) * 1.45));

    // Distance from nuclei defines outer search envelope
    const invNuc = new Uint8Array(w * h);
    for (let i = 0; i < invNuc.length; i++) invNuc[i] = nucLabels[i] ? 0 : 1;
    const dist = V.edt(invNuc, w, h);

    // Cell domain: inside maxRadius AND either supported by membrane halo or close cytoplasmic interior
    const rMax = Math.max(1, V.percentile(ridge, 0.99));
    const smMem = V.gaussian(bg, w, h, Math.max(1.2, (diam || 18) * 0.1));
    const memFloor = Math.max(V.percentile(smMem, 0.25) * 1.35, V.thresholdLi(smMem) * 0.45);
    const domain = new Uint8Array(w * h);
    for (let i = 0; i < domain.length; i++) {
      if (nucLabels[i]) { domain[i] = 1; continue; }
      if (dist[i] <= maxRadius && (support[i] > 0 || smMem[i] > memFloor || dist[i] <= Math.max(4, diam * 0.35))) {
        domain[i] = 1;
      }
    }

    // Watershed elevation: HIGH at membrane ridges so expanding cells halt precisely at the membrane wall!
    const elev = new Float32Array(w * h);
    for (let i = 0; i < elev.length; i++) {
      const ridgeBarrier = (ridge[i] / rMax) * 6.0;
      const distPenalty = (dist[i] / maxRadius) * 1.2;
      elev[i] = ridgeBarrier + distPenalty;
    }
    const cellLabels = V.watershed(nucLabels, elev, domain, w, h);

    // Extract 2px-thick plasma membrane band per cell + compute completeness QC & membrane:interior ratio
    const n = nucCount;
    const memBandSum = new Float64Array(n + 1), memBandCnt = new Int32Array(n + 1);
    const memSupCnt = new Int32Array(n + 1), intSum = new Float64Array(n + 1), intCnt = new Int32Array(n + 1);
    const memMask = new Uint8Array(w * h);

    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        const id = cellLabels[p];
        if (!id) continue;
        const isBound =
          cellLabels[p - 1] !== id || cellLabels[p + 1] !== id ||
          cellLabels[p - w] !== id || cellLabels[p + w] !== id ||
          (x > 1 && cellLabels[p - 2] !== id) || (x + 2 < w && cellLabels[p + 2] !== id) ||
          (y > 1 && cellLabels[p - 2 * w] !== id) || (y + 2 < h && cellLabels[p + 2 * w] !== id);
        if (isBound) {
          memMask[p] = 1;
          memBandSum[id] += bg[p];
          memBandCnt[id]++;
          if (support[p] > 0) memSupCnt[id]++;
        } else if (!nucLabels[p]) {
          intSum[id] += bg[p];
          intCnt[id]++;
        }
      }
    }

    const completeness = new Float32Array(n);
    const memMean = new Float32Array(n);
    const memToCyto = new Float32Array(n);
    let sumComp = 0, validComp = 0;
    for (let id = 1; id <= n; id++) {
      const k = id - 1;
      const bc = memBandCnt[id] || 1;
      const comp = memSupCnt[id] / bc;
      const mm = memBandSum[id] / bc;
      const im = intCnt[id] > 0 ? intSum[id] / intCnt[id] : 1;
      completeness[k] = +comp.toFixed(3);
      memMean[k] = mm;
      memToCyto[k] = im > 1 ? mm / im : 0;
      if (memBandCnt[id] >= 8) { sumComp += comp; validComp++; }
    }

    return {
      cellLabels,
      memMask,
      completeness,
      memMean,
      memToCyto,
      meanCompleteness: validComp ? +(sumComp / validComp).toFixed(3) : 0,
      mode: 'closed-loop-membrane'
    };
  }

  PP.membrane = { hessianRidge, multiScaleRidge, traceMembranes };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
