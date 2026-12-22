/* PhenoPilot HCI — Instrument Filename Layout, Index.xml & Plate Map Parser
 * Recognizes Operetta/Opera Phenix (Harmony), ImageXpress, CellInsight,
 * EVOS M7000, Yokogawa CellVoyager, IN Cell, and generic well/field/channel names.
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
      id: 'evos',
      name: 'Thermo EVOS M7000',
      re: /([A-P])(\d{2})[_\-]?f(\d+)(?:[_\-]?d(\d+)|[_\-](DAPI|GFP|RFP|TXRED|CY5|YFP|CFP|TRANS|BF))/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), field: +m[3] + (m[4] !== undefined ? 1 : 0), z: 1, channel: m[5] ? m[5].toUpperCase() : 'd' + m[4], t: 1 })
    },
    {
      id: 'generic',
      name: 'Standard Well / Field / Channel',
      re: /(?:^|[_\-/.\s])([A-P])(\d{1,2})(?:[_\-.\s]*(?:f|fld|field|s|site)(\d+))?(?:[_\-.\s]*z(\d+))?(?:[_\-.\s]*t(\d+))?[_\-.\s]*(ch\d+|w\d+|d\d+|DAPI|Hoechst|HOECHST|GFP|FITC|EGFP|RFP|TRITC|mCherry|TxRed|Cy3|Cy5|Cy7|Alexa\d+|YFP|CFP|BF|TRANS|Brightfield|Phase|gH2AX|yH2AX|LAMP1|p65|Tubulin|Actin|EdU|Ki67|pH3|CC3)/i,
      extract: (m) => ({ well: normWell(m[1], +m[2]), field: +(m[3] || 1), z: +(m[4] || 1), t: +(m[5] || 1), channel: m[6] })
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
    const valid = entries.filter((e) => !IGNORE.test(e.path));
    if (!valid.length) return { planes: [], unmatched: [], instrument: 'None', rule: 'none' };

    // Try structured rules in order; choose the rule matching the largest fraction (at least 1).
    let best = null;
    for (const r of RULES.slice(0, -1)) {
      let count = 0;
      for (const e of valid) if (r.re.test(e.path)) count++;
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
        channel: info.channel || 'ch1',
        src: e,
        path: e.path
      });
    });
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
      for (const c of Object.keys(f.channels)) f.channels[c].sort((a, b) => a.z - b.z);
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
    let pixelSize = null;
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
    }
    // Harmony V5 Map-based format
    const mapRe = /<ChannelName>([^<]+)<\/ChannelName>/gi;
    if (!Object.keys(names).length) {
      let i = 1;
      while ((m = mapRe.exec(xml))) {
        if (!Object.values(names).includes(m[1].trim())) names['ch' + i++] = m[1].trim();
      }
    }
    if (!pixelSize) {
      const res = /<ImageResolutionX(?:\s+Unit="([^"]+)")?>([^<]+)<\/ImageResolutionX>/i.exec(xml);
      if (res) {
        const val = parseFloat(res[2]), unit = (res[1] || 'm').toLowerCase();
        if (Number.isFinite(val) && val > 0) pixelSize = unit === 'm' ? val * 1e6 : unit === 'nm' ? val / 1000 : val;
      }
    }
    return { names, pixelSize };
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
    if (!lines.length) return { map: {}, concUnit: '', bad: [] };
    const sep = (lines[0].match(/\t/g) || []).length > (lines[0].match(/,/g) || []).length ? '\t' : ',';
    const rawHead = parseCSVLine(lines[0], sep);
    const head = rawHead.map((h) => h.toLowerCase());
    const idx = (re) => head.findIndex((h) => re.test(h));
    const iw = idx(/\bwell\b/);
    const ic = idx(/compound|drug|treatment|condition|sample|perturbation/);
    const id = idx(/conc|dose|molar/);
    const ir = idx(/role|type|control|group/);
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
      const roleRaw = (ir >= 0 ? (cols[ir] || '') : '').toLowerCase();
      let role = 'sample';
      if (/neg|dmso|vehicle|ctrl|untreated|mock/.test(roleRaw) || (/^(dmso|vehicle|untreated|mock)$/i.test(compound) && !roleRaw)) role = 'neg';
      else if (/pos|ref|inhib|stim|agonist|standard/.test(roleRaw)) role = 'pos';
      else if (/blank|empty/.test(roleRaw)) role = 'blank';
      map[well] = { compound, conc: Number.isFinite(conc) ? conc : null, role };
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
