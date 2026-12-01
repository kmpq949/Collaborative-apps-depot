/**
 * BlotQuant — Realistic Synthetic Raw Western Blot Generators (Built-in Demo Mode)
 *
 * Uses a deterministic Mulberry32 PRNG so demo blots and accuracy benchmarks
 * are 100% reproducible across browsers and Node.js unit tests.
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

  function gaussianRand(rng) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  /**
   * Renders a realistic Western blot band (rounded rectangular super-Gaussian horizontally
   * with slight natural smile/tilt and Gaussian vertical profile + faint tail).
   */
  function addBand(field, width, height, cx, cy, halfW, sigmaY, amplitude, sign, rng) {
    const xMin = Math.max(0, Math.floor(cx - halfW * 1.9));
    const xMax = Math.min(width - 1, Math.ceil(cx + halfW * 1.9));
    const yMin = Math.max(0, Math.floor(cy - sigmaY * 4.2));
    const yMax = Math.min(height - 1, Math.ceil(cy + sigmaY * 4.5));

    // Slight band-specific micro-smile and edge softness
    const smile = (rng() - 0.5) * 1.4;
    const tilt = (rng() - 0.5) * 0.04;

    for (let y = yMin; y <= yMax; y++) {
      const row = y * width;
      for (let x = xMin; x <= xMax; x++) {
        const dx = x - cx;
        const u = dx / Math.max(1, halfW);
        // Super-Gaussian horizontal profile (flat top across lane, smooth rolled edges)
        const hEnv = Math.exp(-Math.pow(Math.abs(u), 3.4) * 0.9);
        const yLocal = y - (cy + smile * u * u + tilt * dx);
        // Slightly asymmetric vertical profile (subtle downward electrophoresis tail)
        const sy = yLocal > 0 ? sigmaY * 1.12 : sigmaY;
        const vEnv = Math.exp(-0.5 * (yLocal / sy) * (yLocal / sy));
        field[row + x] += sign * amplitude * hEnv * vEnv;
      }
    }
  }

  function buildDemoImage(width, height, rawGray, maxPossible, meta) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    const scale = 255 / maxPossible;
    for (let i = 0; i < width * height; i++) {
      const v = Math.max(0, Math.min(maxPossible, rawGray[i]));
      rawGray[i] = v;
      const d = Math.max(0, Math.min(255, Math.round(v * scale)));
      const o = i * 4;
      rgba[o] = d;
      rgba[o + 1] = d;
      rgba[o + 2] = d;
      rgba[o + 3] = 255;
    }

    return Object.assign(
      {
        width,
        height,
        rgba,
        rawGray,
        rawChannels: null,
        bitsPerSample: maxPossible > 255 ? 16 : 8,
        maxPossible,
        isDemo: true,
      },
      meta
    );
  }

  /**
   * Demo 1: Bio-Rad ChemiDoc ECL Dose-Response Blot (16-bit Dark-on-Light, 10 lanes)
   * - Lane 1: MW Ladder (150, 100, 75, 50, 37, 25 kDa)
   * - Lanes 2-4: Vehicle Control (3 replicates)
   * - Lanes 5-7: Drug 1 µM (3 replicates, ~2.4x target induction)
   * - Lanes 8-10: Drug 10 µM (3 replicates, ~4.6x target induction)
   * - Bands: Target Protein (~55 kDa), Phospho-ERK1/2 doublet (~44/42 kDa), GAPDH Loading Control (~37 kDa)
   * - Realistic curved uneven membrane illumination + subtle gel smiling + realistic film grain
   */
  function generateChemiDocDoseResponse() {
    const width = 920;
    const height = 480;
    const maxPossible = 65535;
    const rng = mulberry32(20261201);
    const field = new Float64Array(width * height);

    // Curved membrane background (51000..59500 in 16-bit space) with diagonal illumination gradient + subtle blotches
    for (let y = 0; y < height; y++) {
      const yn = y / height;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xn = x / width;
        const grad =
          57200 -
          4200 * yn -
          2800 * Math.pow(xn - 0.45, 2) -
          2100 * Math.pow(yn - 0.35, 2) +
          1500 * Math.sin(xn * Math.PI * 1.4) * Math.cos(yn * Math.PI * 1.1);
        const noise = gaussianRand(rng) * 480;
        field[row + x] = grad + noise;
      }
    }

    const numLanes = 10;
    const marginX = 62;
    const pitch = (width - marginX * 2) / numLanes;
    const laneCenters = Array.from({ length: numLanes }, (_, i) => marginX + (i + 0.5) * pitch);
    const halfW = pitch * 0.32;

    // Lane 1: MW Ladder bands (log10(MW) linear in y)
    const ladderKda = [150, 100, 75, 50, 37, 25];
    const ladderY = [72, 118, 158, 214, 268, 342];
    const ladderAmps = [18000, 22000, 26000, 25000, 28000, 19500];
    for (let i = 0; i < ladderKda.length; i++) {
      addBand(field, width, height, laneCenters[0], ladderY[i], halfW * 0.72, 5.2, ladderAmps[i], -1, rng);
    }

    // Loading slight lane-to-lane pipetting variation (0.88 .. 1.14) — shows why housekeeping normalization matters!
    const loadFactors = [1.0, 0.94, 1.08, 0.98, 1.12, 0.91, 1.04, 0.96, 1.07, 0.93];
    // True biological fold induction for Target (~55 kDa): Ctrl=1.0, 1uM=2.4, 10uM=4.6
    const targetBio = [0, 1.0, 0.96, 1.05, 2.35, 2.52, 2.38, 4.45, 4.78, 4.55];
    // Phospho-ERK1/2 doublet (~44 / 42 kDa): induced by drug
    const perk1Bio = [0, 0.55, 0.52, 0.58, 1.45, 1.55, 1.4, 2.6, 2.75, 2.5];
    const perk2Bio = [0, 0.72, 0.68, 0.75, 1.85, 1.95, 1.8, 3.1, 3.3, 3.05];

    const baseTargetAmp = 6800;
    const baseGapdhAmp = 29000;
    const basePerkAmp = 5400;

    for (let i = 1; i < numLanes; i++) {
      const cx = laneCenters[i];
      // Subtle realistic gel smile (edges migrate ~5px slower than center)
      const normX = (i - 4.5) / 4.5;
      const smileShift = -4.5 * (normX * normX);

      // Target protein (~55 kDa)
      addBand(
        field,
        width,
        height,
        cx,
        196 + smileShift,
        halfW,
        7.5,
        baseTargetAmp * targetBio[i] * loadFactors[i],
        -1,
        rng
      );

      // p-ERK1 (~44 kDa) & p-ERK2 (~42 kDa) close doublet
      addBand(
        field,
        width,
        height,
        cx,
        244 + smileShift,
        halfW * 0.96,
        4.3,
        basePerkAmp * perk1Bio[i] * loadFactors[i],
        -1,
        rng
      );
      addBand(
        field,
        width,
        height,
        cx,
        263 + smileShift,
        halfW * 0.96,
        4.4,
        basePerkAmp * perk2Bio[i] * loadFactors[i],
        -1,
        rng
      );

      // GAPDH Loading Control (~37 kDa)
      addBand(
        field,
        width,
        height,
        cx,
        326 + smileShift,
        halfW * 1.02,
        7.2,
        baseGapdhAmp * loadFactors[i],
        -1,
        rng
      );
    }

    return buildDemoImage(width, height, field, maxPossible, {
      fileName: 'Demo_ChemiDoc_ECL_DoseResponse_16bit.tif',
      demoId: 'chemidoc-dose-response',
      title: 'ChemiDoc ECL Dose-Response (16-bit, Dark-on-Light)',
      suggestedPolarity: 'dark-on-light',
      suggestedRoi: { x: 40, y: 36, w: width - 80, h: height - 72 },
      suggestedBgRoi: { x: 820, y: 408, w: 62, h: 36 },
      suggestedLaneMeta: [
        { name: 'MW Ladder', group: 'Ladder', isLadder: true },
        { name: 'Ctrl-1', group: 'Vehicle Ctrl' },
        { name: 'Ctrl-2', group: 'Vehicle Ctrl' },
        { name: 'Ctrl-3', group: 'Vehicle Ctrl' },
        { name: 'Drug 1µM-1', group: 'Drug 1 µM' },
        { name: 'Drug 1µM-2', group: 'Drug 1 µM' },
        { name: 'Drug 1µM-3', group: 'Drug 1 µM' },
        { name: 'Drug 10µM-1', group: 'Drug 10 µM' },
        { name: 'Drug 10µM-2', group: 'Drug 10 µM' },
        { name: 'Drug 10µM-3', group: 'Drug 10 µM' },
      ],
      suggestedRowNames: ['Target (~55 kDa)', 'p-ERK1 (44 kDa)', 'p-ERK2 (42 kDa)', 'GAPDH (37 kDa)'],
      suggestedLoadingRowIndex: 3,
      suggestedRefGroup: 'Vehicle Ctrl',
      suggestedLadderKda: ladderKda,
    });
  }

  /**
   * Demo 2: LI-COR Odyssey IRDye Fluorescent Blot (Bright-on-Dark, 8 lanes)
   * siRNA Knockdown: siScr (3) vs siTarget #1 (3) vs siTarget #2 (2) + β-Actin Loading Control
   */
  function generateLicorFluorescentKnockdown() {
    const width = 840;
    const height = 420;
    const maxPossible = 65535;
    const rng = mulberry32(998877);
    const field = new Float64Array(width * height);

    // Dark membrane background (~4200..6800) with gentle thermal/scanner glow gradient
    for (let y = 0; y < height; y++) {
      const yn = y / height;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xn = x / width;
        const bg = 4600 + 1900 * yn + 1100 * Math.pow(xn - 0.3, 2) + gaussianRand(rng) * 340;
        field[row + x] = bg;
      }
    }

    const numLanes = 8;
    const marginX = 64;
    const pitch = (width - marginX * 2) / numLanes;
    const laneCenters = Array.from({ length: numLanes }, (_, i) => marginX + (i + 0.5) * pitch);
    const halfW = pitch * 0.32;

    const loadFactors = [1.04, 0.96, 1.02, 0.95, 1.09, 0.98, 1.05, 0.93];
    // Target expression: siScr ~1.0, siTarget #1 ~0.22 (78% knockdown), siTarget #2 ~0.12 (88% knockdown)
    const targetLevel = [1.0, 0.95, 1.06, 0.23, 0.21, 0.25, 0.13, 0.11];

    for (let i = 0; i < numLanes; i++) {
      const cx = laneCenters[i];
      // Target Protein (~72 kDa) — bright on dark (+1 sign)
      addBand(field, width, height, cx, 134, halfW, 7.0, 32000 * targetLevel[i] * loadFactors[i], +1, rng);
      // β-Actin Loading Control (~42 kDa)
      addBand(field, width, height, cx, 286, halfW * 1.02, 7.6, 36000 * loadFactors[i], +1, rng);
    }

    return buildDemoImage(width, height, field, maxPossible, {
      fileName: 'Demo_LICOR_Fluorescence_Knockdown_16bit.tif',
      demoId: 'licor-fluorescence',
      title: 'LI-COR Fluorescent siRNA Knockdown (Bright-on-Dark)',
      suggestedPolarity: 'bright-on-dark',
      suggestedRoi: { x: 40, y: 34, w: width - 80, h: height - 68 },
      suggestedBgRoi: { x: 400, y: 194, w: 68, h: 32 },
      suggestedLaneMeta: [
        { name: 'siScr-1', group: 'siScr Ctrl' },
        { name: 'siScr-2', group: 'siScr Ctrl' },
        { name: 'siScr-3', group: 'siScr Ctrl' },
        { name: 'siKD1-1', group: 'siTarget #1' },
        { name: 'siKD1-2', group: 'siTarget #1' },
        { name: 'siKD1-3', group: 'siTarget #1' },
        { name: 'siKD2-1', group: 'siTarget #2' },
        { name: 'siKD2-2', group: 'siTarget #2' },
      ],
      suggestedRowNames: ['Target (~72 kDa)', 'β-Actin (42 kDa)'],
      suggestedLoadingRowIndex: 1,
      suggestedRefGroup: 'siScr Ctrl',
      suggestedLadderKda: null,
    });
  }

  /**
   * Demo 3: High Uneven Background & Saturation QC Blot (8-bit Dark-on-Light, 8 lanes)
   * Demonstrates curved uneven blot background subtraction + Saturation QC warning on an overexposed band.
   */
  function generateHighBgSaturationChallenge() {
    const width = 820;
    const height = 420;
    const maxPossible = 255;
    const rng = mulberry32(424242);
    const field = new Float64Array(width * height);

    // Steep uneven membrane shading (148..228 in 8-bit space) — challenges global background subtraction!
    for (let y = 0; y < height; y++) {
      const yn = y / height;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xn = x / width;
        const bg =
          224 -
          52 * yn -
          34 * Math.pow(Math.abs(xn - 0.15), 1.5) +
          16 * Math.sin(xn * Math.PI * 1.6) * Math.sin(yn * Math.PI) +
          gaussianRand(rng) * 3.0;
        field[row + x] = bg;
      }
    }

    const numLanes = 8;
    const marginX = 60;
    const pitch = (width - marginX * 2) / numLanes;
    const laneCenters = Array.from({ length: numLanes }, (_, i) => marginX + (i + 0.5) * pitch);
    const halfW = pitch * 0.31;

    // Increasing serial dilution / overexpression series (Lane 8 intentionally saturated to trigger QC badge!)
    const targetAmps = [24, 38, 56, 78, 102, 130, 165, 255];
    const ctrlAmps = [98, 102, 95, 101, 97, 104, 99, 100];

    for (let i = 0; i < numLanes; i++) {
      const cx = laneCenters[i];
      addBand(field, width, height, cx, 145, halfW, 7.2, targetAmps[i], -1, rng);
      addBand(field, width, height, cx, 294, halfW, 7.0, ctrlAmps[i], -1, rng);
    }

    return buildDemoImage(width, height, field, maxPossible, {
      fileName: 'Demo_HighBg_SaturationQC_8bit.png',
      demoId: 'high-bg-saturation',
      title: 'Uneven Background + Saturation QC (8-bit ECL)',
      suggestedPolarity: 'dark-on-light',
      suggestedRoi: { x: 38, y: 34, w: width - 76, h: height - 68 },
      suggestedBgRoi: { x: 64, y: 54, w: 60, h: 36 },
      suggestedLaneMeta: [
        { name: '0.25x', group: '0.25x' },
        { name: '0.5x', group: '0.5x' },
        { name: '1x', group: '1x' },
        { name: '1.5x', group: '1.5x' },
        { name: '2x', group: '2x' },
        { name: '3x', group: '3x' },
        { name: '4x', group: '4x' },
        { name: '8x (Sat)', group: '8x (Sat)' },
      ],
      suggestedRowNames: ['Target Series', 'α-Tubulin (50 kDa)'],
      suggestedLoadingRowIndex: 1,
      suggestedRefGroup: '1x',
      suggestedLadderKda: null,
    });
  }

  function generateDemo(presetId) {
    if (presetId === 'licor-fluorescence') return generateLicorFluorescentKnockdown();
    if (presetId === 'high-bg-saturation') return generateHighBgSaturationChallenge();
    return generateChemiDocDoseResponse();
  }

  const DEMO_PRESETS = [
    { id: 'chemidoc-dose-response', label: 'ChemiDoc ECL Dose-Response (16-bit, 10 lanes)' },
    { id: 'licor-fluorescence', label: 'LI-COR Fluorescent Knockdown (Bright-on-Dark, 8 lanes)' },
    { id: 'high-bg-saturation', label: 'Uneven Background & Saturation QC (8-bit, 8 lanes)' },
  ];

  const api = {
    DEMO_PRESETS,
    generateDemo,
    generateChemiDocDoseResponse,
    generateLicorFluorescentKnockdown,
    generateHighBgSaturationChallenge,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.BlotQuant = root.BlotQuant || {};
    root.BlotQuant.DemoGenerator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
