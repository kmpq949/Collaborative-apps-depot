/*
 * MembraneColoc Studio — Realistic 4-Channel Synthetic Fluorescence Microscopy Demo Generator
 * Zero external dependencies. Dual browser / Node.js module.
 *
 * Generates a realistic 512x512 4-channel microscopy FOV mimicking:
 *   - Hoechst 33342 (nuclei, oval chromatin-textured shapes, including 1 binucleated cell)
 *   - POI in FITC (both plasma-membrane-localized arcs/puncta and internalized cytoplasmic puncta)
 *   - CellMask in Texas Red (whole-cell body with bright cytoplasm & nucleoli)
 *   - CellBrite in Cy7 (true plasma membrane ridges along free edges & cell-cell junctions,
 *     plus realistic uneven illumination haze & sCMOS shot noise)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.DemoData = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussianNoise(rng) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  /**
   * Generate a realistic synthetic 4-channel dataset.
   * @param {Object} options - { width: 512, height: 512, seed: 2026, phenotype: 'mixed' | 'membrane' | 'internalized' }
   */
  function generateDemoDataset(options) {
    const opts = Object.assign({ width: 512, height: 512, seed: 2026, phenotype: 'mixed' }, options || {});
    const W = opts.width;
    const H = opts.height;
    const N = W * H;
    const rng = mulberry32(opts.seed);

    // Define 14 realistic adherent cells (some touching with shared junctions, some free, irregular lobes)
    const specs = [
      { cx: 88, cy: 86, rx: 56, ry: 48, ang: 0.25, nRx: 21, nRy: 16, memPoi: 0.85, cytoPuncta: 6 },
      { cx: 186, cy: 78, rx: 58, ry: 50, ang: -0.3, nRx: 22, nRy: 17, memPoi: 0.75, cytoPuncta: 8 },
      { cx: 294, cy: 84, rx: 62, ry: 48, ang: 0.15, nRx: 20, nRy: 18, memPoi: 0.55, cytoPuncta: 11 },
      { cx: 416, cy: 96, rx: 64, ry: 54, ang: -0.4, nRx: 23, nRy: 17, memPoi: 0.90, cytoPuncta: 5 },
      { cx: 78, cy: 204, rx: 58, ry: 56, ang: 0.5, nRx: 19, nRy: 16, memPoi: 0.65, cytoPuncta: 9 },
      { cx: 188, cy: 196, rx: 64, ry: 56, ang: -0.2, nRx: 22, nRy: 19, memPoi: 0.92, cytoPuncta: 7 },
      { cx: 308, cy: 214, rx: 66, ry: 60, ang: 0.35, nRx: 21, nRy: 18, memPoi: 0.40, cytoPuncta: 15 },
      { cx: 428, cy: 218, rx: 58, ry: 52, ang: -0.15, nRx: 20, nRy: 17, memPoi: 0.82, cytoPuncta: 8 },
      { cx: 92, cy: 328, rx: 62, ry: 54, ang: -0.35, nRx: 22, nRy: 18, memPoi: 0.78, cytoPuncta: 10 },
      { cx: 208, cy: 320, rx: 60, ry: 56, ang: 0.2, nRx: 21, nRy: 16, memPoi: 0.88, cytoPuncta: 6 },
      { cx: 324, cy: 336, rx: 64, ry: 56, ang: -0.25, nRx: 23, nRy: 18, memPoi: 0.50, cytoPuncta: 14 },
      { cx: 432, cy: 344, rx: 54, ry: 50, ang: 0.4, nRx: 19, nRy: 15, memPoi: 0.70, cytoPuncta: 9 },
      { cx: 144, cy: 436, rx: 62, ry: 48, ang: 0.1, nRx: 21, nRy: 17, memPoi: 0.84, cytoPuncta: 7 },
      { cx: 278, cy: 444, rx: 64, ry: 46, ang: -0.2, nRx: 22, nRy: 16, memPoi: 0.62, cytoPuncta: 11 },
    ];

    const scaleX = W / 512;
    const scaleY = H / 512;
    const cells = specs.map((s, idx) => ({
      id: idx + 1,
      cx: s.cx * scaleX,
      cy: s.cy * scaleY,
      rx: s.rx * scaleX,
      ry: s.ry * scaleY,
      ang: s.ang,
      cos: Math.cos(s.ang),
      sin: Math.sin(s.ang),
      nRx: s.nRx * scaleX,
      nRy: s.nRy * scaleY,
      lobeFreq1: 3 + (idx % 3),
      lobePhase1: rng() * Math.PI * 2,
      lobeAmp1: 0.08 + rng() * 0.06,
      lobeFreq2: 5,
      lobePhase2: rng() * Math.PI * 2,
      lobeAmp2: 0.04 + rng() * 0.03,
      memPoi:
        opts.phenotype === 'membrane'
          ? 0.95
          : opts.phenotype === 'internalized'
          ? 0.15
          : s.memPoi,
      cytoPuncta:
        opts.phenotype === 'membrane'
          ? Math.max(2, Math.round(s.cytoPuncta * 0.35))
          : opts.phenotype === 'internalized'
          ? Math.round(s.cytoPuncta * 2.2)
          : s.cytoPuncta,
      cy7Strength: 0.75 + rng() * 0.45,
      cmStrength: 0.78 + rng() * 0.35,
    }));

    // Assign each pixel to owning cell using smooth organic radial field (nearest normalized distance < 1.0)
    const owner = new Int32Array(N);
    const normDist = new Float32Array(N);
    const secondDist = new Float32Array(N);
    normDist.fill(99);
    secondDist.fill(99);

    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        let bestD = 99;
        let secD = 99;
        let bestId = 0;
        for (let k = 0; k < cells.length; k++) {
          const c = cells[k];
          const dx = x - c.cx;
          const dy = y - c.cy;
          const rx = dx * c.cos + dy * c.sin;
          const ry = -dx * c.sin + dy * c.cos;
          const theta = Math.atan2(ry, rx);
          const wobble =
            1 +
            c.lobeAmp1 * Math.cos(c.lobeFreq1 * theta + c.lobePhase1) +
            c.lobeAmp2 * Math.sin(c.lobeFreq2 * theta + c.lobePhase2);
          const d = Math.hypot(rx / (c.rx * wobble), ry / (c.ry * wobble));
          if (d < bestD) {
            secD = bestD;
            bestD = d;
            bestId = c.id;
          } else if (d < secD) {
            secD = d;
          }
        }
        if (bestD <= 1.0) {
          owner[row + x] = bestId;
          normDist[row + x] = bestD;
          secondDist[row + x] = secD;
        }
      }
    }

    const hoechst = new Float32Array(N);
    const poi = new Float32Array(N);
    const cellmask = new Float32Array(N);
    const cy7 = new Float32Array(N);

    // Pre-generate intracellular and membrane POI puncta
    const puncta = [];
    for (const c of cells) {
      // Cytoplasmic internalized puncta
      for (let p = 0; p < c.cytoPuncta; p++) {
        const theta = rng() * Math.PI * 2;
        const radFrac = 0.42 + rng() * 0.44;
        const px = c.cx + Math.cos(theta) * c.rx * radFrac * 0.88;
        const py = c.cy + Math.sin(theta) * c.ry * radFrac * 0.88;
        puncta.push({ x: px, y: py, sigma: (1.5 + rng() * 2.2) * scaleX, amp: 85 + rng() * 140 });
      }
      // Membrane-associated POI clusters right on cell rim
      const memClusters = Math.round(4 + c.memPoi * 8);
      for (let p = 0; p < memClusters; p++) {
        const theta = rng() * Math.PI * 2;
        const wobble =
          1 +
          c.lobeAmp1 * Math.cos(c.lobeFreq1 * theta + c.lobePhase1) +
          c.lobeAmp2 * Math.sin(c.lobeFreq2 * theta + c.lobePhase2);
        const lx = Math.cos(theta) * c.rx * wobble * 0.96;
        const ly = Math.sin(theta) * c.ry * wobble * 0.96;
        const px = c.cx + lx * c.cos - ly * c.sin;
        const py = c.cy + lx * c.sin + ly * c.cos;
        puncta.push({ x: px, y: py, sigma: (1.8 + rng() * 1.8) * scaleX, amp: (60 + rng() * 130) * c.memPoi });
      }
    }

    // Distance to true cell boundary (both free outer border AND cell-cell junction!)
    const isEdge = new Uint8Array(N);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const o = owner[i];
        if (o <= 0) continue;
        if (owner[i - 1] !== o || owner[i + 1] !== o || owner[i - W] !== o || owner[i + W] !== o) {
          isEdge[i] = 1;
        }
      }
    }

    // Compute smooth membrane band profile around true cell edges (Gaussian PSF width ~2.2 px at 512)
    const memBand = new Float32Array(N);
    const bandR = Math.max(3, Math.round(4.5 * scaleX));
    const inv2s2 = 1 / (2 * Math.pow(1.9 * scaleX, 2));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!isEdge[y * W + x]) continue;
        const cid = owner[y * W + x];
        const strength = cells[cid - 1].cy7Strength;
        for (let dy = -bandR; dy <= bandR; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -bandR; dx <= bandR; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            const g = Math.exp(-(dx * dx + dy * dy) * inv2s2) * strength;
            const ni = yy * W + xx;
            if (g > memBand[ni]) memBand[ni] = g;
          }
        }
      }
    }

    // Populate all 4 channels pixel by pixel
    for (let y = 0; y < H; y++) {
      const row = y * W;
      // Subtle vertical illumination band + diffuse central haze (realistic Cy7 optics!)
      const colStripe = 2.5 * Math.sin((xRatio(y, H) * 0.2) + 0.5);
      for (let x = 0; x < W; x++) {
        const i = row + x;
        const cid = owner[i];
        const haze = 10 + 11 * Math.exp(-((x - W * 0.52) ** 2 / (W * W * 0.08) + (y - H * 0.52) ** 2 / (H * H * 0.16)));
        const verticalShade = 2.5 * Math.sin((x / W) * Math.PI * 5);

        let hVal = Math.max(0, 1.5 + gaussianNoise(rng) * 1.2);
        let cmVal = Math.max(0, 3.0 + gaussianNoise(rng) * 1.5);
        let cy7Val = haze + verticalShade + colStripe * 0.2 + gaussianNoise(rng) * 4.5;
        let poiVal = Math.max(0, 1.8 + gaussianNoise(rng) * 1.2);

        if (cid > 0) {
          const c = cells[cid - 1];
          const d = normDist[i];
          // Whole-cell CellMask (Texas Red): bright cytoplasm + slightly brighter perinuclear/nucleolar spots
          const edgeRoll = d > 0.88 ? Math.max(0, 1 - (d - 0.88) / 0.14) : 1;
          cmVal += (88 + 38 * (1 - d * 0.65)) * c.cmStrength * edgeRoll + gaussianNoise(rng) * 5;

          // Hoechst 33342 nucleus
          const dx = x - c.cx;
          const dy = y - c.cy;
          const rx = dx * c.cos + dy * c.sin;
          const ry = -dx * c.sin + dy * c.cos;
          const nd = Math.hypot(rx / c.nRx, ry / c.nRy);
          if (nd < 1.08) {
            const chromatin = 0.8 + 0.22 * Math.sin(x * 0.45 + c.id) * Math.cos(y * 0.45 - c.id);
            const falloff = nd < 0.85 ? 1 : Math.max(0, 1 - (nd - 0.85) / 0.23);
            hVal += 165 * chromatin * falloff + gaussianNoise(rng) * 7;
            // Bright CellMask nucleolus inside nucleus (tests nucleolus immunity!)
            if (nd < 0.42) cmVal += 42 * (1 - nd / 0.42);
          }

          // Diffuse membrane-bound POI rim (colocalized with Cy7!)
          if (memBand[i] > 0.08) {
            const arcMod = 0.45 + 0.55 * Math.max(0, Math.sin(Math.atan2(dy, dx) * 2 + c.id * 1.7));
            poiVal += 68 * c.memPoi * memBand[i] * arcMod;
          }
        }

        // CellBrite (Cy7) crisp plasma membrane signal
        cy7Val += 58 * memBand[i] + (memBand[i] > 0.1 ? gaussianNoise(rng) * 5.5 : 0);

        hoechst[i] = Math.min(255, Math.max(0, hVal));
        cellmask[i] = Math.min(255, Math.max(0, cmVal));
        cy7[i] = Math.min(255, Math.max(0, cy7Val));
        poi[i] = Math.min(255, Math.max(0, poiVal));
      }
    }

    // Add POI puncta
    for (const p of puncta) {
      const r = Math.ceil(p.sigma * 3);
      const inv = 1 / (2 * p.sigma * p.sigma);
      const x0 = Math.max(0, Math.floor(p.x - r));
      const x1 = Math.min(W - 1, Math.ceil(p.x + r));
      const y0 = Math.max(0, Math.floor(p.y - r));
      const y1 = Math.min(H - 1, Math.ceil(p.y + r));
      for (let y = y0; y <= y1; y++) {
        const dy2 = (y - p.y) ** 2;
        const row = y * W;
        for (let x = x0; x <= x1; x++) {
          const val = p.amp * Math.exp(-((x - p.x) ** 2 + dy2) * inv);
          poi[row + x] = Math.min(255, poi[row + x] + val);
        }
      }
    }

    return {
      name: `Demo_4Ch_MembraneColoc_${opts.phenotype}_FOV1`,
      width: W,
      height: H,
      umPerPixel: 0.25,
      scaleBarBox: null,
      channels: {
        hoechst: { filename: 'Demo_Hoechst33342.tif', rawIntensity: hoechst, maxPossible: 255, bitsPerSample: 8 },
        poi: { filename: 'Demo_POI_FITC.tif', rawIntensity: poi, maxPossible: 255, bitsPerSample: 8 },
        cellmask: { filename: 'Demo_CellMask_TxRed.tif', rawIntensity: cellmask, maxPossible: 255, bitsPerSample: 8 },
        cy7: { filename: 'Demo_CellBrite_Cy7.tif', rawIntensity: cy7, maxPossible: 255, bitsPerSample: 8 },
      },
      groundTruth: {
        cellCount: cells.length,
        membraneEdgeMask: isEdge,
      },
    };
  }

  function xRatio(v, max) {
    return max > 0 ? v / max : 0;
  }

  return {
    generateDemoDataset,
  };
});
