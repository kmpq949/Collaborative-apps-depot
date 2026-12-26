/* PhenoPilot HCI v4.0 — 14-Assay Realistic 16-bit TIFF Synthetic Benchmark Suite
 * Zero downloads; every demo synthesizes realistic 16-bit TIFF images on the fly:
 *   ddr, membrane, spheroid, organoid, cellcycle, synergy, mito, painting, adc, fate,
 *   neurite, spatial, superres, functional
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const W = 192;
  const ROWS = 'ABCDEFGH';

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const gauss = (r) => Math.sqrt(-2 * Math.log(Math.max(1e-7, r()))) * Math.cos(2 * Math.PI * r());

  function addBlob(arr, w, cx, cy, rx, ry, amp, sharpness = 2.8) {
    const x0 = Math.max(0, Math.floor(cx - rx * 1.5)), x1 = Math.min(w - 1, Math.ceil(cx + rx * 1.5));
    const y0 = Math.max(0, Math.floor(cy - ry * 1.5)), y1 = Math.min(w - 1, Math.ceil(cy + ry * 1.5));
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const d2 = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (d2 < 2.2) arr[row + x] += amp / (1 + Math.pow(d2, sharpness));
      }
    }
  }

  function addRing(arr, w, cx, cy, rad, thickness, amp) {
    const x0 = Math.max(0, Math.floor(cx - rad - thickness * 2)), x1 = Math.min(w - 1, Math.ceil(cx + rad + thickness * 2));
    const y0 = Math.max(0, Math.floor(cy - rad - thickness * 2)), y1 = Math.min(w - 1, Math.ceil(cy + rad + thickness * 2));
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const d = Math.abs(Math.hypot(x - cx, y - cy) - rad);
        if (d < thickness * 2.2) arr[row + x] += amp * Math.exp(-(d * d) / (2 * thickness * thickness));
      }
    }
  }

  function addFilament(arr, w, x0, y0, steps, angle, amp, r) {
    let x = x0, y = y0, ang = angle;
    for (let s = 0; s < steps; s++) {
      addBlob(arr, w, x, y, 1.3, 1.3, amp, 2.0);
      ang += (r() - 0.5) * 0.45;
      x += Math.cos(ang) * 1.25;
      y += Math.sin(ang) * 1.25;
      if (x < 6 || y < 6 || x > w - 7 || y > w - 7) break;
    }
  }

  function finish(arr, w, bg, noise, r, vig = 0, blur = 0) {
    let src = arr;
    if (blur > 0.3 && PP.vision) src = PP.vision.gaussian(arr, w, w, blur);
    const out = new Float32Array(w * w);
    const half = w / 2;
    for (let y = 0; y < w; y++) {
      const dy = (y - half) / half, row = y * w;
      for (let x = 0; x < w; x++) {
        const dx = (x - half) / half;
        const v = src[row + x] * (1 - vig * (dx * dx + dy * dy) * 0.5) + bg + gauss(r) * noise;
        out[row + x] = v < 0 ? 0 : v > 65535 ? 65535 : v;
      }
    }
    return out;
  }

  function placeCells(targetN, radBase, r, condense = false) {
    const cells = [];
    for (let i = 0; i < Math.max(4, Math.round(targetN)); i++) {
      let cx = 0, cy = 0, ok = false;
      const rad = (condense ? radBase * 0.74 : radBase) + (r() - 0.5) * 2.2;
      for (let t = 0; t < 28; t++) {
        cx = 16 + r() * (W - 32); cy = 16 + r() * (W - 32);
        if (cells.every((c) => Math.hypot(c.x - cx, c.y - cy) > c.rad + rad + 2.0)) { ok = true; break; }
      }
      if (ok) cells.push({ x: cx, y: cy, rad });
    }
    return cells;
  }

  const CATALOG = [
    { id: 'ddr', name: 'DNA damage foci + viability (60w, 2D)' },
    { id: 'membrane', name: 'Dim CellBrite plasma membranes (12w, 2D)' },
    { id: 'spheroid', name: 'Drug penetration in 3D spheroids (8w × 7Z)' },
    { id: 'organoid', name: 'Brightfield organoid growth (8w × 4T)' },
    { id: 'cellcycle', name: 'Resistant subset & EdU/pH3 cell cycle (16w, 2D)' },
    { id: 'synergy', name: 'Drug combination grid — Bliss & HSA (16w, 2D)' },
    { id: 'mito', name: 'Mitochondrial network & mitophagy (12w, 2D)' },
    { id: 'painting', name: 'Cell Painting mechanism matching (12w, 2D)' },
    { id: 'adc', name: 'ADC uptake kinetics & lysosomes (12w × 4T)' },
    { id: 'fate', name: '4D live-cell lineage, divisions & deaths (9w × 5T)' },
    { id: 'neurite', name: 'Neurite outgrowth, Sholl & synapses (8w, 2D)' },
    { id: 'spatial', name: 'Multiplexed tissue spatial biology (8w, 2D)' },
    { id: 'superres', name: 'Super-res FRC resolution & DBSCAN (6w, 2D)' },
    { id: 'functional', name: 'Functional FRAP & Ca²⁺ oscillations (6w × 10T)' },
    { id: 'wound', name: 'Brightfield scratch wound-healing & confluency (6w × 5T)' },
    { id: 'fret', name: 'Sensitized FRET & ratiometric kinase biosensor (8w, 2D)' }
  ];

  async function dataset(id = 'ddr', onProgress) {
    const entries = [], truth = {}, plateMap = {};
    const stepProg = async (i, n) => {
      if (i % 5 === 4) {
        if (onProgress) onProgress((i + 1) / n);
        if (typeof setTimeout === 'function' && typeof window !== 'undefined') await new Promise((res) => setTimeout(res, 0));
      }
    };

    // 1. DDR (60w) — Selective active + inactive + cytotoxic confounder + blur + vignetting
    if (id === 'ddr') {
      const doses = [0.003, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0], ec50 = 0.25;
      const spec = [];
      for (let ri = 1; ri <= 6; ri++) for (let ci = 2; ci <= 11; ci++) {
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        let role = 'sample', compound = '', conc = null, foci = 0.6, cells = 28, condense = false;
        if (ci === 2) { role = 'neg'; compound = 'DMSO'; foci = 0.5; cells = 29; }
        else if (ci === 11) { role = 'pos'; compound = 'Etoposide'; conc = 10; foci = 7.4; cells = 24; }
        else {
          conc = doses[ci - 3];
          if (ri <= 2) { compound = 'PP-104 (Active)'; foci = 0.6 + 6.9 / (1 + Math.pow(ec50 / conc, 1.35)); cells = Math.max(20, 29 - (conc > 3 ? 4 : 0)); }
          else if (ri <= 4) { compound = 'PP-208 (Inactive)'; foci = 0.6 + ((ci - 3) % 2) * 0.2; cells = 28; }
          else if (ri === 5) { compound = 'Stauro-X (Toxic)'; foci = conc >= 1 ? 5.6 : 0.7; cells = conc >= 1 ? 9 : 27; condense = conc >= 1; }
          else { compound = 'PP-319 (Weak)'; foci = 0.6 + 3.0 / (1 + Math.pow(1.4 / conc, 1.1)); cells = 27; }
        }
        spec.push({ r: ri + 1, c: ci, well, role, compound, conc, foci, cells, condense, blur: well === 'F06' ? 4.8 : 0 });
      }
      for (let i = 0; i < spec.length; i++) {
        const o = spec[i], r = rng(2026 + i * 31);
        const dna = new Float32Array(W * W), tgt = new Float32Array(W * W), body = new Float32Array(W * W);
        const cells = placeCells(o.cells, 8.8, r, o.condense);
        let totF = 0;
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, o.condense ? 4800 : 3400, 3.4);
          addBlob(body, W, c.x, c.y, c.rad * 1.65, c.rad * 1.65, 1300, 2.2);
          const nf = Math.max(0, Math.round(o.foci + gauss(r) * 0.75));
          addBlob(tgt, W, c.x, c.y, c.rad * 0.95, c.rad * 0.95, 240 + nf * 60, 2.5);
          const placed = [];
          for (let k = 0; k < nf; k++) {
            let fx = c.x, fy = c.y, ok = false;
            for (let t = 0; t < 24; t++) {
              const ang = r() * Math.PI * 2, dist = Math.sqrt(r()) * c.rad * 0.72;
              fx = c.x + Math.cos(ang) * dist; fy = c.y + Math.sin(ang) * dist;
              if (placed.every((p) => Math.hypot(p[0] - fx, p[1] - fy) >= 3.2)) { ok = true; break; }
            }
            if (ok) { placed.push([fx, fy]); addBlob(tgt, W, fx, fy, 1.3, 1.3, 5200 + r() * 1400, 2.4); }
          }
          totF += placed.length;
        }
        truth[o.well] = { cells: cells.length, foci: cells.length ? totF / cells.length : 0 };
        const rr = String(o.r).padStart(2, '0'), cc = String(o.c).padStart(2, '0');
        [finish(dna, W, 240, 42, r, 0.24, o.blur), finish(tgt, W, 220, 38, r, 0.2, o.blur), finish(body, W, 210, 40, r, 0.18, o.blur)].forEach((im, k) => {
          entries.push({ path: `Demo_DDR/Images/r${rr}c${cc}f01p01-ch${k + 1}sk1fk1fl1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[o.well] = { role: o.role, compound: o.compound, conc: o.conc };
        await stepProg(i, spec.length);
      }
      return { id, title: 'γH2AX DNA Damage Screen (60w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst 33342', ch2: 'γH2AX', ch3: 'α-Tubulin' }, goal: 'Which compounds raise γH2AX foci AND preserve viability, and what is the EC50?', ec50 };
    }

    // 2. DIM CELLBRITE PLASMA MEMBRANE (12w)
    if (id === 'membrane') {
      const doses = [0.01, 0.05, 0.2, 0.8, 3.0, 12.0];
      for (let i = 0; i < 12; i++) {
        const ri = Math.floor(i / 6), ci = (i % 6) + 1;
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        const r = rng(4001 + i * 29);
        const isNeg = ri === 0 && ci <= 3, isPos = ri === 0 && ci >= 4;
        const conc = ri === 1 ? doses[ci - 1] : isPos ? 10 : null;
        const role = isNeg ? 'neg' : isPos ? 'pos' : 'sample';
        const compound = isNeg ? 'Vehicle' : isPos ? 'Surface-Ref' : 'MemDrug-7';
        const surfStrength = isNeg ? 0.25 : isPos ? 1.0 : 0.25 + 0.78 / (1 + Math.pow(0.4 / conc, 1.3));
        const dna = new Float32Array(W * W), poi = new Float32Array(W * W), cb = new Float32Array(W * W);
        const cells = placeCells(16, 8.5, r);
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3500, 3.2);
          // Dim noisy CellBrite membrane ring (tests closed-loop Hessian ridge tracing!)
          addRing(cb, W, c.x, c.y, c.rad * 1.75, 1.3, 460 + r() * 140);
          addBlob(cb, W, c.x, c.y, c.rad * 1.5, c.rad * 1.5, 95, 2.0);
          // Target POI shifts from cytoplasm to plasma membrane with dose
          addRing(poi, W, c.x, c.y, c.rad * 1.75, 1.4, 300 + 2200 * surfStrength);
          addBlob(poi, W, c.x, c.y, c.rad * 1.4, c.rad * 1.4, 900 * (1 - 0.55 * surfStrength), 2.2);
        }
        [finish(dna, W, 220, 35, r), finish(poi, W, 210, 34, r), finish(cb, W, 200, 48, r)].forEach((im, k) => {
          entries.push({ path: `Demo_Membrane/Plate_${well}_s1_w${k + 1}.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[well] = { role, compound, conc };
        await stepProg(i, 12);
      }
      return { id, title: 'Dim CellBrite Membrane Screen (12w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { w1: 'Hoechst 33342', w2: 'POI-FITC', w3: 'CellBrite-Cy7' }, goal: 'Trace dim CellBrite plasma membranes and quantify membrane-to-cytoplasm enrichment across doses.', ec50: 0.4 };
    }

    // 3. 3D SPHEROID PENETRATION (8w × 7 Z-planes with OME-XML z-step=6µm)
    if (id === 'spheroid') {
      const zN = 7, zStep = 6.0;
      const omeDesc = `<OME><Image><Pixels SizeC="1" SizeZ="1" SizeT="1" DimensionOrder="XYZCT" PhysicalSizeX="2.0" PhysicalSizeXUnit="µm" PhysicalSizeZ="${zStep}" PhysicalSizeZUnit="µm"/></Image></OME>`;
      const arms = [
        { well: 'A01', role: 'neg', compound: 'Poor-Pen', conc: null, pen: 14 },
        { well: 'A02', role: 'neg', compound: 'Poor-Pen', conc: null, pen: 16 },
        { well: 'A03', role: 'neg', compound: 'Poor-Pen', conc: null, pen: 15 },
        { well: 'A04', role: 'sample', compound: 'Mid-Drug', conc: 1, pen: 32 },
        { well: 'B01', role: 'sample', compound: 'Deep-ADC', conc: 1, pen: 52 },
        { well: 'B02', role: 'pos', compound: 'Deep-Ref', conc: 10, pen: 64 },
        { well: 'B03', role: 'pos', compound: 'Deep-Ref', conc: 10, pen: 62 },
        { well: 'B04', role: 'pos', compound: 'Deep-Ref', conc: 10, pen: 65 }
      ];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(5100 + i * 41);
        const R = 48; // 96 µm radius spheroid at 2 µm/px
        for (let z = 0; z < zN; z++) {
          const dz = (z - (zN - 1) / 2) * zStep;
          const sliceR = Math.sqrt(Math.max(0, (R * 2) ** 2 - dz * dz)) / 2; // in px
          const dna = new Float32Array(W * W), drug = new Float32Array(W * W);
          const atten = Math.exp(-(z * zStep) / 110);
          for (let y = 0; y < W; y++) {
            for (let x = 0; x < W; x++) {
              const d = Math.hypot(x - W / 2, y - W / 2);
              if (d <= sliceR) {
                const depthUm = (sliceR - d) * 2.0;
                dna[y * W + x] = 2800 * atten * (0.85 + 0.3 * Math.sin(x * 0.45) * Math.cos(y * 0.45));
                drug[y * W + x] = 3600 * Math.exp(-depthUm / a.pen) * atten;
              }
            }
          }
          const rr = String(Math.floor(i / 4) + 1).padStart(2, '0'), cc = String((i % 4) + 1).padStart(2, '0');
          const zp = String(z + 1).padStart(2, '0');
          entries.push({ path: `Demo_3DSpheroid/r${rr}c${cc}f01p${zp}-ch1sk1.tiff`, data: PP.tiff.encode16(finish(dna, W, 180, 30, r), W, W, omeDesc) });
          entries.push({ path: `Demo_3DSpheroid/r${rr}c${cc}f01p${zp}-ch2sk1.tiff`, data: PP.tiff.encode16(finish(drug, W, 160, 28, r), W, W, omeDesc) });
        }
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, arms.length);
      }
      return { id, title: '3D Spheroid Drug Penetration (8w × 7Z)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst 33342', ch2: 'Drug-AF647' }, goal: 'How deep does the drug penetrate into 3D spheroids, and what is the 3D volume?' };
    }

    // 4. BRIGHTFIELD LABEL-FREE ORGANOID GROWTH (8w × 4 timepoints)
    if (id === 'organoid') {
      const wells = [
        { well: 'A01', role: 'neg', compound: 'Vehicle', conc: null, rate: 1.32 },
        { well: 'A02', role: 'neg', compound: 'Vehicle', conc: null, rate: 1.30 },
        { well: 'A03', role: 'neg', compound: 'Vehicle', conc: null, rate: 1.29 },
        { well: 'A04', role: 'sample', compound: 'Chemo-A', conc: 0.1, rate: 1.18 },
        { well: 'B01', role: 'sample', compound: 'Chemo-A', conc: 1.0, rate: 1.04 },
        { well: 'B02', role: 'pos', compound: 'Chemo-A', conc: 10, rate: 0.94 },
        { well: 'B03', role: 'pos', compound: 'Chemo-A', conc: 10, rate: 0.95 },
        { well: 'B04', role: 'pos', compound: 'Chemo-A', conc: 10, rate: 0.93 }
      ];
      for (let i = 0; i < wells.length; i++) {
        const o = wells[i], r = rng(6100 + i * 19);
        const orgs = placeCells(7, 11, r);
        for (let t = 1; t <= 4; t++) {
          const bf = new Float32Array(W * W).fill(38000);
          const scale = Math.pow(o.rate, t - 1);
          for (const c of orgs) {
            const rad = Math.min(26, c.rad * scale);
            // Brightfield organoid: dark interior + crisp dark outer rim
            addBlob(bf, W, c.x, c.y, rad, rad, -14000, 2.2);
            addRing(bf, W, c.x, c.y, rad, 1.5, -11000);
          }
          const rr = String(Math.floor(i / 4) + 1).padStart(2, '0'), cc = String((i % 4) + 1).padStart(2, '0');
          entries.push({ path: `Demo_Organoid/r${rr}c${cc}f01p01-ch1sk${t}.tiff`, data: PP.tiff.encode16(finish(bf, W, 0, 280, r), W, W) });
        }
        plateMap[o.well] = { role: o.role, compound: o.compound, conc: o.conc };
        await stepProg(i, wells.length);
      }
      return { id, title: 'Brightfield Organoid Growth (8w × 4T)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Brightfield' }, goal: 'Measure brightfield organoid growth rate over time across treatments.' };
    }

    // 5. RESISTANT SUBSET & EdU/pH3 4-PHASE CELL CYCLE (16w)
    if (id === 'cellcycle') {
      const arms = [
        { role: 'neg', compound: 'DMSO', conc: null, sFrac: 0.34, mFrac: 0.04, respFrac: 0.05 },
        { role: 'sample', compound: 'CDK4/6i (Partial)', conc: 1, sFrac: 0.14, mFrac: 0.01, respFrac: 0.65 },
        { role: 'sample', compound: 'Aurora-i (Mitotic)', conc: 1, sFrac: 0.10, mFrac: 0.32, respFrac: 0.85 },
        { role: 'pos', compound: 'Palbo-Ref', conc: 5, sFrac: 0.04, mFrac: 0.0, respFrac: 0.94 }
      ];
      for (let i = 0; i < 16; i++) {
        const ri = Math.floor(i / 4), ci = (i % 4) + 1;
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        const a = arms[ri], r = rng(7001 + i * 23);
        const dna = new Float32Array(W * W), edu = new Float32Array(W * W), ph3 = new Float32Array(W * W);
        const cells = placeCells(26, 8.2, r);
        for (const c of cells) {
          const u = r();
          const isM = u < a.mFrac, isS = !isM && u < a.mFrac + a.sFrac;
          const isResp = r() < a.respFrac;
          const dnaAmp = isM ? 6200 : isS ? 4600 : 3200;
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, dnaAmp, 3.2);
          addBlob(edu, W, c.x, c.y, c.rad * 0.9, c.rad * 0.9, isS ? 4200 : 280, 2.8);
          addBlob(ph3, W, c.x, c.y, c.rad * 0.85, c.rad * 0.85, isM ? 5400 : isResp ? 1400 : 240, 2.8);
        }
        [finish(dna, W, 220, 35, r), finish(edu, W, 200, 32, r), finish(ph3, W, 200, 32, r)].forEach((im, k) => {
          entries.push({ path: `Demo_CellCycle/r0${ri + 1}c0${ci}f01p01-ch${k + 1}sk1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, 16);
      }
      return { id, title: 'Cell Cycle & Resistant Subset (16w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst 33342', ch2: 'EdU', ch3: 'pH3' }, goal: 'Classify G1/S/G2/M cell cycle phases from EdU and pH3 AND detect responder vs resistant subpopulations.' };
    }

    // 6. DRUG COMBINATION SYNERGY GRID (16w — 4x4 DrugA × DrugB)
    if (id === 'synergy') {
      const dA = [0, 0.1, 0.5, 2.0], dB = [0, 0.1, 0.5, 2.0];
      for (let ri = 0; ri < 4; ri++) for (let ci = 0; ci < 4; ci++) {
        const well = ROWS[ri] + String(ci + 1).padStart(2, '0');
        const cA = dA[ri], cB = dB[ci], r = rng(8001 + ri * 40 + ci * 7);
        const eA = cA > 0 ? 0.55 / (1 + 0.5 / cA) : 0;
        const eB = cB > 0 ? 0.50 / (1 + 0.5 / cB) : 0;
        const synBonus = (cA > 0 && cB > 0) ? 0.22 : 0;
        const eff = Math.min(0.95, eA + eB - eA * eB + synBonus);
        const cellsN = Math.max(5, Math.round(30 * (1 - eff * 0.78)));
        const dna = new Float32Array(W * W), cc3 = new Float32Array(W * W);
        const cells = placeCells(cellsN, 8.2, r);
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3400, 3.2);
          addBlob(cc3, W, c.x, c.y, c.rad * 1.1, c.rad * 1.1, 350 + 4200 * eff, 2.6);
        }
        entries.push({ path: `Demo_Synergy/r0${ri + 1}c0${ci + 1}f01p01-ch1sk1.tiff`, data: PP.tiff.encode16(finish(dna, W, 220, 35, r), W, W) });
        entries.push({ path: `Demo_Synergy/r0${ri + 1}c0${ci + 1}f01p01-ch2sk1.tiff`, data: PP.tiff.encode16(finish(cc3, W, 210, 32, r), W, W) });
        plateMap[well] = { role: (cA === 0 && cB === 0) ? 'neg' : 'sample', compound: 'PARPi', conc: cA, compound2: 'ATRi', conc2: cB };
      }
      return { id, title: 'Drug Combination Grid — Bliss/HSA (16w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst 33342', ch2: 'Cleaved-Casp3' }, goal: 'Are PARPi and ATRi synergistic (Bliss & HSA) on apoptosis intensity AND cell killing?' };
    }

    // 7. MITOCHONDRIAL NETWORK & MITOPHAGY (12w, no cell-body stain)
    if (id === 'mito') {
      const arms = [
        { role: 'neg', compound: 'DMSO (Normal)', steps: 26, pot: 2800, mitoLyso: 0.08 },
        { role: 'sample', compound: 'CCCP (Uncoupler)', steps: 7, pot: 1050, mitoLyso: 0.15 },
        { role: 'pos', compound: 'Oligo+Anti (Mitophagy)', steps: 9, pot: 1550, mitoLyso: 0.72 },
        { role: 'sample', compound: 'M1 (Fusion)', steps: 42, pot: 3300, mitoLyso: 0.06 }
      ];
      for (let i = 0; i < 12; i++) {
        const ri = Math.floor(i / 3), ci = (i % 3) + 1;
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        const a = arms[ri], r = rng(9001 + i * 37);
        const dna = new Float32Array(W * W), mito = new Float32Array(W * W), lyso = new Float32Array(W * W);
        const cells = placeCells(12, 8.2, r);
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3400, 3.2);
          const nFil = a.steps < 12 ? 9 : 4;
          for (let f = 0; f < nFil; f++) {
            const ang = r() * Math.PI * 2;
            const fx = c.x + Math.cos(ang) * (c.rad + 4), fy = c.y + Math.sin(ang) * (c.rad + 4);
            addFilament(mito, W, fx, fy, a.steps, ang + 0.3, a.pot, r);
            if (r() < a.mitoLyso) addBlob(lyso, W, fx + Math.cos(ang) * 3, fy + Math.sin(ang) * 3, 2.0, 2.0, 4200, 2.2);
          }
          // Random non-mitochondrial lysosomes
          for (let k = 0; k < 2; k++) {
            const ang = r() * Math.PI * 2;
            addBlob(lyso, W, c.x + Math.cos(ang) * (c.rad + 14), c.y + Math.sin(ang) * (c.rad + 14), 1.8, 1.8, 3600, 2.2);
          }
        }
        [finish(dna, W, 220, 35, r), finish(mito, W, 200, 34, r), finish(lyso, W, 190, 30, r)].forEach((im, k) => {
          entries.push({ path: `Demo_Mito/r0${ri + 1}c0${ci}f01p01-ch${k + 1}sk1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[well] = { role: a.role, compound: a.compound, conc: a.role === 'neg' ? null : 10 };
        await stepProg(i, 12);
      }
      return { id, title: 'Mitochondrial Network & Mitophagy (12w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst 33342', ch2: 'Mito-TMRE', ch3: 'LAMP1-Lyso' }, goal: 'Measure mitochondrial network fragmentation, membrane potential, AND mitophagy enrichment.' };
    }

    // 8. CELL PAINTING MECHANISM MATCHING (12w: 3 reference MoAs + 3 blinded unknowns)
    if (id === 'painting') {
      const wells = [
        { role: 'neg', compound: 'DMSO', moa: '', area: 8.5, ch2: 500, ch3: 1400, foci: 0.4, n: 26 },
        { role: 'neg', compound: 'DMSO', moa: '', area: 8.5, ch2: 520, ch3: 1380, foci: 0.4, n: 27 },
        { role: 'neg', compound: 'DMSO', moa: '', area: 8.6, ch2: 490, ch3: 1420, foci: 0.4, n: 26 },
        { role: 'pos', compound: 'Etoposide', moa: 'DNA Damage', area: 9.8, ch2: 3400, ch3: 1500, foci: 6.5, n: 22 },
        { role: 'pos', compound: 'Camptothecin', moa: 'DNA Damage', area: 9.6, ch2: 3200, ch3: 1480, foci: 6.0, n: 23 },
        { role: 'pos', compound: 'Paclitaxel', moa: 'Microtubule', area: 7.4, ch2: 650, ch3: 4400, foci: 0.5, n: 18 },
        { role: 'pos', compound: 'Vinblastine', moa: 'Microtubule', area: 7.5, ch2: 680, ch3: 4200, foci: 0.5, n: 19 },
        { role: 'pos', compound: 'Bortezomib', moa: 'Proteasome', area: 6.8, ch2: 2100, ch3: 700, foci: 1.5, n: 12 },
        { role: 'pos', compound: 'MG132', moa: 'Proteasome', area: 6.9, ch2: 2050, ch3: 750, foci: 1.4, n: 13 },
        { role: 'sample', compound: 'Unknown-X1', moa: 'unknown', area: 9.7, ch2: 3300, ch3: 1490, foci: 6.2, n: 22 },
        { role: 'sample', compound: 'Unknown-X2', moa: 'unknown', area: 7.4, ch2: 660, ch3: 4300, foci: 0.5, n: 18 },
        { role: 'sample', compound: 'Unknown-X3', moa: 'unknown', area: 6.8, ch2: 2080, ch3: 720, foci: 1.5, n: 12 }
      ];
      for (let i = 0; i < wells.length; i++) {
        const w = wells[i], ri = Math.floor(i / 4), ci = (i % 4) + 1;
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        const r = rng(10001 + i * 29);
        const dna = new Float32Array(W * W), er = new Float32Array(W * W), act = new Float32Array(W * W);
        const cells = placeCells(w.n, w.area, r);
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3500, 3.2);
          addBlob(er, W, c.x, c.y, c.rad * 1.15, c.rad * 1.15, w.ch2, 2.5);
          addBlob(act, W, c.x, c.y, c.rad * 1.65, c.rad * 1.65, w.ch3, 2.2);
          for (let k = 0; k < Math.round(w.foci); k++) {
            const ang = r() * Math.PI * 2;
            addBlob(er, W, c.x + Math.cos(ang) * c.rad * 0.5, c.y + Math.sin(ang) * c.rad * 0.5, 1.4, 1.4, 4200, 2.4);
          }
        }
        [finish(dna, W, 220, 35, r), finish(er, W, 200, 32, r), finish(act, W, 200, 32, r)].forEach((im, k) => {
          entries.push({ path: `Demo_CellPaint/r0${ri + 1}c0${ci}f01p01-ch${k + 1}sk1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[well] = { role: w.role, compound: w.compound, conc: w.role === 'neg' ? null : 1, moa: w.moa };
        await stepProg(i, wells.length);
      }
      return { id, title: 'Cell Painting MoA Matching (12w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Hoechst', ch2: 'ER-ConA', ch3: 'Actin-Phalloidin' }, goal: 'Match blinded Cell Painting compounds to reference mechanisms of action (MoA).' };
    }

    // 9. ADC INTERNALIZATION KINETICS & LYSOSOMAL DELIVERY (12w × 4 timepoints)
    if (id === 'adc') {
      const arms = [
        { role: 'neg', compound: 'Isotype IgG', conc: null, kRate: 0.05, maxIn: 0.14, lyso: 0.08 },
        { role: 'sample', compound: 'ADC-Slow', conc: 1, kRate: 0.45, maxIn: 0.62, lyso: 0.44 },
        { role: 'pos', compound: 'ADC-Fast', conc: 10, kRate: 0.95, maxIn: 0.84, lyso: 0.68 }
      ];
      for (let i = 0; i < 12; i++) {
        const ri = Math.floor(i / 4), ci = (i % 4) + 1;
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        const a = arms[ri], r = rng(11001 + i * 23);
        const cells = placeCells(18, 8.2, r);
        for (let t = 1; t <= 4; t++) {
          const frac = 0.12 + (a.maxIn - 0.12) * (1 - Math.exp(-a.kRate * (t - 1)));
          const dna = new Float32Array(W * W), adc = new Float32Array(W * W), lyso = new Float32Array(W * W);
          for (const c of cells) {
            addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3400, 3.2);
            // Remaining surface ring vs internalized puncta
            addRing(adc, W, c.x, c.y, c.rad * 1.4, 1.4, 2400 * (1 - frac));
            const nIn = Math.round(1 + frac * 7);
            for (let k = 0; k < nIn; k++) {
              const ang = (k / Math.max(1, nIn)) * Math.PI * 2 + t * 0.4;
              const px = c.x + Math.cos(ang) * c.rad * 0.65, py = c.y + Math.sin(ang) * c.rad * 0.65;
              addBlob(adc, W, px, py, 1.7, 1.7, 3600 * frac + 600, 2.2);
              if (k / Math.max(1, nIn) < a.lyso * frac * 1.3) addBlob(lyso, W, px, py, 2.1, 2.1, 3800, 2.1);
            }
          }
          [finish(dna, W, 220, 35, r), finish(adc, W, 200, 34, r), finish(lyso, W, 190, 32, r)].forEach((im, k) => {
            entries.push({ path: `Demo_ADC/r0${ri + 1}c0${ci}f01p01-ch${k + 1}sk${t}.tiff`, data: PP.tiff.encode16(im, W, W) });
          });
        }
        plateMap[well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, 12);
      }
      return { id, title: 'ADC Uptake Kinetics & Lysosomes (12w × 4T)', entries, truth, plateMap, concUnit: 'nM', channelNames: { ch1: 'Hoechst 33342', ch2: 'ADC-AF488', ch3: 'LAMP1-AF647' }, goal: 'Quantify ADC internalization uptake half-time AND lysosomal colocalization over time.' };
    }

    // 11. NEURITE OUTGROWTH, SHOLL BRANCHING & SYNAPTIC PUNCTA (8w)
    if (id === 'neurite') {
      const arms = [
        { well: 'A01', role: 'neg', compound: 'Vehicle', conc: null, branches: 3, steps: 22, syn: 4 },
        { well: 'A02', role: 'neg', compound: 'Vehicle', conc: null, branches: 3, steps: 20, syn: 4 },
        { well: 'A03', role: 'neg', compound: 'Vehicle', conc: null, branches: 3, steps: 21, syn: 3 },
        { well: 'A04', role: 'sample', compound: 'Rotenone (Neurotox)', conc: 1, branches: 1, steps: 8, syn: 1 },
        { well: 'B01', role: 'sample', compound: 'Rotenone (Neurotox)', conc: 5, branches: 1, steps: 6, syn: 1 },
        { well: 'B02', role: 'pos', compound: 'BDNF (Neurotrophin)', conc: 50, branches: 6, steps: 42, syn: 12 },
        { well: 'B03', role: 'pos', compound: 'BDNF (Neurotrophin)', conc: 50, branches: 6, steps: 44, syn: 11 },
        { well: 'B04', role: 'pos', compound: 'BDNF (Neurotrophin)', conc: 50, branches: 5, steps: 40, syn: 10 }
      ];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(13001 + i * 29);
        const dna = new Float32Array(W * W), tuj = new Float32Array(W * W), syn = new Float32Array(W * W);
        const cells = placeCells(7, 8.8, r);
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3500, 3.2);
          addBlob(tuj, W, c.x, c.y, c.rad * 1.15, c.rad * 1.15, 2200, 2.5);
          for (let b = 0; b < a.branches; b++) {
            const ang = (b / Math.max(1, a.branches)) * Math.PI * 2 + r() * 0.6;
            const sx = c.x + Math.cos(ang) * (c.rad + 1), sy = c.y + Math.sin(ang) * (c.rad + 1);
            addFilament(tuj, W, sx, sy, a.steps, ang, 2600, r);
            for (let k = 0; k < Math.ceil(a.syn / Math.max(1, a.branches)); k++) {
              const frac = 0.25 + (k + 0.5) * (0.65 / Math.max(1, Math.ceil(a.syn / Math.max(1, a.branches))));
              const px = sx + Math.cos(ang) * a.steps * 1.05 * frac;
              const py = sy + Math.sin(ang) * a.steps * 1.05 * frac;
              if (px > 6 && py > 6 && px < W - 7 && py < W - 7) addBlob(syn, W, px, py, 1.3, 1.3, 4600, 2.2);
            }
          }
        }
        const rr = String(Math.floor(i / 4) + 1).padStart(2, '0'), cc = String((i % 4) + 1).padStart(2, '0');
        [finish(dna, W, 220, 32, r), finish(tuj, W, 200, 34, r), finish(syn, W, 190, 30, r)].forEach((im, k) => {
          entries.push({ path: `Demo_Neurite/r${rr}c${cc}f01p01-ch${k + 1}sk1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, arms.length);
      }
      return { id, title: 'Neurite Outgrowth & Sholl (8w)', entries, truth, plateMap, concUnit: 'ng/mL', channelNames: { ch1: 'Hoechst 33342', ch2: 'Tuj1-Neurite', ch3: 'Synapsin-1' }, goal: 'Trace neurite outgrowth length, Sholl branching complexity, AND synaptic puncta density along neurites.' };
    }

    // 12. MULTIPLEXED TISSUE SPATIAL BIOLOGY — TUMOR / IMMUNE / STROMA (8w)
    if (id === 'spatial') {
      const arms = [
        { well: 'A01', role: 'neg', compound: 'Immune-Excluded', conc: null, infiltrate: false },
        { well: 'A02', role: 'neg', compound: 'Immune-Excluded', conc: null, infiltrate: false },
        { well: 'A03', role: 'neg', compound: 'Immune-Excluded', conc: null, infiltrate: false },
        { well: 'A04', role: 'sample', compound: 'Anti-PD1 (Partial)', conc: 1, infiltrate: true, mix: 0.55 },
        { well: 'B01', role: 'sample', compound: 'Anti-PD1 (Partial)', conc: 3, infiltrate: true, mix: 0.7 },
        { well: 'B02', role: 'pos', compound: 'Bispecific-TCE', conc: 10, infiltrate: true, mix: 0.95 },
        { well: 'B03', role: 'pos', compound: 'Bispecific-TCE', conc: 10, infiltrate: true, mix: 0.95 },
        { well: 'B04', role: 'pos', compound: 'Bispecific-TCE', conc: 10, infiltrate: true, mix: 0.95 }
      ];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(14001 + i * 31);
        const dapi = new Float32Array(W * W), panck = new Float32Array(W * W), cd8 = new Float32Array(W * W);
        const cells = [];
        const addTyped = (n, xMin, xMax, yMin, yMax, type) => {
          for (let k = 0; k < n; k++) {
            for (let t = 0; t < 24; t++) {
              const cx = xMin + r() * (xMax - xMin), cy = yMin + r() * (yMax - yMin);
              if (cells.every((c) => Math.hypot(c.x - cx, c.y - cy) > 13.5)) { cells.push({ x: cx, y: cy, rad: 6.2, type }); break; }
            }
          }
        };
        // Tumor core in left/center region; Immune cells either excluded to right border or infiltrating tumor nest
        addTyped(14, 24, 96, 26, 166, 'Tumor');
        if (a.infiltrate) {
          const nIn = Math.round(11 * (a.mix || 0.8));
          addTyped(nIn, 26, 108, 26, 166, 'Immune');
          addTyped(11 - nIn, 126, 174, 26, 166, 'Immune');
        } else {
          addTyped(11, 134, 176, 24, 168, 'Immune');
        }
        addTyped(9, 20, 174, 20, 174, 'Stroma');
        for (const c of cells) {
          addBlob(dapi, W, c.x, c.y, c.rad, c.rad, 3400, 3.2);
          addBlob(panck, W, c.x, c.y, c.rad * 1.15, c.rad * 1.15, c.type === 'Tumor' ? 4200 : 280, 2.6);
          addBlob(cd8, W, c.x, c.y, c.rad * 1.05, c.rad * 1.05, c.type === 'Immune' ? 4600 : 240, 2.6);
        }
        const rr = String(Math.floor(i / 4) + 1).padStart(2, '0'), cc = String((i % 4) + 1).padStart(2, '0');
        [finish(dapi, W, 220, 32, r), finish(panck, W, 200, 30, r), finish(cd8, W, 200, 30, r)].forEach((im, k) => {
          entries.push({ path: `Demo_Spatial/r${rr}c${cc}f01p01-ch${k + 1}sk1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, arms.length);
      }
      return { id, title: 'Multiplexed Tissue Spatial Biology (8w)', entries, truth, plateMap, concUnit: 'nM', channelNames: { ch1: 'DAPI', ch2: 'PanCK-Tumor', ch3: 'CD8-Immune' }, goal: 'Analyze multiplexed spatial tissue microenvironment: Ripley clustering and CD8 immune-to-tumor infiltration distance.' };
    }

    // 13. SUPER-RESOLUTION FRC RESOLUTION QC, CHROMATIC SHIFT & DBSCAN NANOCLUSTERS (6w)
    if (id === 'superres') {
      const arms = [
        { well: 'A01', role: 'neg', compound: 'Widefield (Blurred)', conc: null, blur: 1.9, clusters: 2, shiftX: 1.4, shiftY: -0.9 },
        { well: 'A02', role: 'neg', compound: 'Widefield (Blurred)', conc: null, blur: 2.0, clusters: 2, shiftX: 1.4, shiftY: -0.9 },
        { well: 'A03', role: 'neg', compound: 'Widefield (Blurred)', conc: null, blur: 1.8, clusters: 3, shiftX: 1.3, shiftY: -0.8 },
        { well: 'B01', role: 'pos', compound: 'SIM / STORM Sharp', conc: 1, blur: 0.0, clusters: 9, shiftX: 1.4, shiftY: -0.9 },
        { well: 'B02', role: 'pos', compound: 'SIM / STORM Sharp', conc: 1, blur: 0.0, clusters: 10, shiftX: 1.4, shiftY: -0.9 },
        { well: 'B03', role: 'pos', compound: 'SIM / STORM Sharp', conc: 1, blur: 0.0, clusters: 11, shiftX: 1.4, shiftY: -0.9 }
      ];
      const omeDesc = '<OME><Image><Pixels SizeC="1" SizeZ="1" SizeT="1" DimensionOrder="XYZCT" PhysicalSizeX="0.065" PhysicalSizeXUnit="µm"/></Image></OME>';
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(15001 + i * 37);
        const ref = new Float32Array(W * W), sr = new Float32Array(W * W);
        const cells = placeCells(12, 8.0, r);
        for (const c of cells) {
          addBlob(ref, W, c.x, c.y, c.rad, c.rad, 3400, 3.2);
          // Slight chromatic shift in second channel for Optics self-critique A/B registration
          addBlob(sr, W, c.x + a.shiftX, c.y + a.shiftY, c.rad * 0.9, c.rad * 0.9, 650, 2.8);
        }
        // Place tight DBSCAN nanoclusters of localization puncta
        for (let cl = 0; cl < a.clusters; cl++) {
          const cx = 24 + r() * (W - 48), cy = 24 + r() * (W - 48);
          for (let k = 0; k < 5; k++) {
            const px = cx + (r() - 0.5) * 6.5, py = cy + (r() - 0.5) * 6.5;
            addBlob(sr, W, px, py, 1.0, 1.0, 5600 + r() * 800, 2.4);
          }
        }
        const rr = String(Math.floor(i / 3) + 1).padStart(2, '0'), cc = String((i % 3) + 1).padStart(2, '0');
        entries.push({ path: `Demo_SuperRes/r${rr}c${cc}f01p01-ch1sk1.tiff`, data: PP.tiff.encode16(finish(ref, W, 200, 28, r, 0, a.blur * 0.3), W, W, omeDesc) });
        entries.push({ path: `Demo_SuperRes/r${rr}c${cc}f01p01-ch2sk1.tiff`, data: PP.tiff.encode16(finish(sr, W, 180, 24, r, 0, a.blur), W, W, omeDesc) });
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, arms.length);
      }
      return { id, title: 'Super-Res FRC QC & DBSCAN (6w)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'DAPI-Ref', ch2: 'STORM-Puncta' }, goal: 'Compute super-resolution Fourier Ring Correlation (FRC) resolution QC, chromatic shift alignment, AND DBSCAN nanoclustering.' };
    }

    // 14. FUNCTIONAL MICROSCOPY — FRAP RECOVERY & Ca2+ OSCILLATION SPIKES (6w × 10T)
    if (id === 'functional') {
      const arms = [
        { well: 'A01', role: 'neg', compound: 'FRAP-Immobilized', mode: 'frap', mobile: 0.18, k: 0.25 },
        { well: 'A02', role: 'neg', compound: 'FRAP-Immobilized', mode: 'frap', mobile: 0.22, k: 0.22 },
        { well: 'A03', role: 'neg', compound: 'FRAP-Immobilized', mode: 'frap', mobile: 0.20, k: 0.24 },
        { well: 'B01', role: 'pos', compound: 'FRAP-Mobile', mode: 'frap', mobile: 0.86, k: 0.55 },
        { well: 'B02', role: 'sample', compound: 'Ca2+ Bursting-A', mode: 'ca2', peaks: [2, 5, 8] },
        { well: 'B03', role: 'pos', compound: 'Ca2+ Bursting-B', mode: 'ca2', peaks: [1, 4, 6, 8] }
      ];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(16001 + i * 23);
        const cells = placeCells(12, 8.2, r);
        for (let t = 0; t < 10; t++) {
          const dna = new Float32Array(W * W), sig = new Float32Array(W * W);
          let amp = 3200;
          if (a.mode === 'frap') {
            amp = t === 0 ? 4800 : 4800 * (0.14 + a.mobile * (1 - 0.14) * (1 - Math.exp(-a.k * (t - 1))));
          } else {
            const isSpike = a.peaks.includes(t);
            amp = isSpike ? 5200 : 1250;
          }
          for (const c of cells) {
            addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3400, 3.2);
            addBlob(sig, W, c.x, c.y, c.rad * 1.25, c.rad * 1.25, amp, 2.4);
          }
          const rr = String(Math.floor(i / 3) + 1).padStart(2, '0'), cc = String((i % 3) + 1).padStart(2, '0');
          entries.push({ path: `Demo_Functional/r${rr}c${cc}f01p01-ch1sk${t + 1}.tiff`, data: PP.tiff.encode16(finish(dna, W, 200, 30, r), W, W) });
          entries.push({ path: `Demo_Functional/r${rr}c${cc}f01p01-ch2sk${t + 1}.tiff`, data: PP.tiff.encode16(finish(sig, W, 190, 28, r), W, W) });
        }
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.role === 'neg' ? null : 1 };
        await stepProg(i, arms.length);
      }
      return { id, title: 'Functional FRAP & Ca²⁺ Oscillations (6w × 10T)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'H2B-Ref', ch2: 'GCaMP-FRAP' }, goal: 'Quantify FRAP recovery mobile fraction and Ca2+ calcium oscillation spike kinetics across time.' };
    }

    // 15. BRIGHTFIELD SCRATCH / WOUND-HEALING MIGRATION & CONFLUENCY (6w × 5T)
    if (id === 'wound') {
      const arms = [
        { well: 'A01', role: 'neg', compound: 'Vehicle (Fast Close)', conc: null, closeRate: 13.5 },
        { well: 'A02', role: 'neg', compound: 'Vehicle (Fast Close)', conc: null, closeRate: 13.0 },
        { well: 'A03', role: 'neg', compound: 'Vehicle (Fast Close)', conc: null, closeRate: 14.0 },
        { well: 'B01', role: 'sample', compound: 'ROCKi (Partial)', conc: 1, closeRate: 7.0 },
        { well: 'B02', role: 'pos', compound: 'Cytochalasin-D', conc: 5, closeRate: 1.5 },
        { well: 'B03', role: 'pos', compound: 'Cytochalasin-D', conc: 5, closeRate: 1.2 }
      ];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(17001 + i * 29);
        for (let t = 0; t < 5; t++) {
          const bf = new Float32Array(W * W).fill(36000);
          const halfGap = Math.max(4, 52 - t * a.closeRate);
          // Populate high-texture confluent cell monolayer outside the central vertical scratch
          for (let y = 4; y < W - 4; y += 7) {
            for (let x = 4; x < W - 4; x += 7) {
              if (Math.abs(x - W / 2) < halfGap) continue;
              const jx = x + (r() - 0.5) * 3, jy = y + (r() - 0.5) * 3;
              addRing(bf, W, jx, jy, 3.2, 1.1, -13500);
              addBlob(bf, W, jx, jy, 2.2, 2.2, 4200, 2.0);
            }
          }
          const rr = String(Math.floor(i / 3) + 1).padStart(2, '0'), cc = String((i % 3) + 1).padStart(2, '0');
          entries.push({ path: `Demo_Wound/r${rr}c${cc}f01p01-ch1sk${t + 1}.tiff`, data: PP.tiff.encode16(finish(bf, W, 0, 180, r), W, W) });
        }
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, arms.length);
      }
      return { id, title: 'Brightfield Scratch Wound-Healing (6w × 5T)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'Brightfield' }, goal: 'Measure brightfield scratch wound-healing closure, migration velocity, and label-free confluency over time.' };
    }

    // 16. SENSITIZED FRET & RATIOMETRIC KINASE BIOSENSOR (8w)
    if (id === 'fret') {
      const arms = [
        { well: 'A01', role: 'neg', compound: 'Basal (Low FRET)', conc: null, eff: 0.08 },
        { well: 'A02', role: 'neg', compound: 'Basal (Low FRET)', conc: null, eff: 0.09 },
        { well: 'A03', role: 'neg', compound: 'Basal (Low FRET)', conc: null, eff: 0.07 },
        { well: 'A04', role: 'sample', compound: 'EGF-Stim', conc: 1, eff: 0.24 },
        { well: 'B01', role: 'sample', compound: 'EGF-Stim', conc: 10, eff: 0.42 },
        { well: 'B02', role: 'pos', compound: 'Active-Kinase', conc: 50, eff: 0.58 },
        { well: 'B03', role: 'pos', compound: 'Active-Kinase', conc: 50, eff: 0.61 },
        { well: 'B04', role: 'pos', compound: 'Active-Kinase', conc: 50, eff: 0.59 }
      ];
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i], r = rng(18001 + i * 31);
        const dna = new Float32Array(W * W), donor = new Float32Array(W * W), acc = new Float32Array(W * W), fretCh = new Float32Array(W * W);
        const cells = placeCells(15, 8.2, r);
        for (const c of cells) {
          addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3500, 3.2);
          const dSig = 3200 * (1 - 0.35 * a.eff);
          const aSig = 2600;
          // Sensitized FRET includes true energy transfer + 25% donor bleed + 8% acceptor cross-excitation
          const fSig = dSig * (a.eff / Math.max(0.15, 1 - a.eff)) + 0.25 * dSig + 0.08 * aSig;
          addBlob(donor, W, c.x, c.y, c.rad * 1.4, c.rad * 1.4, dSig, 2.3);
          addBlob(acc, W, c.x, c.y, c.rad * 1.4, c.rad * 1.4, aSig, 2.3);
          addBlob(fretCh, W, c.x, c.y, c.rad * 1.4, c.rad * 1.4, fSig, 2.3);
        }
        const rr = String(Math.floor(i / 4) + 1).padStart(2, '0'), cc = String((i % 4) + 1).padStart(2, '0');
        [finish(dna, W, 200, 30, r), finish(donor, W, 190, 28, r), finish(acc, W, 190, 28, r), finish(fretCh, W, 190, 28, r)].forEach((im, k) => {
          entries.push({ path: `Demo_FRET/r${rr}c${cc}f01p01-ch${k + 1}sk1.tiff`, data: PP.tiff.encode16(im, W, W) });
        });
        plateMap[a.well] = { role: a.role, compound: a.compound, conc: a.conc };
        await stepProg(i, arms.length);
      }
      return { id, title: 'Sensitized FRET Kinase Biosensor (8w)', entries, truth, plateMap, concUnit: 'ng/mL', channelNames: { ch1: 'Hoechst 33342', ch2: 'CFP-Donor', ch3: 'YFP-Acceptor', ch4: 'FRET-Sensitized' }, goal: 'Quantify sensitized FRET efficiency and ratiometric Acceptor/Donor biosensor activation across treatments.' };
    }

    // 10. LIVE-CELL FATE TIME-LAPSE: DIVISIONS & DEATHS (9w × 5 frames)
    const arms = [
      { role: 'neg', compound: 'Vehicle', divProb: 0.14, deathProb: 0.02 },
      { role: 'sample', compound: 'Cytostatic-B', divProb: 0.03, deathProb: 0.07 },
      { role: 'pos', compound: 'Cytotoxic-C', divProb: 0.01, deathProb: 0.22 }
    ];
    for (let i = 0; i < 9; i++) {
      const ri = Math.floor(i / 3), ci = (i % 3) + 1;
      const well = ROWS[ri] + String(ci).padStart(2, '0');
      const a = arms[ri], r = rng(12001 + i * 31);
      let cells = placeCells(18, 7.6, r);
      for (let t = 1; t <= 5; t++) {
        const dna = new Float32Array(W * W);
        for (const c of cells) addBlob(dna, W, c.x, c.y, c.rad, c.rad, 3500, 3.2);
        entries.push({ path: `Demo_LiveFate/r0${ri + 1}c0${ci}f01p01-ch1sk${t}.tiff`, data: PP.tiff.encode16(finish(dna, W, 220, 36, r), W, W) });
        // Evolve cells for next frame: drift + divisions + deaths
        const next = [];
        for (const c of cells) {
          if (r() < a.deathProb) continue; // cell dies & disappears
          const nx = Math.max(18, Math.min(W - 18, c.x + (r() - 0.5) * 4.5));
          const ny = Math.max(18, Math.min(W - 18, c.y + (r() - 0.5) * 4.5));
          next.push({ x: nx, y: ny, rad: c.rad });
          if (r() < a.divProb && next.length < 44) {
            const ang = r() * Math.PI * 2;
            const dx = Math.max(18, Math.min(W - 18, nx + Math.cos(ang) * 14));
            const dy = Math.max(18, Math.min(W - 18, ny + Math.sin(ang) * 14));
            if (next.every((o) => Math.hypot(o.x - dx, o.y - dy) > 11)) next.push({ x: dx, y: dy, rad: c.rad });
          }
        }
        cells = next;
      }
      plateMap[well] = { role: a.role, compound: a.compound, conc: a.role === 'neg' ? null : 5 };
      await stepProg(i, 9);
    }
    return { id: 'fate', title: '4D Live-Cell Lineage & Fate (9w × 5T)', entries, truth, plateMap, concUnit: 'µM', channelNames: { ch1: 'H2B-mCherry' }, goal: 'Track 4D live-cell lineages, divisions, migration speed, and cell deaths over time.' };
  }

  PP.demo = { CATALOG, dataset, rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
