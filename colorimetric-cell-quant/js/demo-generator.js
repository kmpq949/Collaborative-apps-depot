/**
 * ChromaQuant — Realistic 96-Well Sirius Red EVOS M7000 Demo Plate Generator
 *
 * Synthesizes a scientifically realistic Picrosirius Red collagen fibrosis assay
 * imaged on a Thermo Fisher EVOS M7000 brightfield microscope (96 wells, A01–H12):
 *  - Duplicate 7-pt Type I Collagen Standard Curve (200 -> 3.125 ug/mL) + Dye Blanks (H01–H02)
 *  - Vehicle (DMSO) Negative Control & TGF-b1 (10 ng/mL) Positive Control
 *  - Dose-response antifibrotic treatments (Pirfenidone, Nintedanib, ALK5i) + Donor IPF samples
 *  - Physical Beer-Lambert Sirius Red chromogen attenuation on spindle fibroblast monolayers
 *  - 3 realistic lab QC artifacts (C02 standard bubble/pooling outlier, E06 pipette scratch,
 *    B11 dye precipitate clump) so users can test click-to-exclude QC immediately.
 *
 * Pure JS pixel synthesis — runs identically in browser and Node.js tests.
 */
(function (root) {
  'use strict';

  const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  // Deterministic Mulberry32 PRNG for reproducible demo plates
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

  /**
   * True underlying collagen equivalent (ug/mL) for every demo group,
   * reflecting realistic antifibrotic dose-response pharmacology.
   */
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

  /**
   * Intentional realistic QC artifact definitions on specific demo wells.
   */
  const DEMO_ARTIFACTS = {
    C02: {
      type: 'bubble-pool',
      note: 'Simulated QC outlier: trapped air bubble + Sirius Red dye pooling rim (click to exclude!)',
    },
    E06: {
      type: 'scratch',
      note: 'Simulated QC outlier: pipette-tip monolayer scratch removing ~55% of stained cells',
    },
    B11: {
      type: 'precipitate',
      note: 'Simulated QC outlier: dense Sirius Red dye precipitate aggregate + meniscus shadow',
    },
  };

  /**
   * Synthesizes a single EVOS M7000 brightfield Sirius Red well image (RGBA).
   *
   * @param {Object} opts { conc: number, size?: number, seed?: number, artifact?: string|null }
   * @returns {{ rgba: Uint8ClampedArray, width: number, height: number }}
   */
  function generateSiriusRedWellImage(opts) {
    const size = opts.size || 176;
    const width = size;
    const height = size;
    const conc = Math.max(0, Number(opts.conc) || 0);
    const rng = createRng(opts.seed || 42);
    const artifact = opts.artifact || null;

    // 4PL-like collagen coverage & optical density response to concentration (0..200 ug/mL)
    const norm = conc / (conc + 48); // smooth saturating Hill curve (EC50 ~ 48 ug/mL)
    const fiberCount = conc <= 0.1 ? 0 : Math.round(14 + norm * 165);
    const baseOD = conc <= 0.1 ? 0 : 0.11 + norm * 0.56;

    // Optical depth buffer d(x, y) for Sirius Red chromogen + neutral dark artifact buffer
    const stainOD = new Float32Array(width * height);
    const darkOD = new Float32Array(width * height);

    const cx = width * 0.5 + (rng() - 0.5) * 2.5;
    const cy = height * 0.5 + (rng() - 0.5) * 2.5;
    const wellRadius = width * 0.455;
    const cellAreaRadius = wellRadius * 0.9;

    // Draw spindle-shaped fibroblasts & Picrosirius Red collagen fiber bundles
    const clusterAngles = [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI];

    for (let f = 0; f < fiberCount; f++) {
      // Uniform sampling inside well interior
      const rDist = Math.sqrt(rng()) * cellAreaRadius * 0.94;
      const theta = rng() * 2 * Math.PI;
      const fx = cx + rDist * Math.cos(theta);
      const fy = cy + rDist * Math.sin(theta);

      // Local swirling fibroblast alignment
      const baseAngle = clusterAngles[f % clusterAngles.length];
      const angle = baseAngle + (rng() - 0.5) * 0.85;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      // Elongated spindle cell body / collagen bundle dimensions
      const halfLen = (6 + rng() * 14) * (width / 176);
      const halfWid = (1.6 + rng() * 2.8) * (width / 176);
      const peak = baseOD * (0.62 + rng() * 0.72);

      const bound = Math.ceil(halfLen + 2);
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
          // Rotate into spindle frame
          const u = dx * cosA + dy * sinA;
          const v = -dx * sinA + dy * cosA;
          const q = u * u * invL2 + v * v * invW2;
          if (q < 1.35) {
            const val = peak * Math.exp(-q * 1.65);
            stainOD[rowOff + x] += val;
          }
        }
      }
    }

    // Subtle diffuse extracellular collagen matrix sheet at higher concentrations
    if (conc > 8) {
      const sheetOD = Math.max(0, norm - 0.14) * 0.14;
      const phase1 = rng() * 6.28;
      const phase2 = rng() * 6.28;
      for (let y = 0; y < height; y++) {
        const dy = y - cy;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const dx = x - cx;
          if (dx * dx + dy * dy <= cellAreaRadius * cellAreaRadius) {
            const wave = 0.55 + 0.45 * Math.sin(x * 0.08 + phase1) * Math.cos(y * 0.07 + phase2);
            stainOD[rowOff + x] += sheetOD * wave;
          }
        }
      }
    }

    // Apply intentional realistic lab artifacts when specified
    if (artifact === 'bubble-pool') {
      // Prominent air bubble with dark refraction ring + heavy crimson dye pooling around rim
      const bx = cx + width * 0.11;
      const by = cy - height * 0.08;
      const bRad = width * 0.17;
      for (let y = 0; y < height; y++) {
        const dy = y - by;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const dx = x - bx;
          const dist = Math.hypot(dx, dy);
          const ringDiff = Math.abs(dist - bRad);
          if (ringDiff < width * 0.026) {
            // Dark neutral refraction edge of air bubble
            darkOD[rowOff + x] += 0.72 * Math.exp(-(ringDiff * ringDiff) / (width * 0.00055));
            stainOD[rowOff + x] *= 0.15;
          } else if (dist > bRad * 1.03 && dist < bRad * 1.55) {
            // Pooled Sirius Red dye around meniscus outside the bubble (inflates signal!)
            stainOD[rowOff + x] += 0.78 * Math.exp(-((dist - bRad * 1.18) ** 2) / (width * width * 0.0055));
          }
        }
      }
    } else if (artifact === 'scratch') {
      // Pipette-tip scratch diagonal across well removing cell monolayer
      for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const distLine = Math.abs((x - cx) * 0.75 + (y - cy) * 0.66) / width;
          if (distLine < 0.18) {
            stainOD[rowOff + x] *= 0.05;
          }
        }
      }
    } else if (artifact === 'precipitate') {
      // Dense dye crystal/precipitate aggregate + dark speck
      const px = cx - width * 0.12;
      const py = cy + height * 0.07;
      for (let y = 0; y < height; y++) {
        const dy = y - py;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const dx = x - px;
          const d = Math.hypot(dx, dy);
          if (d < width * 0.2) {
            stainOD[rowOff + x] += 0.95 * Math.exp(-(d * d) / (width * width * 0.011));
          }
          if (d < width * 0.05) {
            darkOD[rowOff + x] += 0.52;
          }
        }
      }
    }

    // Render physical brightfield RGB transmittance with EVOS M7000 warm illumination & circular well rim
    const rgba = new Uint8ClampedArray(width * height * 4);
    const illR0 = 242 + (rng() - 0.5) * 4;
    const illG0 = 239 + (rng() - 0.5) * 4;
    const illB0 = 235 + (rng() - 0.5) * 4;
    const tiltX = (rng() - 0.5) * 14;
    const tiltY = (rng() - 0.5) * 14;

    const LN10 = Math.LN10;

    for (let y = 0; y < height; y++) {
      const dy = y - cy;
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dist = Math.hypot(dx, dy);
        const rFrac = dist / wellRadius;
        const idx = rowOff + x;
        const o = idx * 4;

        // Smooth EVOS illumination vignette + mild directional gradient
        const vignette = 1 - 0.095 * Math.min(rFrac * rFrac, 1.4);
        const grad = (dx / width) * tiltX + (dy / height) * tiltY;
        let r0 = illR0 * vignette + grad;
        let g0 = illG0 * vignette + grad;
        let b0 = illB0 * vignette + grad;

        // Outer circular plastic well rim / meniscus shadow
        if (rFrac > 0.98) {
          const rim = Math.min(1, (rFrac - 0.98) / 0.14);
          const factor = 1 - 0.72 * rim;
          r0 *= factor;
          g0 *= factor;
          b0 *= factor;
        } else if (rFrac > 0.92) {
          // Subtle meniscus ring
          const m = (rFrac - 0.92) / 0.06;
          const factor = 1 - 0.12 * m;
          r0 *= factor;
          g0 *= factor;
          b0 *= factor;
        }

        // Physical Beer-Lambert Sirius Red chromogen attenuation:
        // Sirius Red absorbs strongly in green (~540 nm) & blue, transmits red
        const od = Math.min(2.2, stainOD[idx]);
        const dk = darkOD[idx];
        const tR = Math.exp(-LN10 * (0.11 * od + dk));
        const tG = Math.exp(-LN10 * (0.94 * od + dk));
        const tB = Math.exp(-LN10 * (0.74 * od + dk));

        const noise = (rng() - 0.5) * 4.5;
        rgba[o] = Math.max(0, Math.min(255, Math.round(r0 * tR + noise)));
        rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g0 * tG + noise)));
        rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b0 * tB + noise)));
        rgba[o + 3] = 255;
      }
    }

    return { rgba, width, height };
  }

  /**
   * Generates a complete 96-well Sirius Red EVOS M7000 demo dataset matching PlateMap.createSiriusRedDemoTemplate().
   * Returns { plateName, plateMap, wells: Array<{ wellId, filename, image, trueConc, artifactNote }> }.
   */
  function generateDemoPlate(plateMap, imageSize) {
    const size = imageSize || 168;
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

        // Realistic biological & technical replicate CV (~5–7%)
        const jitter = baseConc > 0 ? 1 + gaussian(rng) * 0.052 : 1;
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
