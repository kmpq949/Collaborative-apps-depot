/**
 * SeneQuant — Realistic Synthetic SA-β-Gal Brightfield Image & Plate Demo Generator
 *
 * Generates realistic phase-contrast / brightfield SA-β-gal microscopy fields directly in memory
 * (zero external assets required) with:
 *  - Brightfield background & mild cool/warm illumination cast
 *  - Unstained proliferating cells (compact oval morphology, gray cytoplasm, subtle nucleus, bright phase halo)
 *  - Senescent SA-β-gal+ cells (enlarged flattened irregular morphology, perinuclear-to-cytoplasmic
 *    X-gal 5,5'-dibromo-4,4'-dichloro-indigo blue staining across Weak +, Moderate ++, Strong +++ grades)
 *  - Two ready-to-run Demo Assays:
 *      1) 96-Well Doxorubicin Senescence Induction & Navitoclax Senolytic Clearance Plate
 *      2) 384-Well HTS Senomorphic / Senolytic Screening Plate (full 16×24 heatmap + Z'-factor QC)
 */
(function (root) {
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

  function clamp255(v) {
    return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
  }

  /**
   * Renders a synthetic brightfield + phase-contrast SA-β-gal microscopy FOV into an RGBA buffer.
   *
   * @param {Object} opts
   * @param {number} opts.width
   * @param {number} opts.height
   * @param {number} opts.cellCount - Target number of cells in FOV
   * @param {number} opts.senescentFraction - Fraction of cells that are SA-β-gal+ (0..1)
   * @param {number} opts.stainStrength - Mean X-gal intensity factor for positive cells (0.4..1.4)
   * @param {number} opts.seed - Deterministic PRNG seed
   */
  function generateSyntheticField(opts) {
    const width = opts.width || 360;
    const height = opts.height || 240;
    const cellCount = Math.max(12, Math.min(220, Math.round(opts.cellCount || 72)));
    const senFrac = Math.max(0, Math.min(1, opts.senescentFraction ?? 0.45));
    const stainStrength = opts.stainStrength ?? 1.0;
    const rng = mulberry32(opts.seed || 1337);

    const n = width * height;
    const rBuf = new Float32Array(n);
    const gBuf = new Float32Array(n);
    const bBuf = new Float32Array(n);

    // Subtle cool-cyan brightfield illumination background with gentle meniscus gradient
    const bgBaseR = 224 + (rng() - 0.5) * 6;
    const bgBaseG = 242 + (rng() - 0.5) * 6;
    const bgBaseB = 244 + (rng() - 0.5) * 6;
    const cxImg = width * (0.45 + rng() * 0.1);
    const cyImg = height * (0.45 + rng() * 0.1);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const dx = (x - cxImg) / width;
        const dy = (y - cyImg) / height;
        const vig = 1 - 0.045 * (dx * dx + dy * dy);
        const noise = (rng() - 0.5) * 4.5;
        rBuf[row + x] = bgBaseR * vig + noise;
        gBuf[row + x] = bgBaseG * vig + noise;
        bBuf[row + x] = bgBaseB * vig + noise;
      }
    }

    // Place non-overlapping (lightly touching) single cells using Poisson-like jittered placement
    const placed = [];
    const maxAttempts = cellCount * 22;
    for (let attempt = 0; attempt < maxAttempts && placed.length < cellCount; attempt++) {
      const isSen = rng() < senFrac;
      // Senescent cells are noticeably larger & flatter (1.35x–1.75x diameter)
      const rx = isSen ? 9.5 + rng() * 6.5 : 6.2 + rng() * 3.5;
      const ry = rx * (0.68 + rng() * 0.42);
      const angle = rng() * Math.PI;
      const margin = 6;
      const cx = margin + rng() * (width - 2 * margin);
      const cy = margin + rng() * (height - 2 * margin);

      let collides = false;
      const rad = 0.5 * (rx + ry);
      for (let k = 0; k < placed.length; k++) {
        const o = placed[k];
        const minD = (rad + o.rad) * 0.88;
        const ddx = cx - o.cx;
        const ddy = cy - o.cy;
        if (ddx * ddx + ddy * ddy < minD * minD) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        const intensity = isSen ? (0.32 + rng() * 0.82) * stainStrength : 0;
        placed.push({
          cx,
          cy,
          rx,
          ry,
          rad,
          cosA: Math.cos(angle),
          sinA: Math.sin(angle),
          isSen,
          intensity,
          lobeAmp: isSen ? 0.14 + rng() * 0.16 : 0.05 + rng() * 0.08,
          lobeFreq: 2 + Math.floor(rng() * 3),
          lobePhase: rng() * Math.PI * 2,
          nucShiftX: (rng() - 0.5) * rx * 0.25,
          nucShiftY: (rng() - 0.5) * ry * 0.25,
        });
      }
    }

    // Paint each cell: bright phase halo outer rim + achromatic cytoplasm + Beer-Lambert X-gal blue precipitate
    for (const c of placed) {
      const pad = Math.ceil(Math.max(c.rx, c.ry) * 1.45) + 3;
      const x0 = Math.max(0, Math.floor(c.cx - pad));
      const x1 = Math.min(width - 1, Math.ceil(c.cx + pad));
      const y0 = Math.max(0, Math.floor(c.cy - pad));
      const y1 = Math.min(height - 1, Math.ceil(c.cy + pad));

      for (let y = y0; y <= y1; y++) {
        const dy = y - c.cy;
        const row = y * width;
        for (let x = x0; x <= x1; x++) {
          const dx = x - c.cx;
          const lx = dx * c.cosA + dy * c.sinA;
          const ly = -dx * c.sinA + dy * c.cosA;
          const theta = Math.atan2(ly, lx);
          const shapeMod = 1 + c.lobeAmp * Math.sin(c.lobeFreq * theta + c.lobePhase);
          const u = lx / (c.rx * shapeMod);
          const v = ly / (c.ry * shapeMod);
          const rNorm = Math.sqrt(u * u + v * v);

          if (rNorm > 1.32) continue;

          const idx = row + x;
          if (rNorm > 0.94 && rNorm <= 1.28) {
            // Bright phase-contrast halo rim around every cell
            const haloProfile = Math.exp(-Math.pow((rNorm - 1.07) / 0.11, 2));
            const boost = 28 * haloProfile;
            rBuf[idx] = Math.min(252, rBuf[idx] + boost);
            gBuf[idx] = Math.min(254, gBuf[idx] + boost);
            bBuf[idx] = Math.min(255, bBuf[idx] + boost);
            continue;
          }

          if (rNorm <= 0.94) {
            // Inside cell body: neutral brightfield cytoplasmic attenuation + subtle granular texture
            const edgeSoft = Math.min(1, (0.94 - rNorm) / 0.16);
            const granule = (rng() - 0.5) * 10;
            const nDx = (lx - c.nucShiftX) / (c.rx * 0.34);
            const nDy = (ly - c.nucShiftY) / (c.ry * 0.34);
            const nucDist = Math.sqrt(nDx * nDx + nDy * nDy);
            const nucAtten = nucDist < 1 ? 0.055 * (1 - nucDist * nucDist) : 0;

            const baseOD = (0.075 + 0.035 * (1 - rNorm) + nucAtten) * edgeSoft;

            // Beer–Lambert X-gal absorption (strongest in perinuclear & mid-cytoplasmic zone)
            let xgalOD = 0;
            if (c.isSen && c.intensity > 0) {
              const periWeight = 0.65 + 0.45 * Math.exp(-Math.pow((rNorm - 0.42) / 0.45, 2));
              const localNoise = 0.82 + 0.36 * rng();
              xgalOD = c.intensity * periWeight * localNoise * edgeSoft;
            }

            // Apply physical Beer–Lambert attenuation using true X-gal spectral vector (0.885, 0.375, 0.260)
            const odR = baseOD + 0.885 * xgalOD;
            const odG = baseOD + 0.375 * xgalOD;
            const odB = baseOD + 0.26 * xgalOD;

            const trR = Math.pow(10, -odR);
            const trG = Math.pow(10, -odG);
            const trB = Math.pow(10, -odB);

            rBuf[idx] = rBuf[idx] * trR + granule * 0.6;
            gBuf[idx] = gBuf[idx] * trG + granule * 0.6;
            bBuf[idx] = bBuf[idx] * trB + granule * 0.6;
          }
        }
      }
    }

    const rgba = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      rgba[p] = clamp255(rBuf[i]);
      rgba[p + 1] = clamp255(gBuf[i]);
      rgba[p + 2] = clamp255(bBuf[i]);
      rgba[p + 3] = 255;
    }

    return {
      width,
      height,
      rgba,
      groundTruth: {
        cellCount: placed.length,
        senescentCount: placed.filter((c) => c.isSen).length,
      },
    };
  }

  /**
   * Builds a 96-Well SA-β-Gal Senescence Dose-Response & Senolytic Clearance demo dataset.
   * Rows A–F: 6 replicate rows across 8 columns of treatments:
   *  Col 1: Young Ctrl (Neg Ctrl, ~5% SA-β-gal+)
   *  Col 2: Dox 10 nM (~12%)
   *  Col 3: Dox 30 nM (~26%)
   *  Col 4: Dox 100 nM (~54%)
   *  Col 5: Dox 250 nM (~74%)
   *  Col 6: Dox 500 nM (~84%)
   *  Col 7: Irradiated 10 Gy (Pos Ctrl, ~86%)
   *  Col 8: Dox 250 nM + Navitoclax 1 µM (Senolytic rescue, ~18%)
   */
  function buildDemo96WellSpec() {
    const colSpecs = [
      { col: 1, group: 'Young Ctrl (DMSO)', role: 'neg_ctrl', dose: null, doseUnit: 'nM', senFrac: 0.05, strength: 0.65, cells: 88 },
      { col: 2, group: 'Dox 10 nM', role: 'sample', dose: 10, doseUnit: 'nM', senFrac: 0.13, strength: 0.78, cells: 82 },
      { col: 3, group: 'Dox 30 nM', role: 'sample', dose: 30, doseUnit: 'nM', senFrac: 0.28, strength: 0.88, cells: 74 },
      { col: 4, group: 'Dox 100 nM', role: 'sample', dose: 100, doseUnit: 'nM', senFrac: 0.54, strength: 1.02, cells: 66 },
      { col: 5, group: 'Dox 250 nM', role: 'sample', dose: 250, doseUnit: 'nM', senFrac: 0.75, strength: 1.15, cells: 58 },
      { col: 6, group: 'Dox 500 nM', role: 'sample', dose: 500, doseUnit: 'nM', senFrac: 0.85, strength: 1.24, cells: 52 },
      { col: 7, group: 'IR 10 Gy (Pos Ctrl)', role: 'pos_ctrl', dose: null, doseUnit: 'nM', senFrac: 0.87, strength: 1.25, cells: 54 },
      { col: 8, group: 'Dox + Navitoclax 1µM', role: 'sample', dose: null, doseUnit: 'nM', senFrac: 0.18, strength: 0.82, cells: 64 },
    ];

    const rows = ['A', 'B', 'C', 'D'];
    const wells = [];
    let seedCounter = 2026;

    for (let ri = 0; ri < rows.length; ri++) {
      for (const spec of colSpecs) {
        const wellId = `${rows[ri]}${String(spec.col).padStart(2, '0')}`;
        const jitter = ((seedCounter * 17) % 11 - 5) * 0.011;
        wells.push({
          wellId,
          filename: `Demo96_${wellId}_BF.png`,
          group: spec.group,
          role: spec.role,
          dose: spec.dose,
          doseUnit: spec.doseUnit,
          genOpts: {
            width: 340,
            height: 228,
            cellCount: spec.cells + ((ri * 3 + spec.col) % 7) - 3,
            senescentFraction: Math.max(0.02, Math.min(0.95, spec.senFrac + jitter)),
            stainStrength: spec.strength,
            seed: seedCounter++,
          },
        });
      }
    }

    return {
      format: 96,
      title: '96-Well Doxorubicin Senescence Induction & Navitoclax Rescue Demo',
      defaultWellId: 'C04',
      wells,
    };
  }

  /**
   * Builds a 384-Well HTS Senolytic / Senomorphic Screen demo dataset:
   *  - Cols 1–2 (32 wells): Young Negative Controls (~6% SA-β-gal+)
   *  - Cols 23–24 (32 wells): Senescent Positive Controls (~82% SA-β-gal+)
   *  - Rows A–D, Cols 3–10 (32 wells): 8-point Senolytic Dose-Response (1 nM → 3000 nM, IC50 ~ 120 nM)
   *  - Selected library screening wells across rows E–P including senolytic hits (e.g. I12, L16, N08)
   * Note: Generates actual synthetic brightfield microscopy images for 48 key wells across all
   * 16 rows & 24 columns so loading stays instant (<1.5s) while exercising the full 16×24 384-well grid!
   */
  function buildDemo384WellSpec() {
    const wells = [];
    let seedCounter = 5401;

    // 1. Negative Controls (Cols 1 & 2, rows A, C, E, G, I, K, M, O)
    const ctrlRows = ['A', 'C', 'E', 'G', 'I', 'K', 'M', 'O'];
    for (const r of ctrlRows) {
      wells.push({
        wellId: `${r}01`,
        filename: `HTS384_${r}01_BF.png`,
        group: 'Young Neg Ctrl',
        role: 'neg_ctrl',
        dose: null,
        doseUnit: 'nM',
        genOpts: {
          width: 300,
          height: 200,
          cellCount: 72,
          senescentFraction: 0.05 + ((seedCounter % 5) * 0.008),
          stainStrength: 0.65,
          seed: seedCounter++,
        },
      });
      wells.push({
        wellId: `${r}24`,
        filename: `HTS384_${r}24_BF.png`,
        group: 'Senescent Pos Ctrl',
        role: 'pos_ctrl',
        dose: null,
        doseUnit: 'nM',
        genOpts: {
          width: 300,
          height: 200,
          cellCount: 54,
          senescentFraction: 0.84 + ((seedCounter % 5) * 0.01),
          stainStrength: 1.2,
          seed: seedCounter++,
        },
      });
    }

    // 2. 8-point Senolytic Dose-Response (Navitoclax analog, IC50 ~ 100 nM) in rows B, D (cols 4..11)
    const doses = [
      { col: 4, dose: 1, frac: 0.83 },
      { col: 5, dose: 3, frac: 0.81 },
      { col: 6, dose: 10, frac: 0.76 },
      { col: 7, dose: 30, frac: 0.64 },
      { col: 8, dose: 100, frac: 0.44 },
      { col: 9, dose: 300, frac: 0.25 },
      { col: 10, dose: 1000, frac: 0.14 },
      { col: 11, dose: 3000, frac: 0.1 },
    ];
    for (const r of ['B', 'D', 'F']) {
      for (const d of doses) {
        const wellId = `${r}${String(d.col).padStart(2, '0')}`;
        const jitter = ((seedCounter * 13) % 9 - 4) * 0.01;
        wells.push({
          wellId,
          filename: `HTS384_${wellId}_BF.png`,
          group: `Senolytic ${d.dose} nM`,
          role: 'sample',
          dose: d.dose,
          doseUnit: 'nM',
          genOpts: {
            width: 300,
            height: 200,
            cellCount: 58,
            senescentFraction: Math.max(0.05, Math.min(0.92, d.frac + jitter)),
            stainStrength: 1.05,
            seed: seedCounter++,
          },
        });
      }
    }

    // 3. Representative Library Hit & Inactive Wells across bottom-right quadrants (Rows I..P, Cols 13..22)
    const libWells = [
      { id: 'I14', group: 'Library Inactive', frac: 0.80 },
      { id: 'I18', group: 'Library Hit A', frac: 0.16 },
      { id: 'K14', group: 'Library Inactive', frac: 0.78 },
      { id: 'K18', group: 'Library Hit A', frac: 0.19 },
      { id: 'M16', group: 'Library Hit B', frac: 0.22 },
      { id: 'O16', group: 'Library Hit B', frac: 0.25 },
      { id: 'P20', group: 'Library Inactive', frac: 0.81 },
      { id: 'P22', group: 'Library Partial', frac: 0.46 },
    ];
    for (const lw of libWells) {
      wells.push({
        wellId: lw.id,
        filename: `HTS384_${lw.id}_BF.png`,
        group: lw.group,
        role: 'sample',
        dose: null,
        doseUnit: 'nM',
        genOpts: {
          width: 300,
          height: 200,
          cellCount: 60,
          senescentFraction: lw.frac,
          stainStrength: 1.08,
          seed: seedCounter++,
        },
      });
    }

    return {
      format: 384,
      title: '384-Well HTS Senolytic Dose-Response & Hit Screen Demo',
      defaultWellId: 'D08',
      wells,
    };
  }

  const api = {
    generateSyntheticField,
    buildDemo96WellSpec,
    buildDemo384WellSpec,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SeneQuant = root.SeneQuant || {};
    root.SeneQuant.DemoGenerator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
