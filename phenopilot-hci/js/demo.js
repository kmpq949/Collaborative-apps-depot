/* PhenoPilot HCI — Multi-Assay Realistic 16-bit TIFF Benchmark Demo Suite
 * Generates three complete plates entirely in browser memory (zero external downloads):
 *   1. ddr  — DNA Damage & γH2AX Foci Screen (60 wells, selective hit + toxic confounder + inactive + blur + vignetting)
 *   2. nfkb — NF-κB / p65 Nuclear Translocation Assay (24 wells, dose-dependent Nuc:Cyto shuttling)
 *   3. adc  — ADC Internalization & LAMP1 Colocalization (16 wells, puncta + cross-channel overlap)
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

  function addBlob(arr, w, cx, cy, rx, ry, amp, sharpness) {
    const x0 = Math.max(0, Math.floor(cx - rx * 1.5)), x1 = Math.min(w - 1, Math.ceil(cx + rx * 1.5));
    const y0 = Math.max(0, Math.floor(cy - ry * 1.5)), y1 = Math.min(w - 1, Math.ceil(cy + ry * 1.5));
    const sh = sharpness || 2.8;
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const d2 = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (d2 < 2.2) arr[row + x] += amp / (1 + Math.pow(d2, sh));
      }
    }
  }

  function finishChannel(arr, w, bgLevel, noiseStd, r, vigStrength, blurSigma) {
    let src = arr;
    if (blurSigma > 0.3 && PP.vision) src = PP.vision.gaussian(arr, w, w, blurSigma);
    const out = new Float32Array(w * w);
    const half = w / 2;
    for (let y = 0; y < w; y++) {
      const dy = (y - half) / half;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const dx = (x - half) / half;
        const vig = 1 - vigStrength * (dx * dx + dy * dy) * 0.5;
        const val = src[row + x] * vig + bgLevel + gauss(r) * noiseStd;
        out[row + x] = val < 0 ? 0 : val > 65535 ? 65535 : val;
      }
    }
    return out;
  }

  function renderField(opt, seed) {
    const r = rng(seed);
    const dna = new Float32Array(W * W);
    const tgt = new Float32Array(W * W);
    const body = new Float32Array(W * W);
    const cells = [];
    const targetN = Math.max(4, Math.round(opt.cells));

    for (let i = 0; i < targetN; i++) {
      let cx = 0, cy = 0, ok = false;
      const rad = opt.condense ? 6.2 + r() * 1.4 : 8.2 + r() * 1.8;
      for (let tries = 0; tries < 28; tries++) {
        cx = 16 + r() * (W - 32);
        cy = 16 + r() * (W - 32);
        if (cells.every((c) => Math.hypot(c.x - cx, c.y - cy) > c.rad + rad + 1.5)) { ok = true; break; }
      }
      if (!ok) continue;
      cells.push({ x: cx, y: cy, rad });
    }

    let totalFoci = 0;
    for (const c of cells) {
      const rx = c.rad * (0.9 + r() * 0.2), ry = c.rad * (0.9 + r() * 0.2);
      addBlob(dna, W, c.x, c.y, rx, ry, opt.condense ? 4800 : 3400, 3.4);
      addBlob(body, W, c.x, c.y, rx * 1.7, ry * 1.7, 1300, 2.2);

      if (opt.mode === 'translocation') {
        const nucAmp = 500 + 3600 * opt.nucFrac;
        const cytoAmp = 2600 * (1 - opt.nucFrac * 0.75) + 350;
        addBlob(tgt, W, c.x, c.y, rx * 1.65, ry * 1.65, cytoAmp, 2.2);
        addBlob(tgt, W, c.x, c.y, rx * 0.95, ry * 0.95, Math.max(0, nucAmp - cytoAmp), 3.0);
      } else if (opt.mode === 'adc') {
        const nPuncta = Math.max(0, Math.round(opt.foci + gauss(r) * 0.8));
        totalFoci += nPuncta;
        for (let k = 0; k < nPuncta; k++) {
          const ang = r() * Math.PI * 2, dist = c.rad * (0.85 + r() * 0.55);
          const fx = c.x + Math.cos(ang) * dist, fy = c.y + Math.sin(ang) * dist;
          addBlob(tgt, W, fx, fy, 1.9, 1.9, 4400 + r() * 1400, 2.2);
          if (r() < opt.colocProb) addBlob(body, W, fx, fy, 2.2, 2.2, 4200 + r() * 1200, 2.1);
        }
      } else {
        const nFoci = Math.max(0, Math.round(opt.foci + gauss(r) * 0.8));
        addBlob(tgt, W, c.x, c.y, rx * 0.95, ry * 0.95, 240 + nFoci * 60, 2.5);
        const placed = [];
        for (let k = 0; k < nFoci; k++) {
          let fx = c.x, fy = c.y, ok = false;
          for (let tries = 0; tries < 24; tries++) {
            const ang = r() * Math.PI * 2, dist = Math.sqrt(r()) * c.rad * 0.72;
            fx = c.x + Math.cos(ang) * dist; fy = c.y + Math.sin(ang) * dist;
            if (placed.every((p) => Math.hypot(p[0] - fx, p[1] - fy) >= 3.2)) { ok = true; break; }
          }
          if (!ok) continue;
          placed.push([fx, fy]);
          addBlob(tgt, W, fx, fy, 1.3, 1.3, 5200 + r() * 1400, 2.4);
        }
        totalFoci += placed.length;
      }
    }

    const blur = opt.blur || 0, vig = opt.vig || 0;
    return {
      images: [
        finishChannel(dna, W, 240, 42, r, vig, blur),
        finishChannel(tgt, W, 220, 38, r, vig * 0.85, blur),
        finishChannel(body, W, 210, 40, r, vig * 0.75, blur)
      ],
      truth: { cells: cells.length, foci: cells.length ? totalFoci / cells.length : 0 }
    };
  }

  function designDDR() {
    const wells = [];
    const doses = [0.003, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0];
    const ec50 = 0.25;
    for (let ri = 1; ri <= 6; ri++) {
      for (let ci = 2; ci <= 11; ci++) {
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        let role = 'sample', compound = '', conc = null, foci = 0.6, cells = 28, condense = false;
        if (ci === 2) {
          role = 'neg'; compound = 'DMSO'; foci = 0.5; cells = 29;
        } else if (ci === 11) {
          role = 'pos'; compound = 'Etoposide'; conc = 10; foci = 7.4; cells = 24;
        } else {
          conc = doses[ci - 3];
          if (ri === 1 || ri === 2) {
            compound = 'PP-104 (Active)';
            foci = 0.6 + 6.9 / (1 + Math.pow(ec50 / conc, 1.35));
            cells = Math.max(20, 29 - (conc > 3 ? 4 : 0));
          } else if (ri === 3 || ri === 4) {
            compound = 'PP-208 (Inactive)';
            foci = 0.6 + ((ci - 3) % 2) * 0.2;
            cells = 28;
          } else if (ri === 5) {
            compound = 'Stauro-X (Toxic)';
            foci = conc >= 1 ? 5.6 : 0.7;
            cells = conc >= 1 ? 9 : 27;
            condense = conc >= 1;
          } else {
            compound = 'PP-319 (Weak)';
            foci = 0.6 + 3.0 / (1 + Math.pow(1.4 / conc, 1.1));
            cells = 27;
          }
        }
        wells.push({ r: ri + 1, c: ci, well, role, compound, conc, foci, cells, condense, blur: well === 'F06' ? 4.8 : 0, vig: 0.24, mode: 'ddr' });
      }
    }
    return { wells, ec50 };
  }

  function designNFkB() {
    const wells = [];
    const doses = [0.001, 0.005, 0.02, 0.1, 0.5, 2.5];
    const ec50 = 0.06;
    for (let ri = 0; ri < 4; ri++) {
      for (let ci = 1; ci <= 6; ci++) {
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        let role = 'sample', compound = 'TNFα', conc = doses[ci - 1];
        let nucFrac = 0.12 + 0.78 / (1 + Math.pow(ec50 / conc, 1.25));
        if (ri === 0 && ci <= 3) { role = 'neg'; compound = 'Vehicle'; conc = null; nucFrac = 0.11; }
        else if (ri === 3 && ci >= 4) { role = 'pos'; compound = 'TNFα Ref'; conc = 10; nucFrac = 0.90; }
        wells.push({ r: ri + 1, c: ci, well, role, compound, conc, cells: 24, nucFrac, blur: 0, vig: 0.08, mode: 'translocation' });
      }
    }
    return { wells, ec50 };
  }

  function designADC() {
    const wells = [];
    const doses = [0.01, 0.1, 1.0, 10.0];
    for (let ri = 0; ri < 4; ri++) {
      for (let ci = 1; ci <= 4; ci++) {
        const well = ROWS[ri] + String(ci).padStart(2, '0');
        let role = 'sample', compound = 'ADC-Her2', conc = doses[ci - 1];
        let foci = 1 + ci * 1.4, colocProb = 0.2 + ci * 0.18;
        if (ri === 0) { role = 'neg'; compound = 'Isotype IgG'; conc = null; foci = 0.7; colocProb = 0.08; }
        else if (ri === 3) { role = 'pos'; compound = 'ADC-Ref'; conc = 10; foci = 6.2; colocProb = 0.88; }
        wells.push({ r: ri + 1, c: ci, well, role, compound, conc, cells: 22, foci, colocProb, blur: 0, vig: 0.06, mode: 'adc' });
      }
    }
    return { wells, ec50: null };
  }

  async function dataset(id = 'ddr', onProgress) {
    const spec = id === 'nfkb' ? designNFkB() : id === 'adc' ? designADC() : designDDR();
    const entries = [], truth = {}, plateMap = {};
    const names = id === 'nfkb'
      ? { w1: 'Hoechst 33342', w2: 'NF-κB p65', w3: 'α-Tubulin' }
      : id === 'adc'
        ? { C01: 'Hoechst 33342', C02: 'ADC-AF488', C03: 'LAMP1-AF647' }
        : { ch1: 'Hoechst 33342', ch2: 'γH2AX', ch3: 'α-Tubulin' };
    const goal = id === 'nfkb'
      ? 'Which concentrations induce NF-κB p65 nuclear translocation, and what is the EC50?'
      : id === 'adc'
        ? 'Measure ADC internalization puncta and colocalization with LAMP1 lysosomes.'
        : 'Which compounds induce γH2AX DNA damage foci without cytotoxicity, and what is the EC50?';
    const concUnit = id === 'nfkb' ? 'ng/mL' : id === 'adc' ? 'nM' : 'µM';

    for (let i = 0; i < spec.wells.length; i++) {
      const o = spec.wells[i];
      const f = renderField(o, 2026 + i * 31 + id.charCodeAt(0) * 101);
      truth[o.well] = f.truth;
      const rr = String(o.r).padStart(2, '0'), cc = String(o.c).padStart(2, '0');
      f.images.forEach((im, k) => {
        let path;
        if (id === 'nfkb') path = `Demo_NFkB_Plate/Demo_${o.well}_s1_w${k + 1}.tiff`;
        else if (id === 'adc') path = `Demo_ADC_Plate/AS_${o.well}_T0001F001L01A01Z01C0${k + 1}.tiff`;
        else path = `Demo_DDR_Plate/Images/r${rr}c${cc}f01p01-ch${k + 1}sk1fk1fl1.tiff`;
        entries.push({ path, data: PP.tiff.encode16(im, W, W) });
      });
      plateMap[o.well] = { role: o.role, compound: o.compound, conc: o.conc };
      if (i % 6 === 5) {
        if (onProgress) onProgress((i + 1) / spec.wells.length);
        if (typeof setTimeout === 'function' && typeof window !== 'undefined') await new Promise((res) => setTimeout(res, 0));
      }
    }
    return {
      id,
      title: id === 'nfkb' ? 'NF-κB Translocation (24w)' : id === 'adc' ? 'ADC Trafficking & Coloc (16w)' : 'γH2AX DNA Damage Screen (60w)',
      entries, truth, plateMap, concUnit, channelNames: names, goal, ec50: spec.ec50
    };
  }

  PP.demo = { dataset, renderField, designDDR, designNFkB, designADC, rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
