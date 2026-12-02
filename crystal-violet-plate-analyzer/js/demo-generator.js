/**
 * CrystalPlate — Realistic Synthetic 6-Well & 12-Well Crystal Violet Plate Generator
 *
 * Generates photorealistic flatbed-scanner crystal violet assay plates with:
 *  - Translucent polystyrene plate tray, bevelled circular well rims, meniscus glare, and subtle lighting gradient
 *  - Physically realistic Beer–Lambert crystal violet RGB absorbance (strong 590 nm green absorption)
 *  - Demo 1 (6-Well Clonogenic Colony Formation Assay): 5-point dose-response + Blank with discrete & touching colonies
 *  - Demo 2 (12-Well Cytotoxicity / Survival Screen): Triplicate 4-point dose-response (confluent to sparse monolayers)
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

  // Crystal Violet RGB optical absorbance coefficients (normalized to green peak at 590 nm)
  const CV_ABS_R = 0.52;
  const CV_ABS_G = 0.92;
  const CV_ABS_B = 0.25;

  /**
   * Renders the base polystyrene plate tray, subtle flatbed illumination vignette, and circular well rims.
   */
  function renderPlateBase(width, height, wells, rng, opts) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    const odLayer = new Float32Array(width * height);

    // Subtle scanner bed + polystyrene tray background
    const minX = Math.min(...wells.map((w) => w.cx - w.outerRadius)) - wells[0].outerRadius * 0.24;
    const maxX = Math.max(...wells.map((w) => w.cx + w.outerRadius)) + wells[0].outerRadius * 0.24;
    const minY = Math.min(...wells.map((w) => w.cy - w.outerRadius)) - wells[0].outerRadius * 0.24;
    const maxY = Math.max(...wells.map((w) => w.cy + w.outerRadius)) + wells[0].outerRadius * 0.24;

    const gradX = opts.lightTiltX || 12;
    const gradY = opts.lightTiltY || -8;

    for (let y = 0; y < height; y++) {
      const ny = y / height - 0.5;
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const nx = x / width - 0.5;
        const idx = (rowOff + x) * 4;
        const inTray = x >= minX && x <= maxX && y >= minY && y <= maxY;
        const base = inTray ? 236 : 216;
        const shade = gradX * nx + gradY * ny - 8 * (nx * nx + ny * ny);
        const grain = (rng() - 0.5) * 3.0;
        const r = base + shade + grain;
        const g = base + shade + 1 + grain;
        const b = base + shade + 3 + grain;
        rgba[idx] = clamp255(r);
        rgba[idx + 1] = clamp255(g);
        rgba[idx + 2] = clamp255(b);
        rgba[idx + 3] = 255;
      }
    }

    // Draw realistic moulded circular well walls (outer dark bevel + bright specular edge + subtle inner shadow)
    for (const w of wells) {
      const outerR = w.outerRadius;
      const pad = Math.ceil(outerR * 1.16);
      const x0 = Math.max(0, Math.floor(w.cx - pad));
      const x1 = Math.min(width - 1, Math.ceil(w.cx + pad));
      const y0 = Math.max(0, Math.floor(w.cy - pad));
      const y1 = Math.min(height - 1, Math.ceil(w.cy + pad));

      for (let y = y0; y <= y1; y++) {
        const dy = y - w.cy;
        const rowOff = y * width;
        for (let x = x0; x <= x1; x++) {
          const dx = x - w.cx;
          const dist = Math.hypot(dx, dy);
          const rel = dist / outerR;
          if (rel > 1.14) continue;

          const idx = (rowOff + x) * 4;
          const angle = Math.atan2(dy, dx);
          const directionalLight = Math.cos(angle + Math.PI * 0.72); // Top-left light source

          let delta = 0;
          if (rel >= 0.99 && rel <= 1.075) {
            // Plastic wall thickness ring
            const wallProfile = Math.exp(-Math.pow((rel - 1.03) / 0.025, 2));
            delta = -56 * wallProfile + directionalLight * 18 * wallProfile;
          } else if (rel >= 0.935 && rel < 0.99) {
            // Inner meniscus / rim shadow just inside wall
            const rimProfile = Math.exp(-Math.pow((rel - 0.968) / 0.022, 2));
            delta = (-28 + directionalLight * 20) * rimProfile;
          } else if (rel < 0.935) {
            // Clean bright translucent well bottom slightly brighter than plastic deck
            delta = 7 - 4 * rel * rel;
          } else if (rel > 1.075 && rel <= 1.14) {
            // Soft outer cast shadow around well collar
            const outerShadow = Math.exp(-Math.pow((rel - 1.085) / 0.025, 2));
            delta = -16 * outerShadow;
          }

          rgba[idx] = clamp255(rgba[idx] + delta);
          rgba[idx + 1] = clamp255(rgba[idx + 1] + delta);
          rgba[idx + 2] = clamp255(rgba[idx + 2] + delta + (rel < 0.935 ? 2 : 0));
        }
      }
    }

    return { rgba, odLayer };
  }

  /**
   * Stamps a realistic organic crystal violet colony onto the OD accumulation layer.
   */
  function stampColony(odLayer, width, height, cx, cy, radius, peakOD, wellCx, wellCy, wellClipR, rng) {
    const pad = Math.ceil(radius * 1.35) + 2;
    const x0 = Math.max(0, Math.floor(cx - pad));
    const x1 = Math.min(width - 1, Math.ceil(cx + pad));
    const y0 = Math.max(0, Math.floor(cy - pad));
    const y1 = Math.min(height - 1, Math.ceil(cy + pad));
    const clipR2 = wellClipR * wellClipR;

    // Slight organic lobe irregularity (2nd & 3rd angular harmonics)
    const phase2 = rng() * Math.PI * 2;
    const phase3 = rng() * Math.PI * 2;
    const amp2 = 0.06 + rng() * 0.08;
    const amp3 = 0.04 + rng() * 0.05;

    for (let y = y0; y <= y1; y++) {
      const dyW = y - wellCy;
      const dyW2 = dyW * dyW;
      const dy = y - cy;
      const rowOff = y * width;
      for (let x = x0; x <= x1; x++) {
        const dxW = x - wellCx;
        if (dxW * dxW + dyW2 > clipR2) continue;
        const dx = x - cx;
        const d = Math.hypot(dx, dy);
        if (d > radius * 1.35) continue;
        const theta = Math.atan2(dy, dx);
        const effR = radius * (1 + amp2 * Math.cos(2 * theta + phase2) + amp3 * Math.cos(3 * theta + phase3));
        const u = d / Math.max(1, effR);
        if (u >= 1.15) continue;
        // Steep core plateau with soft stained edge halo
        const profile = u < 0.72 ? 1 - 0.18 * u * u : Math.max(0, Math.exp(-Math.pow((u - 0.72) / 0.24, 2)) * 0.9);
        const od = peakOD * profile;
        const idx = rowOff + x;
        // Sub-additive stacking for overlapping colonies
        odLayer[idx] = Math.min(1.45, odLayer[idx] + od * (1 - 0.22 * odLayer[idx]));
      }
    }
  }

  /**
   * Applies accumulated crystal violet OD onto the RGB plate buffer using Beer–Lambert transmittance.
   */
  function applyCrystalVioletOD(rgba, odLayer, width, height, rng) {
    const n = width * height;
    for (let i = 0; i < n; i++) {
      const od = odLayer[i];
      if (od <= 0.001) continue;
      // Add subtle cellular texture granularity inside stained regions
      const microTex = 1 + (rng() - 0.5) * 0.08;
      const effOD = Math.max(0, od * microTex);
      const tR = Math.pow(10, -effOD * CV_ABS_R);
      const tG = Math.pow(10, -effOD * CV_ABS_G);
      const tB = Math.pow(10, -effOD * CV_ABS_B);
      const idx = i * 4;
      rgba[idx] = clamp255(rgba[idx] * tR);
      rgba[idx + 1] = clamp255(rgba[idx + 1] * tG);
      rgba[idx + 2] = clamp255(rgba[idx + 2] * tB);
    }
  }

  /**
   * Demo 1: 6-Well Clonogenic Colony Formation Assay (Cisplatin 5-Point Dose–Response + Blank)
   */
  function generateSixWellClonogenicDemo(seed) {
    const rng = mulberry32(seed || 60421);
    const width = 960;
    const height = 640;

    // Physical 6-well layout (2×3), slight realistic 0.6° scan tilt
    const grid = {
      format: '6-well',
      orientation: 'landscape',
      centerX: 482,
      centerY: 322,
      pitchX: 274,
      pitchY: 274,
      wellRadius: 122,
      angleDeg: 0.6,
      marginPct: 9,
      wellDiameterMm: 34.8,
      perWellOffsets: {},
    };

    const PlateGeometry =
      typeof module !== 'undefined' && module.exports
        ? require('./plate-geometry.js')
        : root.CrystalPlate.PlateGeometry;
    const wells = PlateGeometry.computeWells(grid);

    const { rgba, odLayer } = renderPlateBase(width, height, wells, rng, {
      lightTiltX: 11,
      lightTiltY: -7,
    });

    const specs = {
      A1: { role: 'control', condition: 'Control (0 µM)', dose: 0, doseUnit: 'µM', cellsSeeded: 200, targetColonies: 52, radRange: [5.5, 11.5], odRange: [0.55, 0.92] },
      A2: { role: 'treatment', condition: '0.5 µM', dose: 0.5, doseUnit: 'µM', cellsSeeded: 200, targetColonies: 38, radRange: [5.0, 10.2], odRange: [0.5, 0.86] },
      A3: { role: 'treatment', condition: '1.5 µM', dose: 1.5, doseUnit: 'µM', cellsSeeded: 200, targetColonies: 23, radRange: [4.6, 9.2], odRange: [0.46, 0.8] },
      B1: { role: 'treatment', condition: '4.0 µM', dose: 4.0, doseUnit: 'µM', cellsSeeded: 200, targetColonies: 11, radRange: [4.2, 8.2], odRange: [0.42, 0.74] },
      B2: { role: 'treatment', condition: '10.0 µM', dose: 10.0, doseUnit: 'µM', cellsSeeded: 200, targetColonies: 4, radRange: [3.8, 7.0], odRange: [0.38, 0.68] },
      B3: { role: 'blank', condition: 'Blank (Media)', dose: null, doseUnit: 'µM', cellsSeeded: null, targetColonies: 0, radRange: [0, 0], odRange: [0, 0] },
    };

    const groundTruth = {};
    const plateMap = {};

    for (const w of wells) {
      const cfg = specs[w.id];
      plateMap[w.id] = {
        role: cfg.role,
        condition: cfg.condition,
        dose: cfg.dose,
        doseUnit: cfg.doseUnit,
        cellsSeeded: cfg.cellsSeeded,
        excluded: false,
      };

      const placed = [];
      const usableR = w.innerRadius * 0.88;
      let attempts = 0;

      while (placed.length < cfg.targetColonies && attempts < cfg.targetColonies * 35) {
        attempts++;
        const rad = cfg.radRange[0] + rng() * (cfg.radRange[1] - cfg.radRange[0]);
        // Allow ~15% controlled touching pairs to exercise watershed splitting
        let px, py;
        if (placed.length > 0 && rng() < 0.14) {
          const anchor = placed[Math.floor(rng() * placed.length)];
          const ang = rng() * Math.PI * 2;
          const sep = (anchor.r + rad) * (0.86 + rng() * 0.16);
          px = anchor.x + Math.cos(ang) * sep;
          py = anchor.y + Math.sin(ang) * sep;
          if (Math.hypot(px - w.cx, py - w.cy) > usableR - rad) continue;
        } else {
          const ang = rng() * Math.PI * 2;
          const dist = Math.sqrt(rng()) * (usableR - rad);
          px = w.cx + Math.cos(ang) * dist;
          py = w.cy + Math.sin(ang) * dist;
        }

        let tooClose = false;
        for (const p of placed) {
          const d = Math.hypot(px - p.x, py - p.y);
          if (d < (rad + p.r) * 0.78) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        const peakOD = cfg.odRange[0] + rng() * (cfg.odRange[1] - cfg.odRange[0]);
        stampColony(odLayer, width, height, px, py, rad, peakOD, w.cx, w.cy, w.outerRadius * 0.94, rng);
        placed.push({ x: px, y: py, r: rad, peakOD });
      }

      groundTruth[w.id] = { colonyCount: placed.length };
    }

    applyCrystalVioletOD(rgba, odLayer, width, height, rng);

    return {
      id: '6-well-clonogenic',
      title: '6-Well Clonogenic Colony Formation Assay (Cisplatin)',
      description: '5-point Cisplatin dose-response (0–10 µM) + media blank in a 6-well plate with discrete & touching crystal violet colonies.',
      format: '6-well',
      width,
      height,
      rgba,
      trueGrid: grid,
      plateMap,
      groundTruth,
      recommendedParams: {
        opticalMode: 'cv-spectral',
        bgMode: 'adaptive-hybrid',
        thresholdMethod: 'otsu',
        minColonyAreaMm2: 0.35,
        splitColonies: true,
        watershedSensitivity: 5,
      },
    };
  }

  /**
   * Demo 2: 12-Well Cytotoxicity / Monolayer Survival Screen (Triplicate 4-Point Paclitaxel Dose-Response)
   * Column 1 = Vehicle (0 nM, ~86% confluent), Column 2 = 10 nM (~62%), Column 3 = 50 nM (~28%), Column 4 = 250 nM (~6%)
   */
  function generateTwelveWellSurvivalDemo(seed) {
    const rng = mulberry32(seed || 12889);
    const width = 960;
    const height = 660;

    const grid = {
      format: '12-well',
      orientation: 'landscape',
      centerX: 480,
      centerY: 332,
      pitchX: 204,
      pitchY: 204,
      wellRadius: 87,
      angleDeg: -0.5,
      marginPct: 9,
      wellDiameterMm: 22.1,
      perWellOffsets: {},
    };

    const PlateGeometry =
      typeof module !== 'undefined' && module.exports
        ? require('./plate-geometry.js')
        : root.CrystalPlate.PlateGeometry;
    const wells = PlateGeometry.computeWells(grid);

    const { rgba, odLayer } = renderPlateBase(width, height, wells, rng, {
      lightTiltX: -10,
      lightTiltY: 9,
    });

    const colSpecs = [
      { role: 'control', condition: 'Vehicle (0 nM)', dose: 0, doseUnit: 'nM', coverage: 0.86, baseOD: 0.78, patches: 95, radRange: [7, 17] },
      { role: 'treatment', condition: 'Paclitaxel 10 nM', dose: 10, doseUnit: 'nM', coverage: 0.61, baseOD: 0.64, patches: 65, radRange: [6, 13] },
      { role: 'treatment', condition: 'Paclitaxel 50 nM', dose: 50, doseUnit: 'nM', coverage: 0.27, baseOD: 0.52, patches: 32, radRange: [4.5, 9.5] },
      { role: 'treatment', condition: 'Paclitaxel 250 nM', dose: 250, doseUnit: 'nM', coverage: 0.06, baseOD: 0.44, patches: 10, radRange: [3.2, 6.2] },
    ];

    const plateMap = {};
    const groundTruth = {};

    for (const w of wells) {
      const colCfg = colSpecs[w.col];
      plateMap[w.id] = {
        role: colCfg.role,
        condition: colCfg.condition,
        dose: colCfg.dose,
        doseUnit: colCfg.doseUnit,
        cellsSeeded: null,
        excluded: false,
      };

      // Add realistic biological replicate variation (~±4%)
      const repScale = 0.94 + rng() * 0.12;
      const patchCount = Math.max(4, Math.round(colCfg.patches * repScale));
      const usableR = w.innerRadius * 0.95;

      // For highly confluent wells (Column 1), lay down a softly textured confluent sheet with small peeled gaps
      if (colCfg.coverage >= 0.8) {
        const x0 = Math.max(0, Math.floor(w.cx - w.outerRadius));
        const x1 = Math.min(width - 1, Math.ceil(w.cx + w.outerRadius));
        const y0 = Math.max(0, Math.floor(w.cy - w.outerRadius));
        const y1 = Math.min(height - 1, Math.ceil(w.cy + w.outerRadius));
        const clipR = w.outerRadius * 0.935;
        const clipR2 = clipR * clipR;
        const ph1 = rng() * Math.PI * 2;
        const ph2 = rng() * Math.PI * 2;

        // Place 2–3 small unstained scratch/pipette-tip voids so confluency is ~85–90%
        const voids = [];
        const nVoids = 2 + Math.floor(rng() * 2);
        for (let v = 0; v < nVoids; v++) {
          const ang = rng() * Math.PI * 2;
          const dist = Math.sqrt(rng()) * usableR * 0.72;
          voids.push({
            x: w.cx + Math.cos(ang) * dist,
            y: w.cy + Math.sin(ang) * dist,
            r: 10 + rng() * 14,
          });
        }

        for (let y = y0; y <= y1; y++) {
          const dy = y - w.cy;
          const dy2 = dy * dy;
          const rowOff = y * width;
          for (let x = x0; x <= x1; x++) {
            const dx = x - w.cx;
            if (dx * dx + dy2 > clipR2) continue;
            let inVoid = false;
            for (let v = 0; v < voids.length; v++) {
              const vx = x - voids[v].x;
              const vy = y - voids[v].y;
              if (vx * vx + vy * vy < voids[v].r * voids[v].r) {
                inVoid = true;
                break;
              }
            }
            if (inVoid) continue;
            const wave =
              0.88 +
              0.12 * Math.sin(dx * 0.08 + ph1) * Math.cos(dy * 0.08 + ph2) +
              (rng() - 0.5) * 0.08;
            odLayer[rowOff + x] = Math.max(odLayer[rowOff + x], colCfg.baseOD * repScale * wave);
          }
        }
      }

      // Stamp overlapping cell islands / clusters
      for (let p = 0; p < patchCount; p++) {
        const rad = colCfg.radRange[0] + rng() * (colCfg.radRange[1] - colCfg.radRange[0]);
        const ang = rng() * Math.PI * 2;
        const dist = Math.sqrt(rng()) * Math.max(4, usableR - rad * 0.65);
        const px = w.cx + Math.cos(ang) * dist;
        const py = w.cy + Math.sin(ang) * dist;
        const peakOD = colCfg.baseOD * (0.65 + rng() * 0.5) * repScale;
        stampColony(odLayer, width, height, px, py, rad, peakOD, w.cx, w.cy, w.outerRadius * 0.935, rng);
      }

      groundTruth[w.id] = { expectedCoverage: colCfg.coverage };
    }

    applyCrystalVioletOD(rgba, odLayer, width, height, rng);

    return {
      id: '12-well-survival',
      title: '12-Well Cytotoxicity & Survival Screen (Paclitaxel)',
      description: 'Triplicate 4-point Paclitaxel dose-response (0, 10, 50, 250 nM) across a 12-well plate with confluent-to-sparse crystal violet monolayers.',
      format: '12-well',
      width,
      height,
      rgba,
      trueGrid: grid,
      plateMap,
      groundTruth,
      recommendedParams: {
        opticalMode: 'cv-spectral',
        bgMode: 'adaptive-hybrid',
        thresholdMethod: 'otsu',
        minColonyAreaMm2: 0.2,
        splitColonies: false,
        watershedSensitivity: 4,
      },
    };
  }

  const api = {
    generateSixWellClonogenicDemo,
    generateTwelveWellSurvivalDemo,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.DemoGenerator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
