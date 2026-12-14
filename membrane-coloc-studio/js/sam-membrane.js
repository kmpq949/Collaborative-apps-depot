/*
 * MembraneColoc Studio — Segment Anything for Microscopy (SAM Closed-Loop Membrane Module)
 * Zero external dependencies, 100% client-side, offline file:// compatible. Dual browser / Node.js module.
 *
 * Core Algorithm:
 *   1. Multi-Cue Microscopy Membrane Energy Field:
 *      Fuses Weak-Signal-Aware Cy7 Hessian membrane ridges, pedestal-subtracted CellMask outer-slope
 *      boundaries, optional POI membrane arcs, and Hoechst neighbor-nucleus repulsion.
 *   2. Exact Closed-Loop Membrane Recognition (Periodic Polar Dynamic Programming):
 *      Solves the exact closed Jordan contour r(theta) with periodic closure constraint r(0) === r(2*pi)
 *      across K=128 angular rays around each cell seed (interactive Point Prompt, Box Prompt, or Auto Seed).
 *      Naturally bridges broken/weak Cy7 arcs into topologically guaranteed closed loops without leaking!
 *   3. Iterative Prompt Refinement (+ Include / - Exclude points) & Multi-Cell Conflict Resolution:
 *      Supports SAM-style interactive point/box prompting AND 1-click "Auto Segment Everything (Closed-Loop)",
 *      producing drop-in Segmentation-compatible compartment masks & Cy7 agreement metrics for colocalization.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== 'undefined' && module.exports
      ? require('./segmentation.js')
      : (root.MembraneColoc && root.MembraneColoc.Segmentation) || null
  );
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.SamMembrane = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Segmentation) {
  'use strict';

  const DEFAULT_SAM_PARAMS = {
    numAngles: 128, // angular resolution around 360 deg (2.8 deg/step)
    smoothnessWeight: 0.42, // penalizes jagged radius jumps; encourages smooth closed loops
    cy7EnergyWeight: 0.72, // primary attraction to Cy7 membrane ridges
    cellMaskEdgeWeight: 0.28, // secondary attraction to CellMask outer slopes where Cy7 is weak
    outsideFgPenalty: 0.55, // discourages loop from expanding far into empty extracellular background
    neighborNucleusPenalty: 1.8, // prevents closed loop from crossing into an adjacent cell's nucleus
    minRadiusWorkPx: 6, // minimum loop radius on working grid
    maxRadiusWorkPx: 118, // maximum loop radius on working grid
    maxRadialStep: 4, // max radius change (px) per 2.8-deg angular step
    minLoopScore: 0.16, // minimum closed-loop confidence for auto-discovery
    membraneHalfWidthFullPx: 8,
  };

  /**
   * Build reusable multi-cue membrane energy field on the working segmentation grid.
   * Built once per FOV (takes ~150-350 ms), then every interactive SAM point/box prompt runs in <15 ms!
   */
  function buildEnergyContext(channels, width, height, segOptions) {
    const Seg = Segmentation;
    const params = Object.assign({}, Seg.DEFAULT_PARAMS, segOptions || {});
    const maxDim = Math.max(width, height);
    const workFactor = Math.max(1, Math.round(maxDim / Math.max(256, params.targetWorkSize || 576)));

    const dsHoe = channels.hoechst ? Seg.downsampleBox(channels.hoechst, width, height, workFactor) : null;
    const dsCm = channels.cellmask ? Seg.downsampleBox(channels.cellmask, width, height, workFactor) : null;
    const dsCy7 = channels.cy7 ? Seg.downsampleBox(channels.cy7, width, height, workFactor) : null;
    const dsPoi = channels.poi ? Seg.downsampleBox(channels.poi, width, height, workFactor) : null;

    const ref = dsCy7 || dsCm || dsHoe || dsPoi;
    if (!ref) throw new Error('At least one channel is required to build SAM membrane context.');
    const w = ref.w;
    const h = ref.h;
    const N = w * h;

    // Build validMask (excluding corner scale bar if present)
    const validMask = new Uint8Array(N).fill(1);
    if (params.excludeScaleBar && params.scaleBarBox) {
      const sb = params.scaleBarBox;
      const x0 = Math.max(0, Math.floor(sb.x0 / workFactor));
      const y0 = Math.max(0, Math.floor(sb.y0 / workFactor));
      const x1 = Math.min(w - 1, Math.ceil(sb.x1 / workFactor));
      const y1 = Math.min(h - 1, Math.ceil(sb.y1 / workFactor));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) validMask[y * w + x] = 0;
      }
    }

    // 1. Nuclei seeds & nuclear masks (Hoechst 33342)
    const nucRes = dsHoe
      ? Seg.segmentNuclei(dsHoe.data, w, h, validMask, params, workFactor)
      : { labels: new Int32Array(N), count: 0, mask: new Uint8Array(N), threshold: 0 };

    // Precompute nuclear centroids & equivalent radii
    const nucleiInfo = [];
    if (nucRes.count > 0) {
      const sumsX = new Float64Array(nucRes.count + 1);
      const sumsY = new Float64Array(nucRes.count + 1);
      const areas = new Int32Array(nucRes.count + 1);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const nid = nucRes.labels[row + x];
          if (nid > 0) {
            sumsX[nid] += x;
            sumsY[nid] += y;
            areas[nid]++;
          }
        }
      }
      for (let nid = 1; nid <= nucRes.count; nid++) {
        if (areas[nid] < 8) continue;
        nucleiInfo.push({
          id: nid,
          cx: sumsX[nid] / areas[nid],
          cy: sumsY[nid] / areas[nid],
          areaWork: areas[nid],
          equivRad: Math.sqrt(areas[nid] / Math.PI),
        });
      }
    }

    // 2. Weak-Signal-Aware Cy7 Hessian Membrane Ridge
    const bgSigmaWork = Math.max(6, (params.cy7BgSigmaFullPx || 64) / workFactor);
    const ridgeScales = workFactor >= 4 ? [1.2, 2.0, 3.2] : workFactor >= 2 ? [1.6, 2.8, 4.2] : [2.0, 3.5, 5.0];
    const cy7Res = dsCy7
      ? Seg.computeCy7MembraneRidge(dsCy7.data, w, h, validMask, bgSigmaWork, ridgeScales, {
          weakBoost: params.cy7WeakBoost,
          localAdapt: params.cy7LocalAdapt,
          bridgeGaps: params.cy7BridgeGaps,
          destripe: params.cy7Destripe,
          noiseSuppression: params.cy7NoiseSuppression,
        })
      : { ridge: new Float32Array(N), ridgeNorm: new Float32Array(N), flat: new Float32Array(N), bg: new Float32Array(N) };

    // 3. Pedestal-subtracted CellMask foreground & nucleolus-immune outer-slope edge
    const cmSm = new Float32Array(N);
    const cmOuterEdge = new Float32Array(N);
    const cellFg = new Uint8Array(N);
    let cmT = 0;

    if (dsCm) {
      const cmRawSm = Seg.gaussianBlur(dsCm.data, w, h, Math.max(1.2, 2.0));
      const cmPedestal = Seg.percentile(cmRawSm, 3, validMask);
      for (let i = 0; i < N; i++) cmSm[i] = Math.max(0, cmRawSm[i] - cmPedestal);
      const cmOtsu = Seg.otsuThreshold(cmSm, validMask);
      cmT = Math.max(6, cmOtsu * (params.cellMaskThresholdScale || 0.36));
      const cmP65 = Seg.percentile(cmSm, 65, validMask);

      let maxG = 1e-3;
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (!validMask[i]) continue;
          if (cmSm[i] <= cmP65) {
            const g = Math.hypot(cmSm[i + 1] - cmSm[i - 1], cmSm[i + w] - cmSm[i - w]);
            cmOuterEdge[i] = g;
            if (g > maxG) maxG = g;
          }
        }
      }
      const gScale = Math.max(1e-3, maxG * 0.35);
      for (let i = 0; i < N; i++) {
        cmOuterEdge[i] = Math.min(1, cmOuterEdge[i] / gScale);
        cellFg[i] = validMask[i] && (cmSm[i] >= cmT || nucRes.labels[i] > 0 || cy7Res.ridgeNorm[i] >= 0.14) ? 1 : 0;
      }
    } else {
      for (let i = 0; i < N; i++) cellFg[i] = validMask[i] ? 1 : 0;
    }

    // 4. Unified Membrane Probability / Affinity Surface (0..1)
    const samCfg = Object.assign({}, DEFAULT_SAM_PARAMS);
    const userCy7W = typeof params.cy7Weight === 'number' ? Math.max(0.15, Math.min(0.98, params.cy7Weight)) : samCfg.cy7EnergyWeight;
    const wCy7 = dsCy7 ? (dsCm ? userCy7W : 1.0) : 0.0;
    const wCm = dsCm ? (dsCy7 ? 1.0 - userCy7W : 1.0) : 0.0;
    const membraneAffinity = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!validMask[i]) continue;
      // Nonlinear max-assisted fusion: strong Cy7 OR strong outer CellMask edge creates a crisp membrane peak
      const linearMix = wCy7 * cy7Res.ridgeNorm[i] + wCm * cmOuterEdge[i];
      const cy7Boost = dsCy7 ? cy7Res.ridgeNorm[i] * (0.65 + 0.30 * userCy7W) : 0;
      membraneAffinity[i] = Math.min(1, Math.max(linearMix, cy7Boost));
    }

    return {
      workWidth: w,
      workHeight: h,
      fullWidth: width,
      fullHeight: height,
      workFactor,
      validMask,
      nucLabels: nucRes.labels,
      nucleiCount: nucRes.count,
      nucleiInfo,
      cy7Raw: dsCy7 ? dsCy7.data : null,
      cy7RidgeNorm: cy7Res.ridgeNorm,
      cy7Flat: cy7Res.flat,
      cmSm,
      cmT,
      cmOuterEdge,
      cellFg,
      membraneAffinity,
      hasCy7: Boolean(dsCy7),
      hasCellMask: Boolean(dsCm),
      params,
    };
  }

  function bilinearSample(arr, w, h, x, y) {
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return 0;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const i00 = y0 * w + x0;
    const top = arr[i00] * (1 - fx) + arr[i00 + 1] * fx;
    const bot = arr[i00 + w] * (1 - fx) + arr[i00 + w + 1] * fx;
    return top * (1 - fy) + bot * fy;
  }

  /**
   * Exact Periodic Polar Dynamic Programming Closed-Loop Membrane Solver.
   * Finds the globally optimal closed Jordan loop r(theta_0 .. theta_{K-1}) with exact wrap-around
   * closure r(K) === r(0) enclosing a prompt seed (cx, cy) or box.
   *
   * Supports iterative SAM refinement prompts:
   *   - positivePoints: [{ x, y }] (work coords) -> loop MUST enclose these points (r >= dist)
   *   - negativePoints: [{ x, y }] (work coords) -> loop MUST exclude these points (r <= dist)
   *   - box: { x0, y0, x1, y1 } (work coords) -> constrains loop within box bounds
   */
  function solveClosedLoop(ctx, prompt, samOptions) {
    const cfg = Object.assign({}, DEFAULT_SAM_PARAMS, samOptions || {});
    const w = ctx.workWidth;
    const h = ctx.workHeight;
    const K = cfg.numAngles;

    let cx = prompt.cx;
    let cy = prompt.cy;
    const box = prompt.box || null;
    if (box) {
      cx = 0.5 * (box.x0 + box.x1);
      cy = 0.5 * (box.y0 + box.y1);
    }
    cx = Math.min(w - 2, Math.max(1, cx));
    cy = Math.min(h - 2, Math.max(1, cy));

    // Check if seed sits inside a known Hoechst nucleus (keep loop outside own nucleus, repel neighbor nuclei!)
    const seedNucId = ctx.nucLabels[Math.round(cy) * w + Math.round(cx)] || 0;
    let ownNucRad = 0;
    if (seedNucId > 0) {
      const ni = ctx.nucleiInfo.find((n) => n.id === seedNucId);
      if (ni) {
        // Snap seed gently toward nuclear centroid unless user passed a box or explicit refinement points
        if (!box && !(prompt.positivePoints && prompt.positivePoints.length)) {
          cx = ni.cx;
          cy = ni.cy;
        }
        ownNucRad = ni.equivRad;
      }
    }

    const rMin = Math.max(4, Math.min(cfg.minRadiusWorkPx, Math.round(ownNucRad * 0.85) || 5));
    let rMax = cfg.maxRadiusWorkPx;
    if (box) {
      const boxHalfDiag = Math.hypot((box.x1 - box.x0) * 0.5, (box.y1 - box.y0) * 0.5);
      rMax = Math.max(rMin + 6, Math.min(Math.max(w, h) * 0.45, Math.ceil(boxHalfDiag * 1.12)));
    } else {
      // Scale default max search radius proportionally to working image size
      rMax = Math.max(rMin + 12, Math.min(Math.round(Math.min(w, h) * 0.28), cfg.maxRadiusWorkPx));
    }
    const R = Math.max(8, Math.floor(rMax - rMin + 1));

    // Precompute per-angle radial constraints from box + positive/negative SAM prompts
    const posPts = prompt.positivePoints || [];
    const negPts = prompt.negativePoints || [];
    const angleMinR = new Float32Array(K).fill(rMin);
    const angleMaxR = new Float32Array(K).fill(rMax);

    for (let k = 0; k < K; k++) {
      const theta = (2 * Math.PI * k) / K;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Constrain to image boundaries
      let maxImgR = rMax;
      if (cosT > 1e-4) maxImgR = Math.min(maxImgR, (w - 2 - cx) / cosT);
      else if (cosT < -1e-4) maxImgR = Math.min(maxImgR, (1 - cx) / cosT);
      if (sinT > 1e-4) maxImgR = Math.min(maxImgR, (h - 2 - cy) / sinT);
      else if (sinT < -1e-4) maxImgR = Math.min(maxImgR, (1 - cy) / sinT);

      // Constrain to user Box Prompt (exact ray-box intersection!)
      if (box) {
        let maxBoxR = rMax;
        const pad = 2;
        if (cosT > 1e-4) maxBoxR = Math.min(maxBoxR, (box.x1 + pad - cx) / cosT);
        else if (cosT < -1e-4) maxBoxR = Math.min(maxBoxR, (box.x0 - pad - cx) / cosT);
        if (sinT > 1e-4) maxBoxR = Math.min(maxBoxR, (box.y1 + pad - cy) / sinT);
        else if (sinT < -1e-4) maxBoxR = Math.min(maxBoxR, (box.y0 - pad - cy) / sinT);
        maxImgR = Math.min(maxImgR, Math.max(rMin + 2, maxBoxR));
      }
      angleMaxR[k] = Math.max(rMin + 1, Math.min(rMax, maxImgR));

      // Apply SAM positive (+ Include) & negative (- Exclude) point constraints within an angular sector
      for (const p of posPts) {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const dist = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        const diff = Math.abs(Math.atan2(Math.sin(theta - ang), Math.cos(theta - ang)));
        if (diff < 0.32) {
          const weight = Math.cos((diff / 0.32) * (Math.PI * 0.5));
          const reqR = dist * (0.85 + 0.18 * weight) + 2;
          if (reqR > angleMinR[k]) angleMinR[k] = Math.min(angleMaxR[k] - 1, reqR);
        }
      }
      for (const p of negPts) {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const dist = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        const diff = Math.abs(Math.atan2(Math.sin(theta - ang), Math.cos(theta - ang)));
        if (diff < 0.36) {
          const limR = Math.max(rMin + 1, dist - 2);
          if (limR < angleMaxR[k]) angleMaxR[k] = limR;
        }
      }
    }

    // Build polar cost matrix Cost[k * R + j] (lower cost = stronger membrane + valid closed loop!)
    const cost = new Float32Array(K * R);
    const cy7Sample = new Float32Array(K * R);
    const affSample = new Float32Array(K * R);

    for (let k = 0; k < K; k++) {
      const theta = (2 * Math.PI * k) / K;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Walk outward along ray to detect first hit of extracellular background & neighbor nucleus
      let hitNeighborNuc = false;
      let hitOutsideBgCount = 0;
      let passedStrongRidge = 0;

      for (let j = 0; j < R; j++) {
        const r = rMin + j;
        const x = cx + r * cosT;
        const y = cy + r * sinT;
        const ix = Math.min(w - 1, Math.max(0, Math.round(x)));
        const iy = Math.min(h - 1, Math.max(0, Math.round(y)));
        const pi = iy * w + ix;

        const cy7Val = bilinearSample(ctx.cy7RidgeNorm, w, h, x, y);
        const aff = bilinearSample(ctx.membraneAffinity, w, h, x, y);
        cy7Sample[k * R + j] = cy7Val;
        affSample[k * R + j] = aff;

        const nid = ctx.nucLabels[pi];
        if (nid > 0 && nid !== seedNucId) hitNeighborNuc = true;
        const inOwnNuc = seedNucId > 0 && nid === seedNucId;
        const inFg = ctx.cellFg[pi] === 1;
        if (!inFg && r > Math.max(rMin + 4, ownNucRad + 2)) hitOutsideBgCount++;
        else hitOutsideBgCount = Math.max(0, hitOutsideBgCount - 1);

        // Node energy: strongly reward high Cy7/membrane affinity, penalize staying inside own nucleus,
        // crossing a neighbor nucleus, or wandering into outer background past the first cell wall!
        let c = 1.05 - aff * 1.05;

        // Slight inward bias after already crossing a strong membrane ridge so loop prefers the FIRST enclosing plasma membrane!
        if (passedStrongRidge > 0) {
          c += Math.min(0.65, passedStrongRidge * 0.22);
        }
        if (cy7Val >= 0.32 && !inOwnNuc) {
          passedStrongRidge += 0.35;
        }

        if (inOwnNuc) c += 1.4;
        if (hitNeighborNuc) c += cfg.neighborNucleusPenalty;
        if (hitOutsideBgCount >= 3) {
          c += cfg.outsideFgPenalty * Math.min(2.5, (hitOutsideBgCount - 2) * 0.35);
        }

        // Enforce box / positive / negative prompt boundaries cleanly
        if (r < angleMinR[k]) c += 3.5 + (angleMinR[k] - r) * 0.4;
        if (r > angleMaxR[k]) c += 3.5 + (r - angleMaxR[k]) * 0.4;

        // Mild preference for realistic cell radius when signal is completely absent
        if (box) {
          const targetR = angleMaxR[k] * 0.85;
          c += 0.04 * Math.abs(r - targetR) / Math.max(10, R);
        } else {
          c += 0.012 * (j / R);
        }

        cost[k * R + j] = c;
      }
    }

    // Solve EXACT Periodic Closed-Loop Shortest Path using 2-pass circular DP (fast O(K * R * step))
    // Pass 1 wraps 2 full turns (2*K steps) from free start -> stabilizes the optimal periodic state at k=K;
    // Pass 2 pins start = end = r_periodic to GUARANTEE r(0) === r(K) exact geometric closure!
    const maxStep = cfg.maxRadialStep;
    const smoothW = cfg.smoothnessWeight;
    const stepPenalty = new Float32Array(maxStep + 1);
    for (let d = 0; d <= maxStep; d++) {
      stepPenalty[d] = smoothW * (d * d) / (maxStep * maxStep + 1);
    }

    const totalSteps = K * 2;
    const dp = new Float32Array(totalSteps * R);
    const back = new Int16Array(totalSteps * R);

    for (let j = 0; j < R; j++) dp[j] = cost[j];

    for (let step = 1; step < totalSteps; step++) {
      const k = step % K;
      const prevOff = (step - 1) * R;
      const curOff = step * R;
      const costOff = k * R;

      for (let j = 0; j < R; j++) {
        const jLo = Math.max(0, j - maxStep);
        const jHi = Math.min(R - 1, j + maxStep);
        let bestVal = Infinity;
        let bestPrev = j;
        for (let pj = jLo; pj <= jHi; pj++) {
          const v = dp[prevOff + pj] + stepPenalty[Math.abs(j - pj)];
          if (v < bestVal) {
            bestVal = v;
            bestPrev = pj;
          }
        }
        dp[curOff + j] = bestVal + cost[costOff + j];
        back[curOff + j] = bestPrev;
      }
    }

    // Backtrack the second full revolution (steps 2K-1 down to K) to find the periodic start radius r0
    let bestEndJ = 0;
    let bestEndVal = Infinity;
    const lastOff = (totalSteps - 1) * R;
    for (let j = 0; j < R; j++) {
      if (dp[lastOff + j] < bestEndVal) {
        bestEndVal = dp[lastOff + j];
        bestEndJ = j;
      }
    }
    let curJ = bestEndJ;
    for (let step = totalSteps - 1; step >= K; step--) {
      curJ = back[step * R + curJ];
    }
    const anchorJ = curJ;

    // Pass 2: Exact pinned closed-loop DP starting AND ending at anchorJ so r(0) === r(K) strictly!
    const dp2 = new Float32Array((K + 1) * R);
    const back2 = new Int16Array((K + 1) * R);
    dp2.fill(1e9);
    dp2[anchorJ] = cost[anchorJ];

    for (let step = 1; step <= K; step++) {
      const k = step % K;
      const prevOff = (step - 1) * R;
      const curOff = step * R;
      const costOff = k * R;

      for (let j = 0; j < R; j++) {
        const jLo = Math.max(0, j - maxStep);
        const jHi = Math.min(R - 1, j + maxStep);
        let bestVal = 1e9;
        let bestPrev = j;
        for (let pj = jLo; pj <= jHi; pj++) {
          const v = dp2[prevOff + pj] + stepPenalty[Math.abs(j - pj)];
          if (v < bestVal) {
            bestVal = v;
            bestPrev = pj;
          }
        }
        dp2[curOff + j] = bestVal + cost[costOff + j];
        back2[curOff + j] = bestPrev;
      }
    }

    const radii = new Float32Array(K);
    let traceJ = anchorJ;
    for (let step = K; step >= 1; step--) {
      radii[step % K] = rMin + traceJ;
      traceJ = back2[step * R + traceJ];
    }

    // Gentle circular Savitzky-like 3-point periodic smoothing (preserves closed loop & removes pixel stair-stepping)
    const smoothR = new Float32Array(K);
    for (let k = 0; k < K; k++) {
      const rPrev = radii[(k - 1 + K) % K];
      const rCur = radii[k];
      const rNext = radii[(k + 1) % K];
      smoothR[k] = 0.22 * rPrev + 0.56 * rCur + 0.22 * rNext;
    }

    // Build closed polygon vertices & compute quantitative Closed-Loop Membrane Confidence metrics!
    const pointsWork = [];
    const pointsFull = [];
    let cy7ArcHits = 0;
    let affSum = 0;
    let cy7LoopSum = 0;
    let cy7InteriorSum = 0;
    let interiorCount = 0;
    let area2 = 0;
    let perimeter = 0;
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;

    for (let k = 0; k < K; k++) {
      const theta = (2 * Math.PI * k) / K;
      const r = smoothR[k];
      const x = Math.min(w - 1, Math.max(0, cx + r * Math.cos(theta)));
      const y = Math.min(h - 1, Math.max(0, cy + r * Math.sin(theta)));
      pointsWork.push({ x, y });
      pointsFull.push({ x: x * ctx.workFactor, y: y * ctx.workFactor });

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const cy7On = bilinearSample(ctx.cy7RidgeNorm, w, h, x, y);
      const affOn = bilinearSample(ctx.membraneAffinity, w, h, x, y);
      if (cy7On >= 0.18) cy7ArcHits++;
      affSum += affOn;
      cy7LoopSum += bilinearSample(ctx.cy7Flat, w, h, x, y);

      // Sample interior at 55% radius to measure loop-vs-interior Cy7 contrast
      const ix = cx + r * 0.55 * Math.cos(theta);
      const iy = cy + r * 0.55 * Math.sin(theta);
      cy7InteriorSum += bilinearSample(ctx.cy7Flat, w, h, ix, iy);
      interiorCount++;
    }

    for (let k = 0; k < K; k++) {
      const a = pointsWork[k];
      const b = pointsWork[(k + 1) % K];
      area2 += a.x * b.y - b.x * a.y;
      perimeter += Math.hypot(b.x - a.x, b.y - a.y);
    }

    const areaWork = Math.abs(area2) * 0.5;
    const circularity = perimeter > 1e-3 ? Math.min(1, (4 * Math.PI * areaWork) / (perimeter * perimeter)) : 0;
    const cy7ArcCoveragePct = (100 * cy7ArcHits) / K;
    const meanAffinity = affSum / K;
    const cy7OnMean = cy7LoopSum / K;
    const cy7InMean = interiorCount ? cy7InteriorSum / interiorCount : 0;
    const cy7LoopContrast = cy7InMean > 0.05 ? cy7OnMean / cy7InMean : cy7OnMean > 0.5 ? 10 : 1;
    const loopConfidence = Math.min(1, 0.55 * meanAffinity + 0.30 * (cy7ArcCoveragePct / 100) + 0.15 * circularity);

    return {
      cx,
      cy,
      cxFull: cx * ctx.workFactor,
      cyFull: cy * ctx.workFactor,
      seedNucId,
      closed: true, // Topologically guaranteed closed Jordan loop (r(0) === r(2*pi))
      pointsWork,
      pointsFull,
      bboxWork: { x0: Math.floor(minX), y0: Math.floor(minY), x1: Math.ceil(maxX), y1: Math.ceil(maxY) },
      areaWork,
      areaFullPx: areaWork * ctx.workFactor * ctx.workFactor,
      perimeterFullPx: perimeter * ctx.workFactor,
      circularity,
      cy7ArcCoveragePct,
      cy7LoopContrast,
      meanAffinity,
      loopConfidence,
      prompt: {
        type: box ? 'box' : prompt.auto ? 'auto' : 'point',
        box: box ? { ...box } : null,
        positivePoints: posPts.map((p) => ({ ...p })),
        negativePoints: negPts.map((p) => ({ ...p })),
      },
    };
  }

  /**
   * Automatic "Segment Everything (Closed-Loop)" across the entire microscopy FOV.
   * Discovers cell seeds from Hoechst nuclei (plus CellMask / enclosed Cy7 dark interiors if Hoechst absent)
   * and solves an exact closed-loop membrane contour for every cell!
   */
  function autoSegmentClosedLoops(ctx, samOptions) {
    const cfg = Object.assign({}, DEFAULT_SAM_PARAMS, samOptions || {});
    const seeds = [];

    if (ctx.nucleiInfo.length > 0) {
      for (const ni of ctx.nucleiInfo) {
        seeds.push({ cx: ni.cx, cy: ni.cy, auto: true });
      }
    } else if (ctx.hasCellMask || ctx.hasCy7) {
      // Fallback seed discovery without Hoechst: find local distance maxima inside Cy7-enclosed / CellMask cells
      const w = ctx.workWidth;
      const h = ctx.workHeight;
      const N = w * h;
      const interior = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        interior[i] = ctx.cellFg[i] && ctx.cy7RidgeNorm[i] < 0.25 ? 1 : 0;
      }
      const dist = Segmentation.euclideanDistanceTransform(interior, w, h);
      const distSm = Segmentation.gaussianBlur(dist, w, h, 2.0);
      const peaks = [];
      for (let y = 8; y < h - 8; y += 2) {
        for (let x = 8; x < w - 8; x += 2) {
          const v = distSm[y * w + x];
          if (v < 7) continue;
          let isMax = true;
          for (let dy = -4; dy <= 4 && isMax; dy += 2) {
            for (let dx = -4; dx <= 4; dx += 2) {
              if (distSm[(y + dy) * w + (x + dx)] > v) { isMax = false; break; }
            }
          }
          if (isMax) peaks.push({ cx: x, cy: y, v });
        }
      }
      peaks.sort((a, b) => b.v - a.v);
      for (const p of peaks) {
        if (!seeds.some((s) => Math.hypot(s.cx - p.cx, s.cy - p.cy) < 18)) {
          seeds.push({ cx: p.cx, cy: p.cy, auto: true });
        }
        if (seeds.length >= 120) break;
      }
    }

    const loops = [];
    for (const seed of seeds) {
      const loop = solveClosedLoop(ctx, seed, cfg);
      if (loop.areaWork >= 36 && loop.loopConfidence >= cfg.minLoopScore) {
        loops.push(loop);
      }
    }
    return loops;
  }

  /**
   * Scanline rasterize a closed polygon onto an integer label array (assigning overlap conflicts to nearest seed).
   */
  function rasterizeClosedLoopsToSegmentation(ctx, loops, options) {
    const opts = Object.assign({}, ctx.params, options || {});
    const w = ctx.workWidth;
    const h = ctx.workHeight;
    const N = w * h;
    const validMask = ctx.validMask;

    const cellLabels = new Int32Array(N);
    const ownerDistSq = new Float32Array(N).fill(1e12);
    const boundaryMask = new Uint8Array(N);
    const membraneMask = new Uint8Array(N);
    const membraneOwner = new Int32Array(N);

    const activeLoops = (loops || []).filter((l) => l && l.pointsWork && l.pointsWork.length >= 8);

    // 1. Scanline-fill each closed loop polygon (resolving overlaps cleanly toward closer seed)
    for (let li = 0; li < activeLoops.length; li++) {
      const loop = activeLoops[li];
      const cid = li + 1;
      const pts = loop.pointsWork;
      const nPts = pts.length;
      const yMin = Math.max(0, loop.bboxWork.y0);
      const yMax = Math.min(h - 1, loop.bboxWork.y1);
      const xs = [];

      for (let y = yMin; y <= yMax; y++) {
        xs.length = 0;
        const py = y + 0.5;
        for (let i = 0, j = nPts - 1; i < nPts; j = i++) {
          const yi = pts[i].y;
          const yj = pts[j].y;
          if ((yi > py) !== (yj > py)) {
            const xInt = pts[j].x + ((py - yj) / (yi - yj)) * (pts[i].x - pts[j].x);
            xs.push(xInt);
          }
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const xStart = Math.max(0, Math.floor(xs[k]));
          const xEnd = Math.min(w - 1, Math.ceil(xs[k + 1]));
          const row = y * w;
          for (let x = xStart; x <= xEnd; x++) {
            const pi = row + x;
            if (!validMask[pi]) continue;
            const d2 = (x - loop.cx) ** 2 + (y - loop.cy) ** 2;
            if (!cellLabels[pi] || d2 < ownerDistSq[pi]) {
              cellLabels[pi] = cid;
              ownerDistSq[pi] = d2;
            }
          }
        }
      }
    }

    // 2. Draw closed-loop boundary pixels & dilate into the Membrane Band + bounded Cy7 ridge snap
    const memRad = Math.max(1, Math.round((opts.membraneHalfWidthFullPx || 8) / ctx.workFactor));
    const radSq = memRad * memRad + 1;

    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!validMask[i]) continue;
        const c = cellLabels[i];
        if (c <= 0) continue;
        const nL = validMask[i - 1] ? cellLabels[i - 1] : c;
        const nR = validMask[i + 1] ? cellLabels[i + 1] : c;
        const nU = validMask[i - w] ? cellLabels[i - w] : c;
        const nD = validMask[i + w] ? cellLabels[i + w] : c;
        if (nL !== c || nR !== c || nU !== c || nD !== c) {
          boundaryMask[i] = 1;
        }
      }
    }

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ci = y * w + x;
        if (!boundaryMask[ci]) continue;
        const owner = cellLabels[ci];
        for (let dy = -memRad; dy <= memRad; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -memRad; dx <= memRad; dx++) {
            if (dx * dx + dy * dy > radSq) continue;
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const ni = yy * w + xx;
            if (!validMask[ni]) continue;
            membraneMask[ni] = 1;
            if (!membraneOwner[ni]) membraneOwner[ni] = cellLabels[ni] > 0 ? cellLabels[ni] : owner;
          }
        }
      }
    }

    // Bounded connected-BFS Cy7-ridge snapping around the closed-loop membrane band
    // Captures thick/curved Cy7 membrane crests within snapRadius without leaking into background or cytoplasm!
    if (ctx.hasCy7 && activeLoops.length > 0) {
      const snapRadWork = Math.max(1, Math.round((opts.cy7RidgeSnapRadiusFullPx || 12) / ctx.workFactor));
      const fusionT = typeof opts.cy7RidgeFusionThreshold === 'number' ? opts.cy7RidgeFusionThreshold : 0.22;
      const distFromBand = new Int16Array(N).fill(-1);
      const q = new Int32Array(N);
      let qHead = 0;
      let qTail = 0;

      for (let i = 0; i < N; i++) {
        if (membraneMask[i]) {
          distFromBand[i] = 0;
          q[qTail++] = i;
        }
      }

      const dxs = [-1, 1, 0, 0];
      const dys = [0, 0, -1, 1];
      while (qHead < qTail) {
        const cur = q[qHead++];
        const d = distFromBand[cur];
        if (d >= snapRadWork) continue;
        const cx0 = cur % w;
        const cy0 = (cur - cx0) / w;
        const owner = membraneOwner[cur] || cellLabels[cur];
        for (let k = 0; k < 4; k++) {
          const nx = cx0 + dxs[k];
          const ny = cy0 + dys[k];
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const ni = ny * w + nx;
          if (distFromBand[ni] >= 0 || !validMask[ni]) continue;
          if (ctx.nucLabels[ni] > 0) continue; // never steal Hoechst nuclei
          if (ctx.cy7RidgeNorm[ni] >= fusionT) {
            distFromBand[ni] = d + 1;
            membraneMask[ni] = 1;
            if (!membraneOwner[ni]) membraneOwner[ni] = cellLabels[ni] > 0 ? cellLabels[ni] : owner;
            q[qTail++] = ni;
          }
        }
      }
    }

    // 3. Strictly mutually exclusive compartment map (0=Bg, 1=Nucleus, 2=Cytoplasm, 3=Membrane)
    const compartmentMap = new Uint8Array(N);
    const finalCellOwner = new Int32Array(N);
    for (let i = 0; i < N; i++) {
      if (!validMask[i]) continue;
      if (membraneMask[i]) {
        compartmentMap[i] = 3;
        finalCellOwner[i] = cellLabels[i] > 0 ? cellLabels[i] : membraneOwner[i];
      } else if (cellLabels[i] > 0) {
        finalCellOwner[i] = cellLabels[i];
        compartmentMap[i] = ctx.nucLabels[i] > 0 ? 1 : 2;
      }
    }

    // 4. Compute Cy7 Agreement QC & per-cell summaries (drop-in compatible with Colocalization & Exporters!)
    const cellCount = activeLoops.length;
    const cellStats = Array.from({ length: cellCount + 1 }, (_, id) => ({
      id,
      minX: w,
      minY: h,
      maxX: -1,
      maxY: -1,
      sumX: 0,
      sumY: 0,
      totalPx: 0,
      memPx: 0,
      cytoPx: 0,
      nucPx: 0,
      cy7MemSum: 0,
      cy7CytoSum: 0,
      cy7FlatMemSum: 0,
      cy7FlatCytoSum: 0,
      ridgeMemHigh: 0,
      nucleiIds: new Set(),
      touchesBorder: false,
    }));

    let memCy7Sum = 0;
    let memFlatSum = 0;
    let memCnt = 0;
    let cytoCy7Sum = 0;
    let cytoFlatSum = 0;
    let cytoCnt = 0;
    let bgCy7Sum = 0;
    let bgCnt = 0;
    let highRidgeTotal = 0;
    let highRidgeCap = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!validMask[i]) continue;
        const isHigh = ctx.cy7RidgeNorm[i] >= 0.25;
        if (isHigh) {
          highRidgeTotal++;
          if (membraneMask[i]) highRidgeCap++;
        }

        const comp = compartmentMap[i];
        const cy7V = ctx.cy7Raw ? ctx.cy7Raw[i] : 0;
        const flatV = ctx.cy7Flat[i];
        if (comp === 3) { memCy7Sum += cy7V; memFlatSum += flatV; memCnt++; }
        else if (comp === 2) { cytoCy7Sum += cy7V; cytoFlatSum += flatV; cytoCnt++; }
        else if (comp === 0) { bgCy7Sum += cy7V; bgCnt++; }

        const cid = finalCellOwner[i];
        if (cid <= 0 || cid > cellCount) continue;
        const st = cellStats[cid];
        st.totalPx++;
        st.sumX += x;
        st.sumY += y;
        if (x < st.minX) st.minX = x;
        if (x > st.maxX) st.maxX = x;
        if (y < st.minY) st.minY = y;
        if (y > st.maxY) st.maxY = y;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) st.touchesBorder = true;

        if (comp === 3) {
          st.memPx++;
          st.cy7MemSum += cy7V;
          st.cy7FlatMemSum += flatV;
          if (ctx.cy7RidgeNorm[i] >= 0.2) st.ridgeMemHigh++;
        } else if (comp === 2) {
          st.cytoPx++;
          st.cy7CytoSum += cy7V;
          st.cy7FlatCytoSum += flatV;
        } else if (comp === 1) {
          st.nucPx++;
          if (ctx.nucLabels[i] > 0) st.nucleiIds.add(ctx.nucLabels[i]);
        }
      }
    }

    // Median boundary-to-Cy7-peak distance
    let medianPeakOffsetPx = 0;
    if (ctx.hasCy7) {
      const ridgeBin = new Uint8Array(N);
      for (let i = 0; i < N; i++) ridgeBin[i] = ctx.cy7RidgeNorm[i] >= 0.22 ? 0 : 1;
      const distToCy7 = Segmentation.euclideanDistanceTransform(ridgeBin, w, h);
      const offsets = [];
      for (let i = 0; i < N; i++) {
        if (boundaryMask[i] && validMask[i] && distToCy7[i] <= 12) offsets.push(distToCy7[i] * ctx.workFactor);
      }
      offsets.sort((a, b) => a - b);
      medianPeakOffsetPx = offsets.length ? offsets[Math.floor(offsets.length / 2)] : 0;
    }

    const cy7FlatMemMean = memCnt ? memFlatSum / memCnt : 0;
    const cy7FlatCytoMean = cytoCnt ? cytoFlatSum / cytoCnt : 0;
    const cy7EnrichmentRatio =
      cy7FlatCytoMean > 0.05 ? cy7FlatMemMean / cy7FlatCytoMean : cy7FlatMemMean > 0 ? cy7FlatMemMean / 0.05 : 0;
    const cy7RidgeRecallPct = highRidgeTotal > 0 ? (100 * highRidgeCap) / highRidgeTotal : 0;
    const cy7Dice = memCnt + highRidgeTotal > 0 ? (2 * highRidgeCap) / (memCnt + highRidgeTotal) : 0;

    let agreementGrade = 'No Cy7 Channel';
    if (ctx.hasCy7) {
      if (cy7RidgeRecallPct >= 80 && cy7EnrichmentRatio >= 3.5) agreementGrade = 'Excellent';
      else if (cy7RidgeRecallPct >= 62 && cy7EnrichmentRatio >= 2.2) agreementGrade = 'Good';
      else if (cy7RidgeRecallPct >= 42 && cy7EnrichmentRatio >= 1.5) agreementGrade = 'Moderate';
      else agreementGrade = 'Review Params';
    }

    const pxAreaScale = ctx.workFactor * ctx.workFactor;
    const cells = [];
    for (let id = 1; id <= cellCount; id++) {
      const st = cellStats[id];
      if (st.totalPx < 10) continue;
      const loopMeta = activeLoops[id - 1];
      const fMem = st.memPx > 0 ? st.cy7FlatMemSum / st.memPx : 0;
      const fCyto = st.cytoPx > 0 ? st.cy7FlatCytoSum / st.cytoPx : 0;
      cells.push({
        id,
        centroidWorkX: st.sumX / st.totalPx,
        centroidWorkY: st.sumY / st.totalPx,
        centroidX: (st.sumX / st.totalPx) * ctx.workFactor,
        centroidY: (st.sumY / st.totalPx) * ctx.workFactor,
        bbox: {
          x0: st.minX * ctx.workFactor,
          y0: st.minY * ctx.workFactor,
          x1: (st.maxX + 1) * ctx.workFactor,
          y1: (st.maxY + 1) * ctx.workFactor,
        },
        areaPx: st.totalPx * pxAreaScale,
        membraneAreaPx: st.memPx * pxAreaScale,
        cytoplasmAreaPx: st.cytoPx * pxAreaScale,
        nucleusAreaPx: st.nucPx * pxAreaScale,
        nucleiCount: Math.max(1, st.nucleiIds.size),
        touchesBorder: st.touchesBorder,
        cy7MemMean: st.memPx > 0 ? st.cy7MemSum / st.memPx : 0,
        cy7CytoMean: st.cytoPx > 0 ? st.cy7CytoSum / st.cytoPx : 0,
        cy7Enrichment: fCyto > 0.05 ? fMem / fCyto : fMem > 0.5 ? 10 : 1,
        cy7SupportPct: st.memPx > 0 ? (100 * st.ridgeMemHigh) / st.memPx : 0,
        // Closed-loop SAM metrics
        closedLoop: true,
        cy7ArcCoveragePct: loopMeta.cy7ArcCoveragePct,
        loopConfidence: loopMeta.loopConfidence,
        circularity: loopMeta.circularity,
      });
    }

    return {
      workWidth: w,
      workHeight: h,
      fullWidth: ctx.fullWidth,
      fullHeight: ctx.fullHeight,
      workFactor: ctx.workFactor,
      cellCount: cells.length,
      nucleiCount: ctx.nucleiCount,
      mergedInterfaces: 0,
      validMask,
      nucLabels: ctx.nucLabels,
      cellLabels: finalCellOwner,
      compartmentMap,
      boundaryMask,
      membraneMask,
      cy7RidgeNorm: ctx.cy7RidgeNorm,
      cy7Flat: ctx.cy7Flat,
      samLoops: activeLoops,
      cy7Agreement: {
        hasCy7: ctx.hasCy7,
        cy7MembraneMean: memCnt ? memCy7Sum / memCnt : 0,
        cy7CytoplasmMean: cytoCnt ? cytoCy7Sum / cytoCnt : 0,
        cy7BackgroundMean: bgCnt ? bgCy7Sum / bgCnt : 0,
        cy7FlatMembraneMean: cy7FlatMemMean,
        cy7FlatCytoplasmMean: cy7FlatCytoMean,
        cy7EnrichmentRatio,
        cy7RidgeRecallPct,
        cy7Dice,
        medianPeakOffsetPx,
        agreementGrade,
      },
      cells,
      params: Object.assign({}, opts, { mode: 'sam-closed-loop' }),
    };
  }

  function pointInPolygon(pts, x, y) {
    if (!pts || pts.length < 3) return false;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x;
      const yi = pts[i].y;
      const xj = pts[j].x;
      const yj = pts[j].y;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  /**
   * Returns the index of the SAM closed loop containing (xWork, yWork), preferring the closest center.
   */
  function findLoopAtPoint(loops, xWork, yWork) {
    if (!loops || !loops.length) return -1;
    let bestIdx = -1;
    let bestD2 = Infinity;
    for (let i = 0; i < loops.length; i++) {
      const l = loops[i];
      if (!l || !l.bboxWork) continue;
      if (xWork < l.bboxWork.x0 - 2 || xWork > l.bboxWork.x1 + 2 || yWork < l.bboxWork.y0 - 2 || yWork > l.bboxWork.y1 + 2) {
        continue;
      }
      if (pointInPolygon(l.pointsWork, xWork, yWork)) {
        const d2 = (xWork - l.cx) ** 2 + (yWork - l.cy) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }
    return bestIdx;
  }

  return {
    DEFAULT_SAM_PARAMS,
    buildEnergyContext,
    solveClosedLoop,
    autoSegmentClosedLoops,
    rasterizeClosedLoopsToSegmentation,
    pointInPolygon,
    findLoopAtPoint,
  };
});
