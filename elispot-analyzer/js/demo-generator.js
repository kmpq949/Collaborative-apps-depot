/**
 * SpotSight — Realistic Synthetic EVOS M7000 Brightfield 96-Well ELISPOT Generator
 *
 * Generates realistic colorimetric PVDF membrane well images (BCIP/NBT purple-blue or AEC red)
 * complete with dark circular well wall, subtle meniscus vignette, uneven brightfield illumination,
 * Gaussian-profile spots of varied sizes, occasional confluent touching pairs, and rare fiber artifacts.
 *
 * Also supplies a realistic 96-well PBMC IFN-gamma ELISPOT plate layout (4 Donors x 6 Conditions x 4 replicates).
 */
(function (root) {
  'use strict';

  const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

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

  /**
   * Renders a single synthetic EVOS M7000 brightfield colorimetric well image into RGBA bytes.
   *
   * @param {Object} opts
   * @param {number} opts.size - Image width & height in px (e.g. 320 or 440)
   * @param {number} opts.spotCount - Target number of biological spots inside the membrane
   * @param {number} opts.seed - Deterministic PRNG seed
   * @param {string} opts.stain - 'bcip_nbt' | 'aec_red' | 'tmb_blue'
   * @param {boolean} opts.addFiber - Inject a thin non-circular dust fiber to test circularity rejection
   * @param {boolean} opts.addConfluentPairs - Force a few touching pairs to test watershed splitting
   * @returns {{ width, height, rgba, groundTruthSpots }}
   */
  function generateSyntheticWell(opts = {}) {
    const size = opts.size || 320;
    const targetSpots = opts.spotCount !== undefined ? opts.spotCount : 35;
    const rand = mulberry32(opts.seed || 1001);
    const stain = opts.stain || 'bcip_nbt';
    const width = size;
    const height = size;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Slight realistic stage offset of well center (+/- 2.5%)
    const cx = width * (0.5 + (rand() - 0.5) * 0.04);
    const cy = height * (0.5 + (rand() - 0.5) * 0.04);
    const wellR = size * (0.435 + (rand() - 0.5) * 0.015);
    const innerR = wellR * 0.87;

    // Illumination gradient (gentle EVOS brightfield shading)
    const gradX = (rand() - 0.5) * 18;
    const gradY = (rand() - 0.5) * 18;
    const baseR = 236 + (rand() - 0.5) * 6;
    const baseG = 233 + (rand() - 0.5) * 6;
    const baseB = 228 + (rand() - 0.5) * 6;

    // Stain optical absorption color vector (subtractive from bright membrane)
    // BCIP/NBT = deep violet-indigo; AEC = rust crimson; TMB = deep cobalt blue
    const stainAbs =
      stain === 'aec_red'
        ? [0.22, 0.82, 0.86]
        : stain === 'tmb_blue'
          ? [0.88, 0.45, 0.14]
          : [0.68, 0.78, 0.34]; // BCIP/NBT purple-blue

    // 1. Render background membrane + dark circular plastic well wall + meniscus shading
    for (let y = 0; y < height; y++) {
      const dy = y - cy;
      const ny = dy / wellR;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const nx = dx / wellR;
        const distNorm = Math.sqrt(nx * nx + ny * ny);
        const o = (row + x) * 4;

        // Subtle PVDF membrane pore texture
        const noise = (rand() - 0.5) * 7;

        if (distNorm > 1.03) {
          // Dark well wall outside membrane
          const wall = 28 + Math.max(0, (1.2 - distNorm) * 20) + noise * 0.4;
          rgba[o] = wall;
          rgba[o + 1] = wall + 1;
          rgba[o + 2] = wall + 3;
          rgba[o + 3] = 255;
        } else {
          // Smooth meniscus dark ring transition from distNorm 0.90 -> 1.03
          let edgeFactor = 1.0;
          if (distNorm > 0.88) {
            const t = (distNorm - 0.88) / 0.15;
            edgeFactor = Math.max(0.12, 1 - t * t * 0.88);
          } else {
            // Subtle center-to-edge brightfield vignetting
            edgeFactor = 1 - 0.055 * distNorm * distNorm;
          }

          const illum = gradX * nx + gradY * ny;
          rgba[o] = Math.max(0, Math.min(255, Math.round((baseR + illum) * edgeFactor + noise)));
          rgba[o + 1] = Math.max(0, Math.min(255, Math.round((baseG + illum) * edgeFactor + noise)));
          rgba[o + 2] = Math.max(0, Math.min(255, Math.round((baseB + illum) * edgeFactor + noise)));
          rgba[o + 3] = 255;
        }
      }
    }

    // 2. Sample spot centers & realistic ELISPOT spot sizes/intensities
    const groundTruthSpots = [];
    const scale = size / 320;
    const minSep = Math.max(4.5 * scale, targetSpots > 180 ? 3.5 * scale : 6.0 * scale);

    // Optional intentional confluent pairs (touching halos, distinct cores)
    const pairsToAdd = opts.addConfluentPairs && targetSpots >= 6 ? Math.min(3, Math.floor(targetSpots / 8)) : 0;
    for (let p = 0; p < pairsToAdd; p++) {
      const ang = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * innerR * 0.72;
      const sx = cx + Math.cos(ang) * rad;
      const sy = cy + Math.sin(ang) * rad;
      const r1 = (3.4 + rand() * 1.8) * scale;
      const r2 = (3.1 + rand() * 1.6) * scale;
      const pairAng = rand() * Math.PI * 2;
      const offset = (r1 + r2) * 1.02; // Halos overlap, cores ~2 radii apart
      groundTruthSpots.push({ x: sx, y: sy, r: r1, strength: 0.72 + rand() * 0.24 });
      groundTruthSpots.push({
        x: sx + Math.cos(pairAng) * offset,
        y: sy + Math.sin(pairAng) * offset,
        r: r2,
        strength: 0.68 + rand() * 0.25,
      });
    }

    let attempts = 0;
    const maxAttempts = targetSpots * 25 + 100;
    while (groundTruthSpots.length < targetSpots && attempts < maxAttempts) {
      attempts++;
      const ang = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * innerR * 0.94;
      const sx = cx + Math.cos(ang) * rad;
      const sy = cy + Math.sin(ang) * rad;

      // Avoid heavy overlap unless well is very dense
      let tooClose = false;
      for (let i = 0; i < groundTruthSpots.length; i++) {
        const g = groundTruthSpots[i];
        const d = Math.hypot(sx - g.x, sy - g.y);
        if (d < minSep) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      // Log-normal-like ELISPOT spot radius distribution (some tiny cytokine specks, most medium, few large bright producers)
      const u = rand();
      const baseRadius = u < 0.2 ? 2.2 + rand() * 1.0 : u < 0.82 ? 3.0 + rand() * 2.2 : 5.0 + rand() * 2.6;
      const strength = 0.45 + rand() * 0.5;
      groundTruthSpots.push({ x: sx, y: sy, r: baseRadius * scale, strength });
    }

    // 3. Paint each ELISPOT spot with realistic dark center + soft diffusion halo (cytokine diffusion profile)
    for (const s of groundTruthSpots) {
      const paintR = Math.ceil(s.r * 2.4);
      const x0 = Math.max(0, Math.floor(s.x - paintR));
      const x1 = Math.min(width - 1, Math.ceil(s.x + paintR));
      const y0 = Math.max(0, Math.floor(s.y - paintR));
      const y1 = Math.min(height - 1, Math.ceil(s.y + paintR));
      const inv2SigmaSq = 1 / (2 * s.r * s.r * 0.58);

      for (let y = y0; y <= y1; y++) {
        const dy = y - s.y;
        const row = y * width;
        for (let x = x0; x <= x1; x++) {
          const dx = x - s.x;
          const dSq = dx * dx + dy * dy;
          if (dSq > paintR * paintR) continue;
          const profile = Math.exp(-dSq * inv2SigmaSq) * s.strength;
          const o = (row + x) * 4;
          // Multiplicative Beer-Lambert attenuation
          rgba[o] = Math.max(12, Math.round(rgba[o] * (1 - profile * stainAbs[0])));
          rgba[o + 1] = Math.max(12, Math.round(rgba[o + 1] * (1 - profile * stainAbs[1])));
          rgba[o + 2] = Math.max(12, Math.round(rgba[o + 2] * (1 - profile * stainAbs[2])));
        }
      }
    }

    // 4. Optional dust fiber artifact (long thin dark line, low circularity < 0.25)
    if (opts.addFiber) {
      const fx0 = cx - innerR * 0.35 + (rand() - 0.5) * 20;
      const fy0 = cy + innerR * 0.28 + (rand() - 0.5) * 20;
      const fLen = 34 * scale;
      const fAng = 0.4 + rand() * 0.7;
      for (let t = 0; t <= fLen; t += 0.5) {
        const px = Math.round(fx0 + Math.cos(fAng) * t);
        const py = Math.round(fy0 + Math.sin(fAng) * t + Math.sin(t * 0.15) * 1.4);
        for (let oy = -1; oy <= 0; oy++) {
          for (let ox = -1; ox <= 0; ox++) {
            const xx = px + ox;
            const yy = py + oy;
            if (xx >= 0 && xx < width && yy >= 0 && yy < height) {
              const o = (yy * width + xx) * 4;
              rgba[o] = Math.round(rgba[o] * 0.35);
              rgba[o + 1] = Math.round(rgba[o + 1] * 0.35);
              rgba[o + 2] = Math.round(rgba[o + 2] * 0.38);
            }
          }
        }
      }
    }

    return {
      width,
      height,
      rgba,
      roiTruth: { cx, cy, wellR },
      groundTruthSpots,
    };
  }

  /**
   * Builds a realistic 96-well IFN-gamma PBMC ELISPOT demo plate specification:
   *  - 4 Donors (Rows A-B = Donor 1, C-D = Donor 2, E-F = Donor 3, G-H = Donor 4)
   *  - 6 Conditions in quadruplicates (Cols 1-2, 3-4, 5-6, 7-8, 9-10, 11-12):
   *      Media (Neg Ctrl), Peptide Pool A, Peptide Pool B, Peptide Pool C, CEF Recall Pool, PHA (Pos Ctrl)
   *  - Realistic EVOS M7000 filenames: EVOS_IFNgamma_Plate1_p00_0_A01f00d4.TIF
   */
  function getDemoPlateSpec() {
    const donors = ['Donor 01', 'Donor 02', 'Donor 03', 'Donor 04'];
    const conditions = [
      { group: 'Media (Neg Ctrl)', role: 'negative', color: '#64748B', means: [3, 4, 2, 5] },
      { group: 'Peptide Pool A', role: 'sample', color: '#0F766E', means: [62, 18, 94, 5] },
      { group: 'Peptide Pool B', role: 'sample', color: '#0369A1', means: [28, 76, 42, 110] },
      { group: 'Peptide Pool C', role: 'sample', color: '#B45309', means: [8, 11, 56, 34] },
      { group: 'CEF Recall', role: 'sample', color: '#15803D', means: [118, 88, 132, 72] },
      { group: 'PHA (Pos Ctrl)', role: 'positive', color: '#BE123C', means: [245, 228, 260, 215] },
    ];

    const rand = mulberry32(20261126);
    const wells = [];

    for (let r = 0; r < 8; r++) {
      const donorIdx = Math.floor(r / 2);
      const donor = donors[donorIdx];
      for (let c = 0; c < 12; c++) {
        const condIdx = Math.floor(c / 2);
        const cond = conditions[condIdx];
        const wellId = `${ROWS[r]}${String(c + 1).padStart(2, '0')}`;
        const baseMean = cond.means[donorIdx];
        // Poisson-like replicate variance (~12% CV)
        const jitter = (rand() - 0.5) * 2 * Math.max(2, baseMean * 0.14);
        const spotCount = Math.max(0, Math.round(baseMean + jitter));

        wells.push({
          wellId,
          filename: `EVOS_IFNgamma_Plate1_p00_0_${wellId}f00d4.TIF`,
          donor,
          group: cond.group,
          role: cond.role,
          cellsPerWell: 200000,
          targetSpots: spotCount,
          seed: 5000 + r * 31 + c * 7,
          addFiber: wellId === 'B03' || wellId === 'E07',
          addConfluentPairs: spotCount >= 40,
        });
      }
    }

    return {
      plateName: 'Demo_IFNgamma_PBMC_EVOS7000',
      stainPreset: 'bcip_nbt',
      cellsPerWellDefault: 200000,
      wells,
    };
  }

  const api = {
    generateSyntheticWell,
    getDemoPlateSpec,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SpotSight = root.SpotSight || {};
    root.SpotSight.DemoGenerator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
