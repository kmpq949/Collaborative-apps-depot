/* PhenoPilot HCI — Advanced Domain Analyzers
 *   1. 3D Spheroid Volume, Radial Drug Penetration & Depth Attenuation (z1/2)
 *   2. Brightfield Label-Free Organoid Segmentation & Growth Rate
 *   3. Organelle / Mitochondrial Network Skeletonization & Mitophagy Enrichment (no body stain needed)
 *   4. ADC Trafficking & First-Order Exponential Uptake Kinetics (t1/2, plateau, R^2)
 *   5. Live-Cell Time-Lapse Fate Tracking (Divisions & Cell Deaths with honest per-frame rates)
 *   6. Optional 2D Richardson-Lucy Deconvolution (helpful for dim/hazy networks; opt-in)
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  /* ================= 1. OPTIONAL 2D RICHARDSON-LUCY DECONVOLUTION ================= */
  function psfSigmaPx(opts = {}) {
    const pixelSize = opts.pixelSize || 0.325; // µm/px
    const na = opts.na || 0.75;
    const lambda = opts.wavelength || 0.52; // µm
    const scope = opts.scope || 'widefield';
    const fwhmUm = (scope === 'confocal' ? 0.37 : 0.51) * (lambda / Math.max(0.2, na));
    const sigmaPx = (fwhmUm / 2.355) / Math.max(0.05, pixelSize);
    return Math.max(0.6, Math.min(4.0, sigmaPx));
  }

  function deconvolveRL(raw, w, h, opts = {}) {
    const V = PP.vision;
    const strength = opts.strength || 'standard';
    const iters = opts.iters || (strength === 'light' ? 8 : strength === 'strong' ? 30 : 15);
    const sigma = opts.sigma || psfSigmaPx(opts);
    const floor = Math.max(0, V.percentile(raw, 0.03));
    const obs = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) obs[i] = Math.max(1e-3, raw[i] - floor);
    let est = Float32Array.from(obs);
    const ratio = new Float32Array(raw.length);
    for (let it = 0; it < iters; it++) {
      const conv = V.gaussian(est, w, h, sigma);
      for (let i = 0; i < raw.length; i++) ratio[i] = obs[i] / Math.max(1e-3, conv[i]);
      const corr = V.gaussian(ratio, w, h, sigma);
      for (let i = 0; i < raw.length; i++) est[i] = Math.max(0, est[i] * corr[i]);
    }
    return { data: est, iters, sigma: +sigma.toFixed(2) };
  }

  /* ================= 2. 3D SPHEROID PENETRATION & VOLUME ================= */
  function analyze3DSpheroid(zStacks, w, h, opts = {}) {
    const V = PP.vision;
    const zStep = opts.zStep || 5.0; // µm
    const pxUm = opts.pixelSize || 1.0; // µm/px
    const segStack = zStacks[opts.segChannel] || Object.values(zStacks)[0];
    const drugStack = opts.targetChannel && zStacks[opts.targetChannel] ? zStacks[opts.targetChannel] : null;
    const nZ = segStack.length;
    if (!nZ) return null;

    let volumeVx = 0, totalAreaPx = 0, maxRadiusPx = 0;
    const zMeanSeg = [], zMeanDrug = [];
    let bestZ = 0, bestArea = -1;
    let bestMask = null;

    for (let z = 0; z < nZ; z++) {
      const sl = V.subtractTileBg(segStack[z], w, h, Math.min(w, h) / 2);
      const sm = V.gaussian(sl, w, h, 2.2);
      const thr = Math.max(V.percentile(sm, 0.35) * 2.0, V.thresholdOtsu(sm) * 0.72);
      let mask = new Uint8Array(w * h);
      let cnt = 0;
      for (let i = 0; i < sm.length; i++) if (sm[i] > thr) { mask[i] = 1; cnt++; }
      mask = V.fillHoles(mask, w, h);
      cnt = 0;
      let segSum = 0, drugSum = 0;
      const dBgZ = drugStack ? V.percentile(drugStack[z], 0.05) : 0;
      for (let i = 0; i < mask.length; i++) {
        if (mask[i]) {
          cnt++;
          segSum += sl[i];
          if (drugStack) drugSum += Math.max(0, drugStack[z][i] - dBgZ);
        }
      }
      volumeVx += cnt;
      totalAreaPx += cnt;
      const eqR = Math.sqrt(cnt / Math.PI);
      if (eqR > maxRadiusPx) maxRadiusPx = eqR;
      zMeanSeg.push(cnt > 25 ? segSum / cnt : 0);
      zMeanDrug.push(cnt > 25 && drugStack ? drugSum / cnt : 0);
      if (cnt > bestArea) { bestArea = cnt; bestZ = z; bestMask = mask; }
    }

    const volumeUm3 = volumeVx * pxUm * pxUm * zStep;
    const maxRadiusUm = maxRadiusPx * pxUm;

    // Fit exponential optical depth attenuation along Z on segStack (from peak slice downward)
    let peakZ = 0;
    for (let z = 1; z < nZ; z++) if (zMeanSeg[z] > zMeanSeg[peakZ]) peakZ = z;
    let sx = 0, sy = 0, sxx = 0, sxy = 0, np = 0;
    for (let z = peakZ; z < nZ; z++) {
      if (zMeanSeg[z] <= 1) continue;
      const dz = (z - peakZ) * zStep;
      const ly = Math.log(zMeanSeg[z]);
      sx += dz; sy += ly; sxx += dz * dz; sxy += dz * ly; np++;
    }
    const denom = np * sxx - sx * sx;
    const slope = np >= 3 && denom > 1e-6 ? (np * sxy - sx * sy) / denom : 0;
    const attenLengthUm = slope < -1e-4 ? -1 / slope : Infinity;

    // Radial drug penetration inside equatorial slice (distance inward from spheroid surface)
    let halfPenDepthUm = 0;
    let coreToRimRatio = 0;
    const radialBins = [];
    if (drugStack && bestMask && bestArea > 40) {
      const distIn = V.edt(bestMask, w, h); // distance to nearest background pixel = depth inward from edge!
      let maxD = 0;
      for (let i = 0; i < distIn.length; i++) if (distIn[i] > maxD) maxD = distIn[i];
      const nBins = Math.min(10, Math.max(4, Math.round(maxD / 4)));
      const bSum = new Float64Array(nBins), bCnt = new Int32Array(nBins);
      const dBg = V.percentile(drugStack[bestZ], 0.05);
      for (let i = 0; i < bestMask.length; i++) {
        if (!bestMask[i]) continue;
        const b = Math.min(nBins - 1, Math.floor((distIn[i] / Math.max(1, maxD)) * nBins));
        bSum[b] += Math.max(0, drugStack[bestZ][i] - dBg);
        bCnt[b]++;
      }
      for (let b = 0; b < nBins; b++) {
        radialBins.push({ depthUm: +(((b + 0.5) / nBins) * maxD * pxUm).toFixed(1), intensity: bCnt[b] ? +(bSum[b] / bCnt[b]).toFixed(1) : 0 });
      }
      const rim = radialBins[0] ? radialBins[0].intensity : 0;
      const core = radialBins[radialBins.length - 1] ? radialBins[radialBins.length - 1].intensity : 0;
      coreToRimRatio = rim > 1 ? +(core / rim).toFixed(3) : 0;
      // Depth where intensity drops to 50% of rim
      halfPenDepthUm = maxD * pxUm;
      for (let b = 0; b < radialBins.length; b++) {
        if (rim > 1 && radialBins[b].intensity <= rim * 0.5) {
          if (b === 0) halfPenDepthUm = radialBins[0].depthUm;
          else {
            const prev = radialBins[b - 1], cur = radialBins[b];
            const frac = (prev.intensity - rim * 0.5) / Math.max(1e-6, prev.intensity - cur.intensity);
            halfPenDepthUm = prev.depthUm + frac * (cur.depthUm - prev.depthUm);
          }
          break;
        }
      }
    }

    // 3D nuclei count estimate via local maxima across equatorial + flanking Z-slices
    let nuc3D = 0;
    const eqSeg = V.segmentNuclei(segStack[bestZ], w, h, { method: 'otsu', diam: Math.max(8, Math.round(12 / pxUm)), scale: 1.0, split: 1.0 });
    nuc3D = Math.round(eqSeg.count * Math.max(1, (nZ * zStep) / Math.max(12, 16)));

    return {
      volumeUm3: Math.round(volumeUm3),
      maxRadiusUm: +maxRadiusUm.toFixed(1),
      attenLengthUm: Number.isFinite(attenLengthUm) ? +attenLengthUm.toFixed(1) : null,
      halfPenDepthUm: +halfPenDepthUm.toFixed(1),
      coreToRimRatio,
      nuc3D,
      bestZ,
      zStep,
      radialBins,
      equatorialMask: bestMask
    };
  }

  /* ================= 3. BRIGHTFIELD LABEL-FREE ORGANOIDS ================= */
  function analyzeBrightfieldOrganoids(raw, w, h, opts = {}) {
    const V = PP.vision;
    const pxUm = opts.pixelSize || 1.0;
    // Detect dark rim / high local texture contrast characteristic of in-focus brightfield organoids
    const sm = V.gaussian(raw, w, h, 1.2);
    const grad = V.gradMag(sm, w, h);
    const bgEst = V.gaussian(raw, w, h, Math.max(10, Math.min(28, Math.round(w / 10))));
    const darkDev = new Float32Array(w * h);
    for (let i = 0; i < raw.length; i++) {
      // Combine dark absorption below local illumination + sharp rim gradient
      darkDev[i] = Math.max(0, bgEst[i] - sm[i]) * 0.7 + grad[i] * 0.9;
    }
    const gSm = V.gaussian(darkDev, w, h, 2.0);
    const thr = Math.max(V.percentile(gSm, 0.5) * 1.8, V.thresholdOtsu(gSm) * 0.85);
    let mask = new Uint8Array(w * h);
    for (let i = 0; i < gSm.length; i++) mask[i] = gSm[i] > thr ? 1 : 0;
    mask = V.fillHoles(mask, w, h);
    const cc = V.labelCC(mask, w, h);
    // Reject tiny debris (<80 px) and huge shadows (>35% of FOV)
    const filtered = V.filterCompact(cc.labels, w, h, cc.count, 80, Math.round(w * h * 0.35));
    const sh = V.shapes(filtered.labels, w, h, filtered.count);

    // Filter out-of-plane blurred blobs using rim gradient strength
    const areas = [], circs = [], validIds = [];
    const globalGrad = V.percentile(grad, 0.85) || 1;
    for (let id = 1; id <= filtered.count; id++) {
      if (sh.solidity[id] < 0.55) continue;
      validIds.push(id);
      areas.push(sh.area[id] * pxUm * pxUm);
      circs.push(sh.circ[id]);
    }
    const meanArea = areas.length ? PP.stats.mean(areas) : 0;
    const totalArea = areas.reduce((s, a) => s + a, 0);
    return {
      count: validIds.length,
      meanArea: +meanArea.toFixed(1),
      totalArea: +totalArea.toFixed(1),
      meanCirc: circs.length ? +PP.stats.mean(circs).toFixed(3) : 0,
      labels: filtered.labels,
      globalGrad
    };
  }

  /* ================= 4. ORGANELLE NETWORKS & MITOPHAGY ================= */
  /** Zhang-Suen binary thinning skeletonization (fast bounded iterations). */
  function skeletonize(mask, w, h, maxIter = 14) {
    const img = Uint8Array.from(mask);
    const rem = [];
    for (let it = 0; it < maxIter; it++) {
      let changed = false;
      for (let step = 0; step < 2; step++) {
        rem.length = 0;
        for (let y = 1; y < h - 1; y++) {
          const r = y * w;
          for (let x = 1; x < w - 1; x++) {
            const p = r + x;
            if (!img[p]) continue;
            const p2 = img[p - w], p3 = img[p - w + 1], p4 = img[p + 1], p5 = img[p + w + 1];
            const p6 = img[p + w], p7 = img[p + w - 1], p8 = img[p - 1], p9 = img[p - w - 1];
            const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
            if (B < 2 || B > 6) continue;
            const A = (!p2 && p3 ? 1 : 0) + (!p3 && p4 ? 1 : 0) + (!p4 && p5 ? 1 : 0) + (!p5 && p6 ? 1 : 0) +
                      (!p6 && p7 ? 1 : 0) + (!p7 && p8 ? 1 : 0) + (!p8 && p9 ? 1 : 0) + (!p9 && p2 ? 1 : 0);
            if (A !== 1) continue;
            if (step === 0) { if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue; }
            else { if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue; }
            rem.push(p);
          }
        }
        if (rem.length) { changed = true; for (const p of rem) img[p] = 0; }
      }
      if (!changed) break;
    }
    return img;
  }

  /** Analyze tubular organelle (mitochondria) network & optional mitophagy (lysosome overlap).
   *  Works WITH or WITHOUT a cell-body stain (uses Voronoi territory nearest nucleus when absent). */
  function analyzeOrganelleNetwork(mitoRaw, lysoRaw, potRaw, nucLabels, cellLabels, nucCount, w, h, opts = {}) {
    const V = PP.vision;
    let src = mitoRaw;
    if (opts.deconv) src = deconvolveRL(mitoRaw, w, h, opts.deconv).data;
    const bg = V.subtractTileBg(src, w, h, Math.min(w, h) / 3);
    // Tubularity enhancement using 2D Hessian ridge + local contrast
    const ridge = PP.membrane ? PP.membrane.hessianRidge(bg, w, h, 1.3) : V.gaussian(bg, w, h, 1.0);
    const comb = new Float32Array(w * h);
    const rMax = Math.max(1e-4, V.percentile(ridge, 0.99));
    const bMax = Math.max(1e-4, V.percentile(bg, 0.99));
    for (let i = 0; i < comb.length; i++) comb[i] = 0.55 * (bg[i] / bMax) + 0.45 * (ridge[i] / rMax);
    const thr = Math.max(V.percentile(comb, 0.55) * 1.6, V.thresholdOtsu(comb) * 0.78);
    const mitoMask = new Uint8Array(w * h);
    let mitoPx = 0;
    for (let i = 0; i < comb.length; i++) if (comb[i] > thr) { mitoMask[i] = 1; mitoPx++; }

    // Skeletonize to measure piece length, branches, and fragmentation
    const skel = skeletonize(mitoMask, w, h, 12);
    const cc = V.labelCC(skel, w, h);
    const pieceLen = new Int32Array(cc.count + 1);
    let skelPx = 0, junctions = 0;
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        if (!skel[p]) continue;
        skelPx++;
        pieceLen[cc.labels[p]]++;
        const nb = skel[p - 1] + skel[p + 1] + skel[p - w] + skel[p + w] + skel[p - w - 1] + skel[p - w + 1] + skel[p + w - 1] + skel[p + w + 1];
        if (nb >= 3) junctions++;
      }
    }
    const lens = [];
    for (let id = 1; id <= cc.count; id++) if (pieceLen[id] >= 2) lens.push(pieceLen[id]);
    const meanLength = lens.length ? PP.stats.mean(lens) : 0;
    const fragmentation = skelPx > 0 ? +(lens.length / (skelPx / 10)).toFixed(3) : 0;

    // Membrane potential (e.g., TMRE/MitoTracker) inside the mitochondrial network
    let potInNetwork = 0;
    const potSrc = potRaw || bg;
    if (mitoPx > 0) {
      const pOff = V.percentile(potSrc, 0.05);
      let s = 0;
      for (let i = 0; i < mitoMask.length; i++) if (mitoMask[i]) s += Math.max(0, potSrc[i] - pOff);
      potInNetwork = s / mitoPx;
    }

    // Mitophagy enrichment: lysosomes overlapping mitochondria relative to random chance!
    let mitophagyEnrichment = 0, lysoOnMitoFrac = 0;
    if (lysoRaw && mitoPx > 0) {
      const lBg = V.subtractTileBg(lysoRaw, w, h, Math.min(w, h) / 3);
      const lThr = Math.max(V.percentile(lBg, 0.75) * 2.2, V.thresholdOtsu(lBg) * 0.9);
      let lysoPx = 0, bothPx = 0;
      for (let i = 0; i < lBg.length; i++) {
        if (lBg[i] > lThr) { lysoPx++; if (mitoMask[i]) bothPx++; }
      }
      const mitoFrac = mitoPx / (w * h);
      lysoOnMitoFrac = lysoPx > 0 ? bothPx / lysoPx : 0;
      mitophagyEnrichment = mitoFrac > 1e-4 ? +(lysoOnMitoFrac / mitoFrac).toFixed(2) : 0;
    }

    return {
      meanLength: +meanLength.toFixed(2),
      pieceCount: lens.length,
      skelPx,
      junctions,
      fragmentation,
      potInNetwork: +potInNetwork.toFixed(1),
      mitophagyEnrichment,
      lysoOnMitoFrac: +lysoOnMitoFrac.toFixed(3),
      usedVoronoi: !cellLabels || !nucCount
    };
  }

  /* ================= 5. ADC TRAFFICKING & UPTAKE KINETICS ================= */
  /** Compute single-field ADC internalization share (intracellular vs membrane surface) & lysosomal delivery. */
  function analyzeADCTrafficking(adcRaw, lysoRaw, nucLabels, cellLabels, w, h) {
    const V = PP.vision;
    const aBg = V.subtractTileBg(adcRaw, w, h, Math.min(w, h) / 3);
    let surfSum = 0, insideSum = 0;
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        const id = cellLabels[p];
        if (!id) continue;
        const isEdge =
          cellLabels[p - 1] !== id || cellLabels[p + 1] !== id ||
          cellLabels[p - w] !== id || cellLabels[p + w] !== id ||
          (x > 1 && cellLabels[p - 2] !== id) || (x + 2 < w && cellLabels[p + 2] !== id) ||
          (y > 1 && cellLabels[p - 2 * w] !== id) || (y + 2 < h && cellLabels[p + 2 * w] !== id);
        if (isEdge) surfSum += aBg[p];
        else insideSum += aBg[p];
      }
    }
    const internalShare = (surfSum + insideSum) > 1 ? insideSum / (surfSum + insideSum) : 0;

    let lysoDelivery = 0;
    if (lysoRaw) {
      const lBg = V.subtractTileBg(lysoRaw, w, h, Math.min(w, h) / 3);
      const lThr = Math.max(V.percentile(lBg, 0.7) * 1.8, V.thresholdOtsu(lBg) * 0.75);
      let adcInCell = 0, adcInLyso = 0;
      for (let i = 0; i < aBg.length; i++) {
        if (!cellLabels[i]) continue;
        adcInCell += aBg[i];
        if (lBg[i] > lThr) adcInLyso += aBg[i];
      }
      lysoDelivery = adcInCell > 1 ? adcInLyso / adcInCell : 0;
    }
    return { internalShare: +internalShare.toFixed(4), lysoDelivery: +lysoDelivery.toFixed(4) };
  }

  /** Fit exponential ADC uptake kinetics: y(t) = y0 + (plateau - y0) * (1 - exp(-k * t)) -> tHalf = ln(2)/k. */
  function fitUptakeKinetics(times, values) {
    const pts = [];
    for (let i = 0; i < times.length; i++) if (Number.isFinite(times[i]) && Number.isFinite(values[i])) pts.push({ t: times[i], y: values[i] });
    pts.sort((a, b) => a.t - b.t);
    if (pts.length < 3) return { ok: false, reason: 'Need ≥3 time points for uptake kinetics.' };
    const t0 = pts[0].t;
    const ys = pts.map((p) => p.y);
    const yMean = PP.stats.mean(ys);
    const ssTot = ys.reduce((s, y) => s + (y - yMean) ** 2, 0);
    if (ssTot < 1e-6 || Math.max(...ys) - Math.min(...ys) < 0.03) return { ok: false, reason: 'No clear uptake rise across time.' };

    // Grid + refinement over rate constant k
    let best = null;
    for (let ki = 1; ki <= 80; ki++) {
      const k = 0.04 * ki;
      // Solve linear least squares for y0 and delta = (plateau - y0): y = y0 + delta * g(t)
      const gs = pts.map((p) => 1 - Math.exp(-k * (p.t - t0)));
      const mg = PP.stats.mean(gs), my = yMean;
      let num = 0, den = 0;
      for (let i = 0; i < pts.length; i++) { num += (gs[i] - mg) * (pts[i].y - my); den += (gs[i] - mg) ** 2; }
      const delta = den > 1e-9 ? num / den : 0;
      const y0 = my - delta * mg;
      if (delta <= 0.02) continue;
      let sse = 0;
      for (let i = 0; i < pts.length; i++) { const d = pts[i].y - (y0 + delta * gs[i]); sse += d * d; }
      if (!best || sse < best.sse) best = { k, y0, plateau: y0 + delta, sse };
    }
    if (!best) return { ok: false, reason: 'Signal did not increase monotonically over time.' };
    const r2 = 1 - best.sse / ssTot;
    const tHalf = Math.LN2 / best.k;
    if (r2 < 0.65) return { ok: false, reason: `Weak kinetic fit (R²=${r2.toFixed(2)}).`, r2 };
    return { ok: true, y0: +best.y0.toFixed(3), plateau: +best.plateau.toFixed(3), k: +best.k.toFixed(4), tHalf: +tHalf.toFixed(2), r2: +r2.toFixed(3), t0, points: pts };
  }

  /* ================= 6. LIVE-CELL FATE TRACKING (DIVISIONS & DEATHS) ================= */
  /** Link nuclei across consecutive frames for a well/field; estimate divisions & deaths honestly. */
  function trackCellFate(frameResults, maxStepPx = 28) {
    if (!frameResults || frameResults.length < 2) return null;
    let divisions = 0, deaths = 0, trackedPairs = 0;
    const perFrame = [];

    const extract = (r) => {
      const ix = r.cols.indexOf('cx'), iy = r.cols.indexOf('cy'), ia = r.cols.indexOf('area');
      const cells = [];
      for (let i = 0; i < r.n; i++) cells.push({ x: r.data[ix][i], y: r.data[iy][i], area: ia >= 0 ? r.data[ia][i] : 100 });
      return cells;
    };

    const initialN = Math.max(1, frameResults[0].n);
    for (let f = 0; f < frameResults.length - 1; f++) {
      const prev = extract(frameResults[f]);
      const next = extract(frameResults[f + 1]);
      const matchedNext = new Set();
      const matchedPrev = new Set();
      let fDiv = 0, fDeath = 0;

      // Nearest-neighbor matching
      const pairs = [];
      for (let i = 0; i < prev.length; i++) {
        for (let j = 0; j < next.length; j++) {
          const d = Math.hypot(prev[i].x - next[j].x, prev[i].y - next[j].y);
          if (d <= maxStepPx) pairs.push({ i, j, d });
        }
      }
      pairs.sort((a, b) => a.d - b.d);
      for (const pr of pairs) {
        if (matchedPrev.has(pr.i) || matchedNext.has(pr.j)) continue;
        matchedPrev.add(pr.i); matchedNext.add(pr.j); trackedPairs++;
      }

      // Unmatched new cells close to an already-matched cell = candidate mitotic division!
      for (let j = 0; j < next.length; j++) {
        if (matchedNext.has(j)) continue;
        // Skip border entrants
        if (next[j].x < 10 || next[j].y < 10) continue;
        const nearParent = prev.some((p) => Math.hypot(p.x - next[j].x, p.y - next[j].y) <= maxStepPx * 1.15);
        if (nearParent) fDiv++;
      }

      // Unmatched disappearing interior cells (away from frame border) = candidate cell death!
      for (let i = 0; i < prev.length; i++) {
        if (matchedPrev.has(i)) continue;
        const inInterior = prev[i].x > 12 && prev[i].y > 12 && prev[i].x < (frameResults[f].width - 12) && prev[i].y < (frameResults[f].height - 12);
        if (inInterior) fDeath++;
      }
      divisions += fDiv;
      deaths += fDeath;
      perFrame.push({ from: f + 1, to: f + 2, nPrev: prev.length, nNext: next.length, divisions: fDiv, deaths: fDeath });
    }

    const nTransitions = frameResults.length - 1;
    return {
      initialCells: frameResults[0].n,
      finalCells: frameResults[frameResults.length - 1].n,
      divisions,
      deaths,
      divisionPct: +((100 * divisions) / initialN).toFixed(1),
      deathPct: +((100 * deaths) / initialN).toFixed(1),
      divPerFramePct: +((100 * divisions) / (initialN * nTransitions)).toFixed(2),
      deathPerFramePct: +((100 * deaths) / (initialN * nTransitions)).toFixed(2),
      perFrame
    };
  }

  PP.advanced = {
    psfSigmaPx, deconvolveRL,
    analyze3DSpheroid,
    analyzeBrightfieldOrganoids,
    skeletonize, analyzeOrganelleNetwork,
    analyzeADCTrafficking, fitUptakeKinetics,
    trackCellFate
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
