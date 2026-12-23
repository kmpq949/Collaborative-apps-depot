/* Turns a list of file paths into plate / well / field / channel / z / time structure. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const rowName = (n) => (n > 26 ? String.fromCharCode(64 + Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));
  const well = (row, col) => rowName(row) + String(col).padStart(2, '0');
  const normWell = (s) => {
    const m = /^\s*([A-Za-z]{1,2})\s*-?\s*0*(\d{1,2})\s*$/.exec(s || '');
    return m && +m[2] > 0 ? m[1].toUpperCase() + m[2].padStart(2, '0') : null;
  };
  const wellRC = (w) => {
    const m = /^([A-Z]{1,2})(\d+)$/.exec(w);
    if (!m) return null;
    let r = 0;
    for (const c of m[1]) r = r * 26 + c.charCodeAt(0) - 64;
    return [r - 1, +m[2] - 1];
  };

  // Each rule returns {well, field, channel, z, t} or null. Order matters: most specific first.
  const RULES = [
    { id: 'harmony', name: 'Operetta / Opera Phenix (Harmony)',
      re: /r(\d{2})c(\d{2})f(\d+)p(\d+)-ch(\d+)(?:sk(\d+))?/i,
      map: (m) => ({ well: well(+m[1], +m[2]), field: +m[3], z: +m[4], channel: 'ch' + +m[5], t: m[6] ? +m[6] : 1 }) },
    { id: 'yokogawa', name: 'Yokogawa CellVoyager',
      re: /_([A-P]\d{2})_T(\d+)F(\d+)L\d+A\d+Z(\d+)C(\d+)/i,
      map: (m) => ({ well: normWell(m[1]), t: +m[2], field: +m[3], z: +m[4], channel: 'C' + m[5] }) },
    { id: 'incell', name: 'IN Cell Analyzer',
      re: /([A-P])\s*-\s*(\d{1,2})\(fld\s*(\d+)\s*wv\s*([^)]*?)\)/i,
      map: (m) => ({ well: normWell(m[1] + m[2]), field: +m[3], channel: m[4].split(' - ')[0].trim(), z: 1, t: 1 }) },
    { id: 'incucyte', name: 'Incucyte',
      re: /_([A-P]\d{1,2})_(\d+)_(\d{4})y(\d{2})m(\d{2})d_(\d{2})h(\d{2})m/i,
      map: (m, p) => ({ well: normWell(m[1]), field: +m[2], z: 1, t: Date.UTC(+m[3], +m[4] - 1, +m[5], +m[6], +m[7]) / 36e5, channel: /green/i.test(p) ? 'Green' : /red/i.test(p) ? 'Red' : /orange/i.test(p) ? 'Orange' : /nir/i.test(p) ? 'NIR' : 'Phase' }) },
    { id: 'cellinsight', name: 'CellInsight / EVOS M7000',
      re: /_([A-P]\d{2})f(\d+)d(\d+)/i,
      map: (m) => ({ well: normWell(m[1]), field: +m[2] + 1, channel: 'd' + m[3], z: 1, t: 1 }) },
    { id: 'imagexpress', name: 'ImageXpress (MetaXpress)',
      re: /_([A-P]\d{1,2})(?:_s(\d+))?(?:_w(\d))(?:[0-9A-F]{8}-[0-9A-F-]+)?(?=\.|_|$)/i,
      map: (m, p) => ({ well: normWell(m[1]), field: m[2] ? +m[2] : 1, channel: 'w' + m[3],
        z: +((/ZStep_(\d+)/i.exec(p) || [])[1] || 1), t: +((/TimePoint_(\d+)/i.exec(p) || [])[1] || 1) }) },
    { id: 'generic', name: 'well name found in file name',
      re: /(?:^|[_\-\s/])([A-P](?:0?[1-9]|1\d|2[0-4]))(?=[_\-\s.]|$)/i,
      map: (m, p, full) => {
        const base = full.slice(0, m.index) + '_' + full.slice(m.index + m[0].length); // without the well, so that C05 is not read as channel 5 or F03 as field 3
        const g = (re, d) => { const k = re.exec(base); return k ? +k[1] : d; };
        const c = /(?:^|[_\-\s])(?:ch?|channel|w)[_\-\s]?0*(\d+)(?=[_\-\s.]|$)/i.exec(base);
        const n = /(dapi|hoechst|gfp|fitc|cy[357]|txred|texasred|tritc|rfp|mcherry|af\d{3}|alexa\d{3}|draq5|brightfield|\bbf\b)/i.exec(base);
        return { well: normWell(m[1]), field: g(/(?:^|[_\-\s])(?:f|s|field|site)[_\-\s]?0*(\d+)(?=[_\-\s.]|$)/i, 1),
          z: g(/(?:^|[_\-\s])z[_\-\s]?0*(\d+)(?=[_\-\s.]|$)/i, 1), t: g(/(?:^|[_\-\s])t[_\-\s]?0*(\d+)(?=[_\-\s.]|$)/i, 1),
          word: n || c ? null : ((base.replace(/\.\w+$/, '').match(/[a-z][a-z0-9]{2,}/gi) || []).pop() || null), channel: n ? n[1] : c ? 'ch' + +c[1] : 'ch1' };
      } }
  ];
  const IMAGE = /\.(tiff?|png|jpe?g)$/i;
  const SKIP = /(_thumb|thumbnail|\/\.|\/__MACOSX|^\._|\/\._)/i;

  /** Harmony Index.idx.xml: channel names and pixel size. */
  function parseHarmonyIndex(xml) {
    const names = {};
    const re = /<Entry\s+ChannelID="(\d+)"[^>]*>([\s\S]*?)<\/Entry>/g;
    let m;
    while ((m = re.exec(xml))) {
      const n = /<ChannelName>([^<]+)</.exec(m[2]);
      if (n) names['ch' + +m[1]] = n[1].trim();
    }
    const img = /<Image[\s>]/g;
    if (!Object.keys(names).length && img.exec(xml)) {
      const r2 = /<ChannelID>(\d+)<\/ChannelID>[\s\S]*?<ChannelName>([^<]+)</g;
      let k, n = 0;
      while ((k = r2.exec(xml)) && n++ < 400) names['ch' + +k[1]] = k[2].trim();
    }
    const px = /<ImageResolutionX[^>]*Unit="m"[^>]*>([\d.eE+-]+)</.exec(xml);
    // z step: distance between neighbouring planes of one field
    const zs = {}, zr = /<PlaneID>(\d+)<\/PlaneID>[\s\S]*?<(?:Abs)?PositionZ[^>]*Unit="m"[^>]*>([\d.eE+-]+)</g, body = xml.slice(Math.max(0, xml.search(/<Image[\s>]/)), 4e6 + Math.max(0, xml.search(/<Image[\s>]/)));
    let z, k = 0; while ((z = zr.exec(body)) && k++ < 20000) if (!(z[1] in zs)) zs[z[1]] = +z[2] * 1e6;
    const zv = Object.keys(zs).map(Number).sort((a, b) => a - b), st = zv.slice(1).filter((p, i) => p === zv[i] + 1).map((p) => Math.abs(zs[p] - zs[p - 1])).sort((a, b) => a - b);
    // optics, for deconvolution
    const na = /<ObjectiveNA[^>]*>([\d.]+)</.exec(xml), ty = /<AcquisitionType[^>]*>([^<]+)</.exec(xml), waves = {}, tag = (t, n) => +((new RegExp('<' + n + '[^>]*>([\\d.]+)<').exec(t) || [])[1]) || 0;
    for (const e of xml.slice(0, 2e6).matchAll(/<(Entry|Image)[\s>][\s\S]*?<\/\1>/g)) { const id = (/<Entry\s+ChannelID="(\d+)"/.exec(e[0]) || /<ChannelID>(\d+)</.exec(e[0]) || [])[1], ex = tag(e[0], 'MainExcitationWavelength'), em = tag(e[0], 'MainEmissionWavelength'); if (id && ex && em && !waves['ch' + +id]) waves['ch' + +id] = { ex, em }; }
    const optics = { na: na ? +na[1] : null, confocal: ty ? /confocal/i.test(ty[1]) && !/non.?confocal/i.test(ty[1]) : null, waves };
    return { names, optics, pixelSize: px ? +px[1] * 1e6 : null, zStep: st.length ? +st[st.length >> 1].toFixed(4) || null : null };
  }

  function parse(entries) {
    const images = entries.filter((e) => IMAGE.test(e.path) && !SKIP.test(e.path));
    let best = null;
    for (const rule of RULES) {
      let n = 0;
      for (const e of images) if (rule.re.test(e.path.split('/').pop())) n++;
      if (n && (!best || n > best.n * 1.02)) best = { rule, n };
    }
    const planes = [], unmatched = [];
    const hours = (list) => { if (best && best.rule.id === 'incucyte' && list.length) { const t0 = Math.min(...list.map((p) => p.t)); for (const p of list) p.t = +(p.t - t0).toFixed(2); } return list; };
    if (best) {
      for (const e of images) {
        const base = e.path.split('/').pop(), m = best.rule.re.exec(base);
        const r = m && best.rule.map(m, e.path, base);
        if (!r || !r.well) { unmatched.push(e.path); continue; }
        const dir = e.path.split('/').slice(0, -1).filter((d) => !/^(images?|TimePoint_\d+|ZStep_\d+)$/i.test(d));
        planes.push(Object.assign({ plate: dir.join('/') || 'plate', src: e, page: null }, r));
      }
    } else {
      // No plate naming: every file is its own "well" so that loose images still work.
      images.forEach((e) => planes.push({ plate: 'images', well: e.path.split('/').pop().replace(IMAGE, ''), field: 1, channel: 'ch1', z: 1, t: 1, src: e, page: null }));
    }
    // Stains spelled out in the name (B02_gH2AX.tif): use the word as the channel, but only when names really differ between files
    if (best && best.rule.id === 'generic') { const kinds = new Set(planes.map((p) => p.word || p.channel)); if (kinds.size > 1 && kinds.size <= 8) for (const p of planes) if (p.word) p.channel = p.word; for (const p of planes) delete p.word; }
    hours(planes);
    return { timeUnit: best && best.rule.id === 'incucyte' ? 'h' : '', rule: best ? best.rule.id : 'loose', instrument: best ? best.rule.name : 'loose images, no plate naming', planes, unmatched,
      skipped: entries.length - images.length };
  }

  /** Group planes into fields: one record per plate/well/field/time holding each channel's z planes. */
  function group(planes) {
    const map = new Map();
    for (const p of planes) {
      const key = [p.plate, p.well, p.field, p.t].join('|');
      let f = map.get(key);
      if (!f) map.set(key, (f = { key, plate: p.plate, well: p.well, field: p.field, t: p.t, channels: {} }));
      (f.channels[p.channel] = f.channels[p.channel] || []).push(p);
    }
    const fields = [...map.values()];
    for (const f of fields) for (const c in f.channels) f.channels[c].sort((a, b) => a.z - b.z);
    fields.sort((a, b) => a.plate.localeCompare(b.plate) || a.well.localeCompare(b.well, 'en', { numeric: true }) || a.t - b.t || a.field - b.field);
    return fields;
  }

  function plateFormat(wells) {
    let r = 0, c = 0, ok = 0;
    for (const w of wells) { const rc = wellRC(w); if (rc) { ok++; r = Math.max(r, rc[0] + 1); c = Math.max(c, rc[1] + 1); } }
    if (!ok) return null;
    for (const [n, R, C] of [[6, 2, 3], [12, 3, 4], [24, 4, 6], [48, 6, 8], [96, 8, 12], [384, 16, 24], [1536, 32, 48]])
      if (r <= R && c <= C) return { wells: n < 96 ? 96 : n, rows: n < 96 ? 8 : R, cols: n < 96 ? 12 : C };
    return null;
  }

  function csvRows(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    const s = text.replace(/^\uFEFF/, '');
    const head = s.split(/\r?\n/, 1)[0];
    const sep = head.includes('\t') ? '\t' : head.includes(';') && !head.includes(',') ? ';' : ',';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim()));
  }

  /** Plate map: CSV with a well column plus any of compound, concentration, role. */
  function parsePlateMap(text) {
    const rows = csvRows(text);
    if (rows.length < 2) throw new Error('The plate map has no data rows');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const find = (re) => head.findIndex((h) => re.test(h));
    const all = (re) => head.map((h, i) => (re.test(h) ? i : -1)).filter((i) => i >= 0);
    const cc = all(/compound|treatment|drug|sample/), dd = all(/conc|dose/), iw = find(/^well/), ic = cc[0] === undefined ? -1 : cc[0], id = dd[0] === undefined ? -1 : dd[0], ir = find(/role|control|type/);
    const ic2 = cc.length > 1 ? cc[1] : find(/combo|partner/), id2 = dd.length > 1 ? dd[1] : -1, im = find(/moa|mechanism|target|class/);
    if (iw < 0) throw new Error('The plate map needs a "well" column');
    const map = {}, bad = [];
    for (const r of rows.slice(1)) {
      const w = normWell(r[iw]);
      if (!w) { bad.push(r[iw]); continue; }
      const role = ir >= 0 ? (r[ir] || '').trim().toLowerCase() : '';
      const cpd = ic >= 0 ? (r[ic] || '').trim() : '';
      const raw = id >= 0 ? (r[id] || '').trim() : '';
      const raw2 = id2 >= 0 ? (r[id2] || '').trim() : '';
      map[w] = { compound: cpd, conc: raw !== '' && Number.isFinite(+raw) ? +raw : null,
        compound2: ic2 >= 0 ? (r[ic2] || '').trim() : '', conc2: raw2 !== '' && Number.isFinite(+raw2) ? +raw2 : null, moa: im >= 0 ? (r[im] || '').trim() : '',
        role: /^(neg|dmso|vehicle|untreated)/.test(role) || (!role && /^(dmso|vehicle|untreated)$/i.test(cpd)) ? 'neg' : /^pos/.test(role) ? 'pos' : 'sample' };
    }
    return { map, bad, hasCombo: ic2 >= 0 && id2 >= 0, hasMoa: im >= 0, concUnit: id >= 0 ? ((/\(([^)]+)\)|_(nm|um|µm|mm)$/i.exec(rows[0][id]) || []).slice(1).find(Boolean) || '') : '' };
  }

  /** "A01-H01, C12" -> list of wells */
  function parseWellList(s) {
    const out = [];
    for (const part of (s || '').split(/[,;\s]+/).filter(Boolean)) {
      const [a, b] = part.split(/[-:]/);
      const A = normWell(a), B = b ? normWell(b) : A;
      if (!A || !B) throw new Error('"' + part + '" is not a well or a range like A01-H01');
      const p = wellRC(A), q = wellRC(B);
      for (let r = Math.min(p[0], q[0]); r <= Math.max(p[0], q[0]); r++)
        for (let c = Math.min(p[1], q[1]); c <= Math.max(p[1], q[1]); c++) out.push(well(r + 1, c + 1));
    }
    return [...new Set(out)];
  }

  HCI.layout = { parse, group, plateFormat, parsePlateMap, parseWellList, parseHarmonyIndex, normWell, wellRC, well, rowName, IMAGE };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
