/* PhenoPilot HCI — Instrument Filename Layout, Index.xml & Plate Map Parser
 * Recognizes Operetta/Opera Phenix (Harmony), ImageXpress, CellInsight,
 * EVOS M7000, Yokogawa CellVoyager, IN Cell, Incucyte, and plain well names (e.g., C05_w1.tif).
 * Bulletproofed against:
 *   - Plain well names like C05_w1.tif (never misparsed as channel 5)
 *   - Shuffled browser directory order (canonical sorting everywhere)
 *   - Harmony Index.xml z-step, pixel size, NA & microscope type extraction
 *   - Combination grids (compound2, conc2) and Cell Painting reference MoA column (moa)
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const ROWS = 'ABCDEFGHIJKLMNOP';
  const pad2 = (n) => String(n).padStart(2, '0');
  const rowToIdx = (r) => ROWS.indexOf(String(r).toUpperCase());
  const normWell = (r, c) => {
    const row = typeof r === 'number' ? ROWS[r - 1] : String(r).toUpperCase();
    const col = Number(c);
    if (!row || !ROWS.includes(row) || !Number.isFinite(col) || col < 1 || col > 24) return null;
    return row + pad2(col);
  };

  const IGNORE = /(^|\/)(__MACOSX|\.)|_thumb\b|preview\.(png|jpe?g)|montage\b|overview\b/i;

  const RULES = [
    {
      id: 'harmony',
      name: 'Revvity Operetta / Opera Phenix (Harmony)',
      re: /r(\d{2})c(\d{2})f(\d{2,3})p(\d{2,3})-ch(\d+)(?:sk(\d+))?/i,
      extract: (m) => ({ well: normWell(+m[1], +m[2]), field: +m[3], z: +m[4], channel: 'ch' + (+m[5]), t: +(m[6] || 1) })
    },
    {
      id: 'imagexpress',
      name: 'Molecular Devices ImageXpress (MetaXpress)',
      re: /(?:^|[_\-/])([A-P])(\d{2})_s(\d+)_w(\d+)/i,
      extract: (m, path) => {
        const z = /ZStep_(\d+)/i.exec(path), t = /TimePoint_(\d+)/i.exec(path);
        return { well: normWell(m[1], +m[2]), field: +m[3], z: z ? +z[1] : 1, channel: 'w' + (+m[4]), t: t ? +t[1] : 1 };
      }
    },
    {
      id: 'yokogawa',
      name: 'Yokogawa CellVoyager / CQ1',
      re: /_([A-P])(\d{2})_T(\d+)F(\d+).*?Z(\d+)C(\d+)/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), t: +m[3], field: +m[4], z: +m[5], channel: 'C' + pad2(+m[6]) })
    },
    {
      id: 'cellinsight',
      name: 'Thermo CellInsight / CX7',
      re: /_([A-P])(\d{2})f(\d{2,3})d(\d+)/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), field: +m[3] + 1, z: 1, channel: 'd' + m[4], t: 1 })
    },
    {
      id: 'incell',
      name: 'Cytiva IN Cell Analyzer',
      re: /([A-P])\s*-\s*(\d{1,2})\(\s*fld\s*(\d+)\s*wv\s*([A-Za-z0-9]+)/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), field: +m[3], z: 1, channel: m[4], t: 1 })
    },
    {
      id: 'incucyte',
      name: 'Sartorius Incucyte',
      re: /(?:^|[_\-/])([A-P])(\d{1,2})_(\d+)_(\d{4}y\d{2}m\d{2}d_\d{2}h\d{2}m|\d+d\d+h\d+m)/i,
      extract: (m, path) => {
        const ch = /(phase|brightfield|green|red|nir|orange)/i.exec(path);
        return { well: normWell(m[1], +m[2]), field: +m[3], z: 1, channel: ch ? ch[1].toLowerCase() : 'phase', tLabel: m[4], t: 1 };
      }
    },
    {
      id: 'evos',
      name: 'Thermo EVOS M7000',
      re: /([A-P])(\d{2})[_\-]?f(\d+)(?:[_\-]?d(\d+)|[_\-](DAPI|GFP|RFP|TXRED|CY5|YFP|CFP|TRANS|BF))/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), field: +m[3] + (m[4] !== undefined ? 1 : 0), z: 1, channel: m[5] ? m[5].toUpperCase() : 'd' + m[4], t: 1 })
    },
    {
      id: 'generic',
      name: 'Standard Well / Field / Channel',
      // Carefully anchored so plain well tokens like C05_w1.tif parse C05 as well and w1 as channel (never C05 as channel!)
      re: /(?:^|[_\-/.\s])([A-P])(\d{1,2})(?=[_\-.\s]|$)(?:[_\-.\s]*(?:f|fld|field|s|site)(\d+))?(?:[_\-.\s]*z(\d+))?(?:[_\-.\s]*t(\d+))?(?:[_\-.\s]+(ch\d+|w\d+|d\d+|DAPI|Hoechst|HOECHST|GFP|FITC|EGFP|RFP|TRITC|mCherry|TxRed|Cy3|Cy5|Cy7|CellBrite|CellMask|Alexa\d+|YFP|CFP|BF|TRANS|Brightfield|Phase|gH2AX|yH2AX|LAMP1|p65|Tubulin|Actin|EdU|Ki67|pH3|CC3|Mito|TMRE|Lyso|ADC))?(?=[_\-.\s]|\.(?:tiff?|png|jpe?g)$)/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), field: +(m[3] || 1), z: +(m[4] || 1), t: +(m[5] || 1), channel: m[6] || 'ch1' })
    },
    {
      id: 'loose',
      name: 'Single / Ad-hoc Image Files',
      re: /([^/]+)\.(tiff?|png|jpe?g)$/i,
      extract: (m, path, idx) => ({ well: normWell(1 + Math.floor(idx / 12) % 8, 1 + (idx % 12)) || 'A01', field: 1, z: 1, t: 1, channel: 'ch1', adhocName: m[1] })
    }
  ];

  function inferPlate(path) {
    const parts = path.split('/').filter(Boolean);
    for (let i = parts.length - 2; i >= 0; i--) {
      if (!/^(images?|tiff|raw|timepoint_\d+|zstep_\d+|data|export)$/i.test(parts[i])) return parts[i];
    }
    return 'Plate 1';
  }

  function parse(entries) {
    // Canonical path sort guarantees identical results regardless of browser FileList / directory shuffle!
    const valid = entries
      .filter((e) => !IGNORE.test(e.path))
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
    if (!valid.length) return { planes: [], unmatched: [], instrument: 'None', rule: 'none' };

    let best = null;
    for (const r of RULES.slice(0, -1)) {
      let count = 0;
      for (const e of valid) {
        const m = r.re.exec(e.path);
        if (m && r.extract(m, e.path, 0).well) count++;
      }
      if (count > 0 && (!best || count > best.count)) best = { rule: r, count };
    }
    const chosen = best ? best.rule : RULES[RULES.length - 1];
    const planes = [], unmatched = [];
    valid.forEach((e, idx) => {
      const m = chosen.re.exec(e.path);
      if (!m) { unmatched.push(e.path); return; }
      const info = chosen.extract(m, e.path, idx);
      if (!info.well) { unmatched.push(e.path); return; }
      planes.push({
        plate: inferPlate(e.path),
        well: info.well,
        field: info.field || 1,
        z: info.z || 1,
        t: info.t || 1,
        tLabel: info.tLabel || null,
        channel: info.channel || 'ch1',
        src: e,
        path: e.path
      });
    });

    // Convert timestamp labels (e.g. Incucyte) into sequential integer time indices
    if (planes.some((p) => p.tLabel)) {
      const labels = [...new Set(planes.map((p) => p.tLabel).filter(Boolean))].sort();
      const idxMap = Object.fromEntries(labels.map((l, i) => [l, i + 1]));
      for (const p of planes) if (p.tLabel) p.t = idxMap[p.tLabel];
    }

    return { planes, unmatched, instrument: chosen.name, rule: chosen.id };
  }

  function group(planes) {
    const map = new Map();
    for (const p of planes) {
      const key = `${p.plate}::${p.well}::f${p.field}::t${p.t}`;
      let f = map.get(key);
      if (!f) {
        f = { key, plate: p.plate, well: p.well, field: p.field, t: p.t, channels: {} };
        map.set(key, f);
      }
      if (!f.channels[p.channel]) f.channels[p.channel] = [];
      f.channels[p.channel].push(p);
    }
    for (const f of map.values()) {
      const sorted = {};
      for (const c of Object.keys(f.channels).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
        sorted[c] = f.channels[c].sort((a, b) => a.z - b.z || a.path.localeCompare(b.path));
      }
      f.channels = sorted;
    }
    return [...map.values()].sort((a, b) =>
      a.plate.localeCompare(b.plate, 'en', { numeric: true }) ||
      a.t - b.t ||
      a.well.localeCompare(b.well, 'en', { numeric: true }) ||
      a.field - b.field
    );
  }

  function plateFormat(wells) {
    let maxR = 0, maxC = 0;
    for (const w of wells) {
      const r = rowToIdx(w[0]) + 1, c = parseInt(w.slice(1), 10);
      if (r > maxR) maxR = r;
      if (c > maxC) maxC = c;
    }
    if (maxR > 8 || maxC > 12) return { rows: 16, cols: 24, name: '384-well' };
    if (maxR <= 2 && maxC <= 3) return { rows: 2, cols: 3, name: '6-well' };
    if (maxR <= 3 && maxC <= 4) return { rows: 3, cols: 4, name: '12-well' };
    if (maxR <= 4 && maxC <= 6) return { rows: 4, cols: 6, name: '24-well' };
    return { rows: 8, cols: 12, name: '96-well' };
  }

  function isEdgeWell(well, fmt) {
    const r = rowToIdx(well[0]) + 1, c = parseInt(well.slice(1), 10);
    return r === 1 || r === fmt.rows || c === 1 || c === fmt.cols;
  }

  function parseHarmonyIndex(xml) {
    const names = {};
    let pixelSize = null, zStep = null, na = null, scope = null;
    const chRe = /<Entry\b[^>]*ChannelID="(\d+)"[^>]*>([\s\S]*?)<\/Entry>/gi;
    let m;
    while ((m = chRe.exec(xml))) {
      const id = 'ch' + m[1];
      const nm = /<ChannelName>([^<]+)<\/ChannelName>/i.exec(m[2]);
      if (nm) names[id] = nm[1].trim();
      const res = /<ImageResolutionX(?:\s+Unit="([^"]+)")?>([^<]+)<\/ImageResolutionX>/i.exec(m[2]);
      if (res && !pixelSize) {
        const val = parseFloat(res[2]), unit = (res[1] || 'm').toLowerCase();
        if (Number.isFinite(val) && val > 0) pixelSize = unit === 'm' ? val * 1e6 : unit === 'nm' ? val / 1000 : val;
      }
      const naM = /<ObjectiveNA>([^<]+)<\/ObjectiveNA>/i.exec(m[2]);
      if (naM && !na && Number.isFinite(parseFloat(naM[1]))) na = parseFloat(naM[1]);
      if (!scope && /<AcquisitionType>([^<]+)<\/AcquisitionType>/i.test(m[2])) {
        const t = /<AcquisitionType>([^<]+)<\/AcquisitionType>/i.exec(m[2])[1];
        scope = /confocal/i.test(t) ? 'confocal' : 'widefield';
      }
    }
    if (!Object.keys(names).length) {
      const mapRe = /<ChannelName>([^<]+)<\/ChannelName>/gi;
      let i = 1;
      while ((m = mapRe.exec(xml))) {
        if (!Object.values(names).includes(m[1].trim())) names['ch' + i++] = m[1].trim();
      }
    }
    // Extract Z-step from consecutive PositionZ entries if present
    const zs = new Set();
    const zRe = /<PositionZ(?:\s+Unit="([^"]+)")?>([^<]+)<\/PositionZ>/gi;
    while ((m = zRe.exec(xml))) {
      const val = parseFloat(m[2]), unit = (m[1] || 'm').toLowerCase();
      if (Number.isFinite(val)) zs.add(unit === 'm' ? val * 1e6 : unit === 'nm' ? val / 1000 : val);
    }
    if (zs.size >= 2) {
      const sortedZ = [...zs].sort((a, b) => a - b);
      const diffs = [];
      for (let i = 1; i < sortedZ.length; i++) {
        const d = sortedZ[i] - sortedZ[i - 1];
        if (d > 1e-4) diffs.push(d);
      }
      if (diffs.length) zStep = +(diffs.sort((a, b) => a - b)[Math.floor(diffs.length / 2)]).toFixed(3);
    }
    return { names, pixelSize, zStep, na, scope };
  }

  function parseCSVLine(line, sep) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else {
        if (ch === '"') q = true;
        else if (ch === sep) { out.push(cur.trim()); cur = ''; }
        else cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  function parsePlateMap(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return { map: {}, concUnit: 'µM', bad: [] };
    const sep = (lines[0].match(/\t/g) || []).length > (lines[0].match(/,/g) || []).length ? '\t' : ',';
    const rawHead = parseCSVLine(lines[0], sep);
    const head = rawHead.map((h) => h.toLowerCase());
    const idx = (re) => head.findIndex((h) => re.test(h));
    const iw = idx(/\bwell\b/);
    const ic = idx(/^(compound|drug|treatment|condition|sample|perturbation|compound1|drug1)/);
    const id = idx(/^(conc|dose|molar|conc1|dose1)/);
    const ic2 = idx(/compound2|drug2|partner|agent2/);
    const id2 = idx(/conc2|dose2/);
    const ir = idx(/role|type|control|group/);
    const imoa = idx(/moa|mechanism|reference_class|class/);
    const unitMatch = id >= 0 ? /\(([^)]+)\)/.exec(rawHead[id]) : null;
    const concUnit = unitMatch ? unitMatch[1].replace(/^um$/i, 'µM') : 'µM';
    const map = {}, bad = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCSVLine(lines[i], sep);
      const rawW = cols[iw >= 0 ? iw : 0] || '';
      const wm = /^([A-P])\s*0?(\d{1,2})$/i.exec(rawW.trim());
      if (!wm) { bad.push(lines[i]); continue; }
      const well = normWell(wm[1], +wm[2]);
      if (!well) { bad.push(lines[i]); continue; }
      const compound = ic >= 0 ? (cols[ic] || '') : '';
      const concRaw = id >= 0 ? (cols[id] || '') : '';
      const conc = concRaw === '' ? null : parseFloat(concRaw);
      const compound2 = ic2 >= 0 ? (cols[ic2] || '') : '';
      const conc2Raw = id2 >= 0 ? (cols[id2] || '') : '';
      const conc2 = conc2Raw === '' ? null : parseFloat(conc2Raw);
      const moa = imoa >= 0 ? (cols[imoa] || '') : '';
      const roleRaw = (ir >= 0 ? (cols[ir] || '') : '').toLowerCase();
      let role = 'sample';
      if (/neg|dmso|vehicle|ctrl|untreated|mock/.test(roleRaw) || (/^(dmso|vehicle|untreated|mock)$/i.test(compound) && !roleRaw)) role = 'neg';
      else if (/pos|ref|inhib|stim|agonist|standard/.test(roleRaw)) role = 'pos';
      else if (/blank|empty/.test(roleRaw)) role = 'blank';
      const rec = { compound, conc: Number.isFinite(conc) ? conc : null, role };
      if (compound2) rec.compound2 = compound2;
      if (Number.isFinite(conc2)) rec.conc2 = conc2;
      if (moa) rec.moa = moa;
      map[well] = rec;
    }
    return { map, concUnit, bad };
  }

  function parseWellList(str) {
    if (!str || !str.trim()) return [];
    const out = new Set();
    for (const part of str.split(/[,;\s]+/).filter(Boolean)) {
      const range = /^([A-P])(\d{1,2})\s*[-:]\s*([A-P])(\d{1,2})$/i.exec(part);
      if (range) {
        const r1 = rowToIdx(range[1]), r2 = rowToIdx(range[3]);
        const c1 = +range[2], c2 = +range[4];
        if (r1 < 0 || r2 < 0 || c1 < 1 || c2 > 24) throw new Error('Invalid well range: ' + part);
        for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
          for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.add(ROWS[r] + pad2(c));
        }
        continue;
      }
      const single = /^([A-P])(\d{1,2})$/i.exec(part);
      if (single) {
        const w = normWell(single[1], +single[2]);
        if (!w) throw new Error('Invalid well: ' + part);
        out.add(w);
        continue;
      }
      throw new Error('Could not parse well specification: ' + part);
    }
    return [...out];
  }

  PP.layout = { parse, group, plateFormat, isEdgeWell, parseHarmonyIndex, parsePlateMap, parseWellList, normWell, ROWS };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
