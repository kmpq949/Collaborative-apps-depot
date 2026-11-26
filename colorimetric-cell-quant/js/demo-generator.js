/**
 * ChromaQuant — Realistic 96-Well Sirius Red EVOS M7000 Demo Plate Generator
 *
 * Calibrated directly against real Thermo Fisher EVOS M7000 4:3 brightfield Picrosirius Red
 * microscopy (e.g., +TGF-β1 stimulated vs unstimulated fibroblasts):
 *  - Authentic 4:3 full-FOV brightfield framing with cool neutral EVOS illumination (I0 ≈ 182–186)
 *  - Translucent rose-pink / magenta-crimson polygonal & spindle-shaped cells with pale oval nuclei
 *    and denser perinuclear Sirius Red collagen deposition obeying Beer-Lambert attenuation
 *  - Duplicate 7-pt Type I Collagen Standard Curve (200 -> 3.125 ug/mL) + Dye Blanks (H01–H02)
 *  - Vehicle (No TGF-β) Negative Control & TGF-β1 (10 ng/mL) Positive Control
 *  - Antifibrotic dose-responses (Pirfenidone, Nintedanib, ALK5i) + Donor IPF fibroblast samples
 *  - 3 realistic lab QC outliers (C02 air bubble + dye pooling, E06 pipette scratch, B11 dye clump)
 *
 * Pure JS pixel synthesis — runs identically in browser and Node.js unit tests.
 */
