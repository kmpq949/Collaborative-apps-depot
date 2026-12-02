/**
 * OncoLab Studio — Synthetic Harmony-Style Assay Generators (96-Well 2D, 384-Well 2D, 3D Organoids)
 * Generates biologically realistic single-cell datasets with ground-truth pharmacology and spatial gradients
 * so scientists can test the complete pipeline offline immediately.
 *
 * NOTE: Clearly labeled synthetic Harmony-style fixtures; validate against real instrument exports in production.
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

  function randNorm(rng, mean, sd) {
    let u = 0;
    let v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return mean + sd * Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  function hillFraction(conc, ec50, hill) {
    if (!conc || conc <= 0) return 0;
    const ch = Math.pow(conc, hill);
    return ch / (Math.pow(ec50, hill) + ch);
  }

  function sampleCellMeasurements(rng, phase, apoptotic, g1Scale, zDepthFactor) {
    const zf = zDepthFactor == null ? 1.0 : zDepthFactor;
    let dnaNorm = 1.0;
    let edu = Math.max(5, randNorm(rng, 95, 28));
    let ph3 = Math.max(5, randNorm(rng, 75, 22));
    let area = Math.max(45, randNorm(rng, 165, 24));
    let roundness = Math.min(0.99, Math.max(0.45, randNorm(rng, 0.88, 0.04)));

    if (phase === 'G0/G1') {
      dnaNorm = Math.max(0.74, randNorm(rng, 1.0, 0.062));
      area = Math.max(60, randNorm(rng, 150, 18));
    } else if (phase === 'S') {
      dnaNorm = 1.05 + rng() * 0.88;
      edu = Math.max(520, randNorm(rng, 2150, 460));
      area = Math.max(85, randNorm(rng, 185, 22));
    } else if (phase === 'G2') {
      dnaNorm = Math.max(1.72, randNorm(rng, 1.98, 0.085));
      area = Math.max(105, randNorm(rng, 225, 24));
    } else if (phase === 'M') {
      dnaNorm = Math.max(1.75, randNorm(rng, 2.0, 0.08));
      ph3 = Math.max(850, randNorm(rng, 2900, 520));
      area = Math.max(70, randNorm(rng, 140, 20));
      roundness = Math.min(0.99, Math.max(0.65, randNorm(rng, 0.91, 0.03)));
    } else if (phase === 'Sub-G1') {
      dnaNorm = Math.max(0.18, Math.min(0.62, randNorm(rng, 0.42, 0.09)));
      area = Math.max(35, randNorm(rng, 85, 16));
      roundness = Math.min(0.85, Math.max(0.35, randNorm(rng, 0.62, 0.09)));
    } else if (phase === 'Polyploid') {
      dnaNorm = Math.max(2.6, randNorm(rng, 3.85, 0.25));
      area = Math.max(160, randNorm(rng, 320, 32));
    }

    const cc3 = apoptotic
      ? Math.max(780, randNorm(rng, 2650, 520))
      : Math.max(8, randNorm(rng, 88, 26));

    const dapiSum = Math.max(5000, dnaNorm * g1Scale * zf);
    const dapiMean = dapiSum / area;

    return {
      dapiSum: Math.round(dapiSum),
      dapiMean: Math.round(dapiMean * 10) / 10,
      edu: Math.round(edu * zf * 10) / 10,
      ph3: Math.round(ph3 * zf * 10) / 10,
      cc3: Math.round(cc3 * zf * 10) / 10,
      area: Math.round(area * 10) / 10,
      roundness: Math.round(roundness * 1000) / 1000,
      compactness: Math.round(Math.min(1, Math.max(0.4, roundness + randNorm(rng, 0.02, 0.03))) * 1000) / 1000,
    };
  }

  function pickPhaseFromProbs(rng, probs) {
    const r = rng();
    let acc = 0;
    for (const [ph, p] of probs) {
      acc += p;
      if (r <= acc) return ph;
    }
    return probs[probs.length - 1][0];
  }

  function treatmentProfile(compound, conc) {
    // Baseline HCT116 proliferating profile: G1 46%, S 33%, G2 15%, M 4%, Sub-G1 1%, Poly 1%; CC3+ 2.5%
    if (!compound || compound === 'DMSO' || compound === 'Untreated') {
      return {
        probs: [['G0/G1', 0.46], ['S', 0.33], ['G2', 0.15], ['M', 0.04], ['Sub-G1', 0.01], ['Polyploid', 0.01]],
        apopProb: 0.025,
        countFactor: 1.0,
      };
    }
    if (compound === 'Palbociclib') {
      const f = hillFraction(conc, 0.12, 1.5);
      return {
        probs: [
          ['G0/G1', 0.46 + 0.45 * f],
          ['S', 0.33 * (1 - 0.92 * f)],
          ['G2', 0.15 * (1 - 0.65 * f)],
          ['M', 0.04 * (1 - 0.9 * f)],
          ['Sub-G1', 0.01 + 0.015 * f],
          ['Polyploid', 0.01 * (1 - 0.5 * f)],
        ],
        apopProb: 0.025 + 0.045 * f,
        countFactor: 1.0 - 0.42 * f,
      };
    }
    if (compound === 'Nocodazole') {
      const f = hillFraction(conc, 0.06, 1.7);
      return {
        probs: [
          ['G0/G1', 0.46 * (1 - 0.8 * f)],
          ['S', 0.33 * (1 - 0.72 * f)],
          ['G2', 0.15 + 0.16 * f],
          ['M', 0.04 + 0.48 * f],
          ['Sub-G1', 0.01 + 0.04 * f],
          ['Polyploid', 0.01 + 0.06 * f],
        ],
        apopProb: 0.025 + 0.24 * f,
        countFactor: 1.0 - 0.52 * f,
      };
    }
    if (compound === 'RO-3306') {
      const f = hillFraction(conc, 1.5, 1.8);
      return {
        probs: [
          ['G0/G1', 0.46 * (1 - 0.72 * f)],
          ['S', 0.33 * (1 - 0.65 * f)],
          ['G2', 0.15 + 0.58 * f],
          ['M', 0.04 * (1 - 0.85 * f)],
          ['Sub-G1', 0.01 + 0.02 * f],
          ['Polyploid', 0.01 + 0.03 * f],
        ],
        apopProb: 0.025 + 0.08 * f,
        countFactor: 1.0 - 0.35 * f,
      };
    }
    if (compound === 'Staurosporine') {
      const f = hillFraction(conc, 0.08, 1.6);
      return {
        probs: [
          ['G0/G1', 0.46 * (1 - 0.55 * f)],
          ['S', 0.33 * (1 - 0.85 * f)],
          ['G2', 0.15 * (1 - 0.5 * f)],
          ['M', 0.04 * (1 - 0.8 * f)],
          ['Sub-G1', 0.01 + 0.42 * f],
          ['Polyploid', 0.01],
        ],
        apopProb: 0.025 + 0.78 * f,
        countFactor: 1.0 - 0.68 * f,
      };
    }
    // Hydroxyurea / Camptothecin / other S-arrest
    const f = hillFraction(conc || 1.0, 0.4, 1.3);
    return {
      probs: [
        ['G0/G1', 0.46 * (1 - 0.5 * f)],
        ['S', 0.33 + 0.32 * f],
        ['G2', 0.15 * (1 - 0.4 * f)],
        ['M', 0.04 * (1 - 0.8 * f)],
        ['Sub-G1', 0.01 + 0.05 * f],
        ['Polyploid', 0.01],
      ],
      apopProb: 0.025 + 0.15 * f,
      countFactor: 1.0 - 0.4 * f,
    };
  }

  /**
   * Generate a realistic 96-well synthetic Harmony TXT + plate map (~11,500 cells, fast in browser).
   */
  function generateSynthetic96Well(seed) {
    const rng = mulberry32(seed || 202601);
    const ROW_LETTERS = 'ABCDEFGH';
    const doses = [0.003, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0];
    const plateMap = {};

    // Layout: Rows A-B Palbociclib (cols 5-12), Rows C-D Nocodazole, Rows E-F RO-3306, Rows G-H Staurosporine
    // Cols 1-2: Vehicle DMSO (16 wells); Col 3: Untreated; Col 4: Reference controls (Palbo/Noco/Stauro/T0)
    const rowCompounds = [
      'Palbociclib', 'Palbociclib',
      'Nocodazole', 'Nocodazole',
      'RO-3306', 'RO-3306',
      'Staurosporine', 'Staurosporine',
    ];

    for (let r = 0; r < 8; r++) {
      for (let c = 1; c <= 12; c++) {
        const wid = ROW_LETTERS[r] + String(c).padStart(2, '0');
        const bioRep = r % 2 === 0 ? 'BR1' : 'BR2';
        if (c <= 2) {
          plateMap[wid] = { wellId: wid, cellLine: 'HCT116', compound: 'DMSO', concentration: 0, concentrationUnit: 'uM', controlType: 'vehicle', timePoint: '24h', bioRep };
        } else if (c === 3) {
          plateMap[wid] = { wellId: wid, cellLine: 'HCT116', compound: 'Untreated', concentration: 0, concentrationUnit: 'uM', controlType: 'untreated', timePoint: '24h', bioRep };
        } else if (c === 4) {
          if (r < 2) plateMap[wid] = { wellId: wid, cellLine: 'HCT116', compound: 'Palbociclib', concentration: 1.0, concentrationUnit: 'uM', controlType: 'g1_control', timePoint: '24h', bioRep };
          else if (r < 4) plateMap[wid] = { wellId: wid, cellLine: 'HCT116', compound: 'Nocodazole', concentration: 0.3, concentrationUnit: 'uM', controlType: 'mitotic_control', timePoint: '24h', bioRep };
          else if (r < 6) plateMap[wid] = { wellId: wid, cellLine: 'HCT116', compound: 'Staurosporine', concentration: 1.0, concentrationUnit: 'uM', controlType: 'apoptosis_control', timePoint: '24h', bioRep };
          else plateMap[wid] = { wellId: wid, cellLine: 'HCT116', compound: 'Hydroxyurea', concentration: 2.0, concentrationUnit: 'uM', controlType: 'treatment', timePoint: '24h', bioRep };
        } else {
          const dose = doses[c - 5];
          plateMap[wid] = {
            wellId: wid,
            cellLine: 'HCT116',
            compound: rowCompounds[r],
            concentration: dose,
            concentrationUnit: 'uM',
            controlType: 'treatment',
            timePoint: '24h',
            bioRep,
          };
        }
      }
    }

    const headerCols = [
      'Row', 'Column', 'Field', 'Object No',
      'Nuclei - Intensity Nucleus DAPI Sum',
      'Nuclei - Intensity Nucleus DAPI Mean',
      'Nuclei - Intensity Nucleus EdU Mean',
      'Nuclei - Intensity Nucleus pH3 Mean',
      'Nuclei - Intensity Cell Cleaved Caspase-3 Mean',
      'Nuclei - Nucleus Area [px²]',
      'Nuclei - Nucleus Roundness',
      'Nuclei - Nucleus Compactness',
    ];

    const lines = [
      'Application\tHarmony 5.1 (SYNTHETIC DEMO FIXTURE)',
      'Plate Name\tOncoLab_Synthetic_96W_HCT116',
      'Assay\tCell Cycle & Apoptosis 4-Marker (DAPI/EdU/pH3/CC3)',
      '[Data]',
      headerCols.join('\t'),
    ];

    const g1Scale = 450000;
    const groundTruth = [];
    for (let r = 1; r <= 8; r++) {
      for (let c = 1; c <= 12; c++) {
        const wid = ROW_LETTERS[r - 1] + String(c).padStart(2, '0');
        const ann = plateMap[wid];
        const prof = treatmentProfile(ann.compound, ann.concentration);
        const nCells = Math.max(38, Math.round(135 * prof.countFactor * (0.92 + rng() * 0.16)));
        for (let i = 1; i <= nCells; i++) {
          const field = ((i - 1) % 4) + 1;
          // Inject ~1.8% realistic QC artifacts (doublets or tiny debris)
          const qcRoll = rng();
          let meas;
          let truePhase;
          let trueApop = false;
          if (qcRoll < 0.01) {
            meas = sampleCellMeasurements(rng, 'G2', false, g1Scale, 1.0);
            meas.area = Math.round(randNorm(rng, 520, 40) * 10) / 10;
            meas.roundness = 0.42;
            truePhase = 'QC_Doublet';
          } else if (qcRoll < 0.018) {
            meas = sampleCellMeasurements(rng, 'Sub-G1', false, g1Scale, 1.0);
            meas.area = 18.0;
            meas.dapiSum = 12000;
            truePhase = 'QC_Debris';
          } else {
            truePhase = pickPhaseFromProbs(rng, prof.probs);
            trueApop = rng() < prof.apopProb;
            meas = sampleCellMeasurements(rng, truePhase, trueApop, g1Scale, 1.0);
          }
          groundTruth.push({ wellId: wid, phase: truePhase, apoptotic: trueApop });
          lines.push(
            [
              r, c, field, i,
              meas.dapiSum, meas.dapiMean, meas.edu, meas.ph3, meas.cc3,
              meas.area, meas.roundness, meas.compactness,
            ].join('\t')
          );
        }
      }
    }

    return {
      name: 'Synthetic_96Well_HCT116_Harmony.txt',
      plateFormat: 96,
      harmonyText: lines.join('\n'),
      plateMap,
      groundTruth,
      trueEc50uM: { Palbociclib: 0.12, Nocodazole: 0.06, 'RO-3306': 1.5, Staurosporine: 0.08 },
      t0BaselineCount: 68,
    };
  }

  /**
   * Generate a realistic 3D Organoid / PDO synthetic Harmony dataset with X/Y/Z coordinates,
   * proliferating periphery vs quiescent core, and Z-depth fluorescence attenuation.
   */
  function generateSynthetic3DOrganoids(seed) {
    const rng = mulberry32(seed || 202603);
    const plateMap = {};
    const conditions = [
      { wells: ['A01', 'A02', 'B01', 'B02'], compound: 'DMSO', conc: 0, ctrl: 'vehicle' },
      { wells: ['A03', 'A04', 'B03', 'B04'], compound: 'Palbociclib', conc: 0.5, ctrl: 'treatment' },
      { wells: ['A05', 'A06', 'B05', 'B06'], compound: 'Nocodazole', conc: 0.2, ctrl: 'treatment' },
      { wells: ['A07', 'A08', 'B07', 'B08'], compound: 'Staurosporine', conc: 0.3, ctrl: 'treatment' },
    ];
    for (const grp of conditions) {
      for (const w of grp.wells) {
        plateMap[w] = {
          wellId: w,
          cellLine: 'CRC-PDO-04',
          compound: grp.compound,
          concentration: grp.conc,
          concentrationUnit: 'uM',
          controlType: grp.ctrl,
          timePoint: '72h',
          bioRep: w.startsWith('A') ? 'BR1' : 'BR2',
        };
      }
    }

    const headerCols = [
      'Well', 'Field', 'Object No', 'Organoid ID',
      'Nuclei - X Position [µm]', 'Nuclei - Y Position [µm]', 'Nuclei - Z Position [µm]',
      'Nuclei - Intensity Nucleus DAPI Sum',
      'Nuclei - Intensity Nucleus DAPI Mean',
      'Nuclei - Intensity Nucleus EdU Mean',
      'Nuclei - Intensity Nucleus pH3 Mean',
      'Nuclei - Intensity Cell Cleaved Caspase-3 Mean',
      'Nuclei - Nucleus Area [px²]',
      'Nuclei - Nucleus Roundness',
    ];
    const lines = [
      'Application\tHarmony 5.1 3D Organoid Stack (SYNTHETIC PDO DEMO)',
      'Plate Name\tOncoLab_Synthetic_3D_PDO_CRC04',
      '[Data]',
      headerCols.join('\t'),
    ];

    const g1Scale = 480000;
    let orgCounter = 0;
    for (const grp of conditions) {
      for (const wid of grp.wells) {
        for (let o = 1; o <= 4; o++) {
          orgCounter++;
          const orgId = `PDO_${String(orgCounter).padStart(3, '0')}`;
          const radius = 55 + rng() * 25;
          const nCells = 65 + Math.floor(rng() * 35);
          for (let i = 1; i <= nCells; i++) {
            // Sample point inside 3D sphere
            let dx, dy, dz, rNorm;
            do {
              dx = rng() * 2 - 1;
              dy = rng() * 2 - 1;
              dz = rng() * 2 - 1;
              rNorm = Math.sqrt(dx * dx + dy * dy + dz * dz);
            } while (rNorm > 1 || rNorm === 0);

            const xUm = Math.round((200 + dx * radius) * 10) / 10;
            const yUm = Math.round((200 + dy * radius) * 10) / 10;
            const zUm = Math.round((15 + (dz + 1) * 0.5 * 95) * 10) / 10;
            const isRim = rNorm >= 0.65;
            // Realistic Z-depth optical attenuation (~28% drop over 110 µm)
            const zAtten = Math.max(0.65, 1.0 - 0.0028 * zUm);

            let probs;
            let apopProb;
            if (grp.compound === 'DMSO') {
              probs = isRim
                ? [['G0/G1', 0.36], ['S', 0.44], ['G2', 0.14], ['M', 0.05], ['Sub-G1', 0.01]]
                : [['G0/G1', 0.72], ['S', 0.12], ['G2', 0.10], ['M', 0.02], ['Sub-G1', 0.04]];
              apopProb = isRim ? 0.03 : 0.09;
            } else if (grp.compound === 'Palbociclib') {
              probs = [['G0/G1', 0.84], ['S', 0.05], ['G2', 0.08], ['M', 0.01], ['Sub-G1', 0.02]];
              apopProb = isRim ? 0.05 : 0.08;
            } else if (grp.compound === 'Nocodazole') {
              probs = isRim
                ? [['G0/G1', 0.18], ['S', 0.12], ['G2', 0.24], ['M', 0.42], ['Sub-G1', 0.04]]
                : [['G0/G1', 0.55], ['S', 0.10], ['G2', 0.17], ['M', 0.13], ['Sub-G1', 0.05]];
              apopProb = isRim ? 0.19 : 0.12;
            } else {
              probs = [['G0/G1', 0.28], ['S', 0.06], ['G2', 0.12], ['M', 0.02], ['Sub-G1', 0.52]];
              apopProb = isRim ? 0.68 : 0.48;
            }

            const ph = pickPhaseFromProbs(rng, probs);
            const ap = rng() < apopProb;
            const meas = sampleCellMeasurements(rng, ph, ap, g1Scale, zAtten);
            lines.push(
              [
                wid, o, i, orgId,
                xUm, yUm, zUm,
                meas.dapiSum, meas.dapiMean, meas.edu, meas.ph3, meas.cc3,
                meas.area, meas.roundness,
              ].join('\t')
            );
          }
        }
      }
    }

    return {
      name: 'Synthetic_3D_Organoids_PDO_Harmony.txt',
      plateFormat: 96,
      harmonyText: lines.join('\n'),
      plateMap,
    };
  }

  const api = {
    generateSynthetic96Well,
    generateSynthetic3DOrganoids,
  };

  root.OncoLabProfiler = root.OncoLabProfiler || {};
  root.OncoLabProfiler.DemoGenerator = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