(function (root) {
  'use strict';

  const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  function createRng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussian(rng) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  const DEMO_GROUP_TRUE_CONC = {
    'Blank (Unstained)': 0,
    'Vehicle (DMSO)': 11.5,
    'TGF-β1 (10 ng/mL)': 142.0,
    'Pirfenidone 0.1 mM': 134.0,
    'Pirfenidone 0.5 mM': 108.0,
    'Pirfenidone 1.5 mM': 68.0,
    'Pirfenidone 3.0 mM': 36.0,
    'Nintedanib 10 nM': 122.0,
    'Nintedanib 50 nM': 76.0,
    'Nintedanib 200 nM': 38.0,
    'Nintedanib 1000 nM': 19.5,
    'ALK5i 0.05 µM': 115.0,
    'ALK5i 0.25 µM': 58.0,
    'ALK5i 1.0 µM': 24.0,
    'ALK5i 5.0 µM': 13.5,
    'Donor Healthy-1': 22.0,
    'Donor IPF-1': 118.0,
    'Donor IPF-2': 152.0,
    'IPF-2 + Lead Cmpd A': 54.0,
    'IPF-2 + Lead Cmpd B': 84.0,
    'IPF-2 + Combo': 29.0,
  };

  const DEMO_ARTIFACTS = {
    C02: {
      type: 'bubble-pool',
      note: 'Simulated QC outlier: trapped air bubble + Sirius Red dye pooling rim (click to exclude!)',
    },
    E06: {
      type: 'scratch',
      note: 'Simulated QC outlier: pipette-tip monolayer scratch removing stained cells',
    },
    B11: {
      type: 'precipitate',
      note: 'Simulated QC outlier: dense Sirius Red dye precipitate aggregate + meniscus shadow',
    },
  };

  /**
   * Synthesizes a single 4:3 EVOS M7000 brightfield Sirius Red microscopy frame (RGBA).
   *
   * @param {Object} opts { conc: number, size?: number, seed?: number, artifact?: string|null }
   * @returns {{ rgba: Uint8ClampedArray, width: number, height: number }}
   */
  function generateSiriusRedWellImage(opts) {
    const width = opts.size || 192;
    const height = Math.max(48, Math.round(width * 0.75)); // Authentic 4:3 EVOS M7000 sensor ratio
    const conc = Math.max(0, Number(opts.conc) || 0);
    const rng = createRng(opts.seed || 42);
    const artifact = opts.artifact || null;

    // 4PL-like biological response calibrated to real EVOS M7000 Sirius Red OD (0.04–0.22 OD)
    const norm = conc / (conc + 52);
    const cellCount = conc <= 0.1 ? 0 : Math.round(8 + norm * 84);
    const baseOD = conc <= 0.1 ? 0 : 0.058 + norm * 0.145;

    const stainOD = new Float32Array(width * height);
    const darkOD = new Float32Array(width * height);

    const scale = width / 192;
    const clusterAngles = [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI];

    // Draw realistic polygonal / spindle-shaped Sirius Red stained cells with pale nuclei
    for (let c = 0; c < cellCount; c++) {
      const fx = rng() * width;
      const fy = rng() * height;
      const angle = clusterAngles[c % clusterAngles.length] + (rng() - 0.5) * 1.15;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const halfLen = (7 + rng() * 14) * scale;
      const halfWid = (2.4 + rng() * 4.8) * scale;
      const peak = baseOD * (0.68 + rng() * 0.65);
      // Slight asymmetry (polygonal tapered fibroblast silhouette)
      const taper = (rng() - 0.5) * 0.45;
      const hasPaleNucleus = halfWid > 3.2 * scale && rng() > 0.35;

      const bound = Math.ceil(halfLen * 1.25 + 2);
      const x0 = Math.max(0, Math.floor(fx - bound));
      const x1 = Math.min(width - 1, Math.ceil(fx + bound));
      const y0 = Math.max(0, Math.floor(fy - bound));
      const y1 = Math.min(height - 1, Math.ceil(fy + bound));

      const invL2 = 1 / (halfLen * halfLen);
      const invW2 = 1 / (halfWid * halfWid);

      for (let y = y0; y <= y1; y++) {
        const dy = y - fy;
        const rowOff = y * width;
        for (let x = x0; x <= x1; x++) {
          const dx = x - fx;
          const u = dx * cosA + dy * sinA;
          const v = -dx * sinA + dy * cosA;
          // Taper width along major axis to mimic real fibroblast lamellipodia
          const wScale = Math.max(0.45, 1 + taper * (u / halfLen));
          const q = u * u * invL2 + (v * v * invW2) / (wScale * wScale);
          if (q < 1.25) {
            let val = peak * Math.exp(-q * 1.55);
            // Subtle pale oval nucleus with darker perinuclear ring (as seen in real Sirius Red EVOS images)
            if (hasPaleNucleus && q < 0.14) {
              val *= 0.68 + (q / 0.14) * 0.32;
            } else if (hasPaleNucleus && q >= 0.14 && q < 0.32) {
              val *= 1.12;
            }
            stainOD[rowOff + x] += val;
          }
        }
      }
    }

    const cx = width * 0.5;
    const cy = height * 0.5;

    // Realistic lab QC artifacts on flagged demo wells
    if (artifact === 'bubble-pool') {
      const bx = cx + width * 0.12;
      const by = cy - height * 0.08;
      const bRad = Math.min(width, height) * 0.22;
      for (let y = 0; y < height; y++) {
        const dy = y - by;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const dx = x - bx;
          const dist = Math.hypot(dx, dy);
          const ringDiff = Math.abs(dist - bRad);
          if (ringDiff < width * 0.032) {
            darkOD[rowOff + x] += 0.72 * Math.exp(-(ringDiff * ringDiff) / (width * 0.0012));
            stainOD[rowOff + x] *= 0.12;
          } else if (dist > bRad * 1.04 && dist < bRad * 1.62) {
            stainOD[rowOff + x] += 0.36 * Math.exp(-((dist - bRad * 1.22) ** 2) / (width * width * 0.006));
          }
        }
      }
    } else if (artifact === 'scratch') {
      for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const distLine = Math.abs((x - cx) * 0.72 + (y - cy) * 0.69) / width;
          if (distLine < 0.2) {
            stainOD[rowOff + x] *= 0.04;
          }
        }
      }
    } else if (artifact === 'precipitate') {
      const px = cx - width * 0.14;
      const py = cy + height * 0.08;
      for (let y = 0; y < height; y++) {
        const dy = y - py;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const dx = x - px;
          const d = Math.hypot(dx, dy);
          if (d < width * 0.19) {
            stainOD[rowOff + x] += 0.48 * Math.exp(-(d * d) / (width * width * 0.01));
          }
          if (d < width * 0.045) {
            darkOD[rowOff + x] += 0.46;
          }
        }
      }
    }

    // Authentic EVOS M7000 cool neutral brightfield background (~182, 186, 182) with gentle shading
    const rgba = new Uint8ClampedArray(width * height * 4);
    const illR0 = 182 + (rng() - 0.5) * 4;
    const illG0 = 186 + (rng() - 0.5) * 4;
    const illB0 = 183 + (rng() - 0.5) * 4;
    const tiltX = (rng() - 0.5) * 7;
    const tiltY = (rng() - 0.5) * 7;
    const LN10 = Math.LN10;

    for (let y = 0; y < height; y++) {
      const ny = (y - cy) / (height * 0.5);
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const nx = (x - cx) / (width * 0.5);
        const r2 = nx * nx + ny * ny;
        const idx = rowOff + x;
        const o = idx * 4;

        const vignette = 1 - 0.032 * Math.min(r2, 2.0);
        const grad = nx * tiltX * 0.5 + ny * tiltY * 0.5;
        const r0 = illR0 * vignette + grad;
        const g0 = illG0 * vignette + grad;
        const b0 = illB0 * vignette + grad;

        // Calibrated to real EVOS M7000 Picrosirius Red RGB optical density spectrum
        const od = Math.min(1.6, stainOD[idx]);
        const dk = darkOD[idx];
        const tR = Math.exp(-LN10 * (0.24 * od + dk));
        const tG = Math.exp(-LN10 * (1.02 * od + dk));
        const tB = Math.exp(-LN10 * (0.76 * od + dk));

        const noise = (rng() - 0.5) * 2.4;
        rgba[o] = Math.max(0, Math.min(255, Math.round(r0 * tR + noise)));
        rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g0 * tG + noise)));
        rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b0 * tB + noise)));
        rgba[o + 3] = 255;
      }
    }

    return { rgba, width, height };
  }

  function generateDemoPlate(plateMap, imageSize) {
    const size = imageSize || 192;
    const wells = [];

    for (let r = 0; r < 8; r++) {
      for (let c = 1; c <= 12; c++) {
        const wellId = `${ROWS[r]}${String(c).padStart(2, '0')}`;
        const meta = plateMap[wellId];
        const seed = 10007 + r * 97 + c * 31;
        const rng = createRng(seed);

        let baseConc = 0;
        if (meta) {
          if (meta.role === 'standard') {
            baseConc = Number(meta.conc) || 0;
          } else if (meta.role === 'blank') {
            baseConc = 0;
          } else if (DEMO_GROUP_TRUE_CONC[meta.group] !== undefined) {
            baseConc = DEMO_GROUP_TRUE_CONC[meta.group];
          } else {
            baseConc = 45;
          }
        }

        const jitter = baseConc > 0 ? 1 + gaussian(rng) * 0.05 : 1;
        const wellConc = Math.max(0, baseConc * jitter);
        const artifactDef = DEMO_ARTIFACTS[wellId] || null;

        const image = generateSiriusRedWellImage({
          conc: wellConc,
          size,
          seed: seed + 500,
          artifact: artifactDef ? artifactDef.type : null,
        });

        wells.push({
          wellId,
          filename: `SiriusRed_EVOS7000_p00_0_${wellId}f00d4.TIF`,
          image,
          trueConc: baseConc,
          artifactNote: artifactDef ? artifactDef.note : '',
        });
      }
    }

    return {
      plateName: 'SiriusRed_LX2_Fibrosis_EVOS7000_Demo',
      concUnit: 'µg/mL',
      wells,
    };
  }

  const api = {
    DEMO_GROUP_TRUE_CONC,
    DEMO_ARTIFACTS,
    generateSiriusRedWellImage,
    generateDemoPlate,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChromaQuant = root.ChromaQuant || {};
    root.ChromaQuant.DemoGenerator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
