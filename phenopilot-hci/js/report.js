/* PhenoPilot HCI — Offline Reproducible Exporters
 * Supports:
 *   1. Multi-sheet Excel (.xlsx) via zero-dependency OOXML + STORE ZIP builder
 *   2. Formula-injection-safe Wells CSV & streaming Single-Cell CSV
 *   3. Locked cross-plate Recipe & Provenance JSON
 *   4. Standalone printable Executive HTML Report (with embedded SVG charts)
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  const esc = (s) =>
    String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));

  // Neutralize spreadsheet formula triggers on untrusted text values; preserve numbers.
  const csvCell = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    let s = String(v === null || v === undefined ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const toCSV = (rows) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

  const enc = (s) => {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    return Uint8Array.from(Buffer.from(s, 'utf8'));
  };

  // Standard IEEE CRC32 calculated dynamically to keep bundle compact
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let b = 0; b < 8; b++) {
        crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function makeZip(entries) {
    const parts = [];
    const central = [];
    let offset = 0;
    const u16 = (v) => [v & 255, (v >>> 8) & 255];
    const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

    for (const e of entries) {
      const nameB = enc(e.name);
      const dataB = e.data instanceof Uint8Array ? e.data : enc(e.data);
      const crc = crc32(dataB);
      const lh = new Uint8Array([
        0x50, 0x4b, 0x03, 0x04, ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
        ...u32(crc), ...u32(dataB.length), ...u32(dataB.length),
        ...u16(nameB.length), ...u16(0)
      ]);
      parts.push(lh, nameB, dataB);
      const cd = new Uint8Array([
        0x50, 0x4b, 0x01, 0x02, ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
        ...u32(crc), ...u32(dataB.length), ...u32(dataB.length),
        ...u16(nameB.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)
      ]);
      central.push(cd, nameB);
      offset += lh.length + nameB.length + dataB.length;
    }
    const cdSize = central.reduce((s, b) => s + b.length, 0);
    const eocd = new Uint8Array([
      0x50, 0x4b, 0x05, 0x06, ...u16(0), ...u16(0),
      ...u16(entries.length), ...u16(entries.length),
      ...u32(cdSize), ...u32(offset), ...u16(0)
    ]);
    const total = offset + cdSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const chunk of [...parts, ...central, eocd]) { out.set(chunk, pos); pos += chunk.length; }
    return out;
  }

  function colRef(idx) {
    let n = idx + 1, s = '';
    while (n > 0) {
      const r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function sheetXML(rows) {
    let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
    for (let r = 0; r < rows.length; r++) {
      xml += `<row r="${r + 1}">`;
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        const v = row[c];
        const ref = colRef(c) + (r + 1);
        if (v === null || v === undefined || v === '') continue;
        if (typeof v === 'number' && Number.isFinite(v)) {
          xml += `<c r="${ref}"><v>${v}</v></c>`;
        } else {
          let s = String(v);
          if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
          xml += `<c r="${ref}" t="inlineStr"><is><t>${esc(s)}</t></is></c>`;
        }
      }
      xml += '</row>';
    }
    xml += '</sheetData></worksheet>';
    return xml;
  }

  function buildXLSX(sheets) {
    const clean = sheets.map((sh, i) => ({
      name: String(sh.name || 'Sheet' + (i + 1)).replace(/[\\/*?:[\]]/g, '').slice(0, 31) || 'Sheet' + (i + 1),
      rows: sh.rows
    }));
    const files = [
      {
        name: '[Content_Types].xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          clean.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
          '</Types>'
      },
      {
        name: '_rels/.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>'
      },
      {
        name: 'xl/workbook.xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
          clean.map((sh, i) => `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
          '</sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          clean.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
          '</Relationships>'
      }
    ];
    clean.forEach((sh, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXML(sh.rows) }));
    return makeZip(files);
  }

  function formatCol(st, col) {
    const parts = col.split('|');
    if (parts.length < 2) return col;
    return `${st.label(parts[0])} ${parts[1]}`;
  }

  function wellsCSV(st) {
    const s = st.summary, D = s.readouts;
    const head = ['plate', 'well', 'time', 'role', 'hit_class', 'compound', 'concentration', 'unit', 'is_edge', 'fields_used', 'fields_total', 'total_cells', 'cluster'];
    return toCSV([
      [...head, ...D.map((d) => `${d.label} (${d.unit})`), ...D.map((d) => `z: ${d.label}`), ...D.map((d) => `BH-FDR q: ${d.label}`)],
      ...s.rows.map((g) => [
        g.plate, g.well, g.t, g.info.role, s.hitClasses[g.key] || '', g.info.compound, g.info.conc, st.concUnit, g.isEdge ? 1 : 0,
        g.used.length, g.fields.length, g.cells, g.cluster !== undefined ? g.cluster + 1 : '',
        ...D.map((d) => (Number.isFinite(g.v[d.id]) ? +g.v[d.id].toPrecision(6) : '')),
        ...D.map((d) => (Number.isFinite(g.z[d.id]) ? g.z[d.id] : '')),
        ...D.map((d) => (Number.isFinite(g.q[d.id]) ? +g.q[d.id].toPrecision(4) : ''))
      ])
    ]);
  }

  function cellsBlob(st) {
    const sampleRes = [...st.results.values()][0];
    if (!sampleRes) return new Blob([''], { type: 'text/csv' });
    const header = '\uFEFF' + ['plate', 'well', 'field', 'time', 'qc_excluded', 'cell_id', ...sampleRes.cols.map((c) => formatCol(st, c))].map(csvCell).join(',') + '\r\n';
    const chunks = [header];
    for (const f of st.fields) {
      const r = st.results.get(f.key);
      if (!r) continue;
      const ex = (st.excluded[f.key] || st.excluded[f.well] || st.qc[f.key].fail) ? 1 : 0;
      const pre = [f.plate, f.well, f.field, f.t, ex].map(csvCell).join(',');
      let buf = '';
      for (let i = 0; i < r.n; i++) {
        buf += pre + ',' + (i + 1);
        for (const colArr of r.data) {
          const val = colArr[i];
          buf += ',' + (Number.isFinite(val) ? +val.toPrecision(6) : '');
        }
        buf += '\r\n';
      }
      chunks.push(buf);
    }
    return new Blob(chunks, { type: 'text/csv;charset=utf-8' });
  }

  function workbookXLSX(st) {
    const s = st.summary, D = s.readouts, prim = D.find((d) => d.id === s.primary);
    const pm = s.zMetrics[s.primary];
    const execRows = [
      ['PhenoPilot HCI — Executive Analysis Summary'],
      ['Version', st.version],
      ['Analyzed At', st.finished || new Date().toISOString()],
      ['Question', st.input.goal],
      ['Instrument Format', st.instrument],
      ['Plate Format', st.format.name],
      ['Planner', st.planner],
      ['Primary Readout', prim ? prim.label : s.primary],
      ['Assay Z-prime', Number.isFinite(pm.zPrime) ? +pm.zPrime.toFixed(4) : 'N/A'],
      ['SSMD', Number.isFinite(pm.ssmd) ? +pm.ssmd.toFixed(4) : 'N/A'],
      ['Signal / Background', Number.isFinite(pm.sb) ? +pm.sb.toFixed(4) : 'N/A'],
      ['Selective Active Hits', s.hits.length],
      ['Cytotoxic Confounders', s.confoundedHits.length],
      ['Fields Passing Focus QC', `${st.qcStats.passedN} / ${st.fields.length}`],
      ['Dataset SHA-256', st.audit ? st.audit.datasetSha256 : ''],
      ['Recipe SHA-256', st.audit ? st.audit.recipeSha256 : ''],
      [],
      ['Key Findings', 'Evidence'],
      ...s.findings.map((f) => [f.text, f.evidence]),
      ...((s.recommendations && s.recommendations.length) ? [[], ['Next Experiment Advisor', 'Rationale'], ...s.recommendations.map((r) => [`[${r.category}] ${r.action}`, r.rationale])] : [])
    ];
    const wellRows = [
      ['Plate', 'Well', 'Role', 'Hit Class', 'Compound', 'Conc', 'Unit', 'Edge', 'Cells', ...D.map((d) => d.label), ...D.map((d) => `z: ${d.label}`), ...D.map((d) => `FDR q: ${d.label}`)],
      ...s.rows.map((g) => [
        g.plate, g.well, g.info.role, s.hitClasses[g.key] || '', g.info.compound, g.info.conc, st.concUnit, g.isEdge ? 'Yes' : 'No', g.cells,
        ...D.map((d) => (Number.isFinite(g.v[d.id]) ? +g.v[d.id].toPrecision(6) : '')),
        ...D.map((d) => (Number.isFinite(g.z[d.id]) ? g.z[d.id] : '')),
        ...D.map((d) => (Number.isFinite(g.q[d.id]) ? +g.q[d.id].toPrecision(4) : ''))
      ])
    ];
    const doseRows = [
      ['Compound', 'Fitted', 'EC50', 'CI 95% Low', 'CI 95% High', 'Unit', 'Hill Slope', 'R^2', 'N Wells', 'Notes'],
      ...s.fits.map((f) => [
        f.compound, f.ok ? 'Yes' : 'No',
        f.ok ? +f.ec50.toPrecision(4) : '', f.ok ? +f.ci[0].toPrecision(4) : '', f.ok ? +f.ci[1].toPrecision(4) : '',
        f.concUnit, f.ok ? +f.hill.toFixed(3) : '', Number.isFinite(f.r2) ? f.r2 : '', f.n, f.reason || 'Valid 4PL curve'
      ])
    ];
    const qcRows = [
      ['Well', 'Field', 'QC Status', 'Focus Score', 'Cell Count', 'Seg Score', 'Flags'],
      ...st.fields.map((f) => {
        const q = st.qc[f.key];
        return [f.well, f.field, q.fail ? 'EXCLUDED' : 'PASS', q.focus, q.count, q.score, q.flags.join(', ')];
      })
    ];
    const tourRows = [
      ['Rank', 'Method', 'Threshold Scale', 'Diameter px', 'Split', 'Total Score', 'Solidity', 'Consistency', 'Edge Align', 'Contrast', 'Plausibility', 'Avg Cells'],
      ...(st.tournament || []).map((t, i) => [
        i + 1, t.cfg.method, t.cfg.scale, t.cfg.diam, t.cfg.split,
        t.score.total, t.score.solidity, t.score.consistency, t.score.edgeAlign, t.score.contrast, t.score.plausibility, t.score.avgCount
      ])
    ];
    const logRows = [
      ['Timestamp', 'Agent', 'Severity', 'Decision', 'Evidence'],
      ...st.trace.map((t) => [t.at, t.agent, t.tone, t.text, t.evidence || ''])
    ];
    return buildXLSX([
      { name: 'Executive Summary', rows: execRows },
      { name: 'Well Results', rows: wellRows },
      { name: 'Dose Response', rows: doseRows },
      { name: 'Field QC', rows: qcRows },
      { name: 'Seg Tournament', rows: tourRows },
      { name: 'Agent Decision Log', rows: logRows }
    ]);
  }

  function recipeJSON(st) {
    const s = st.summary;
    return JSON.stringify({
      tool: 'PhenoPilot HCI',
      version: st.version,
      started: st.started,
      finished: st.finished,
      audit: st.audit || null,
      planner: st.planner,
      question: st.input.goal,
      location: st.input.location,
      instrument: st.instrument,
      format: st.format.name,
      pixelSize: st.pixelSize,
      zStep: st.zStep,
      channels: st.channels.map((c) => ({ id: c, name: st.label(c) })),
      recipe: st.recipe,
      critiqueAB: st.critiqueAB || [],
      customMetrics: st.customMetrics || [],
      plateMap: st.plateMap,
      concUnit: st.concUnit,
      verdicts: st.verdicts || {},
      reviewQueue: st.reviewQueue || [],
      qcSummary: st.qcStats,
      primaryReadout: s.primary,
      headline: s.headline,
      subAnswers: s.subAnswers || [],
      findings: s.findings,
      recommendations: s.recommendations || [],
      synergy: s.synergy || null,
      cellPainting: s.cellPainting || null,
      functional: s.functional || [],
      doseResponse: s.fits.map((f) => ({
        compound: f.compound, ok: f.ok, reason: f.reason,
        ec50: f.ok ? f.ec50 : undefined, ci95: f.ok ? f.ci : undefined, r2: f.r2, hill: f.hill
      })),
      trace: st.trace
    }, null, 2);
  }

  function htmlReport(st, svgs = []) {
    const s = st.summary;
    const prim = s.readouts.find((d) => d.id === s.primary);
    const pm = s.zMetrics[s.primary];
    const A = PP.agents.fmt;
    const top = (s.evalRows || s.rows).filter((g) => g.used.length).slice().sort((a, b) => Math.abs(b.z[s.primary] || 0) - Math.abs(a.z[s.primary] || 0)).slice(0, 25);
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PhenoPilot HCI — Executive Scientific Report</title>
<style>
body{font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#000;max-width:980px;margin:0 auto 32px;padding:0;background:#fff}
.hero{background:#8a0051;color:#fff;padding:24px 28px;border-bottom:8px solid #efab00}
.hero h1{font-size:24px;letter-spacing:-.02em;margin:0 0 6px;color:#fff}.hero .sub{color:#fff;font-size:13px;opacity:.95}
.body{padding:20px 28px}
h2{font-size:17px;margin:26px 0 10px;border-bottom:2px solid #8a0051;padding-bottom:5px;color:#000}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:16px 0}
.kpi{border:1px solid #e4c9d8;border-top:4px solid #8a0051;border-radius:6px;padding:10px 12px;background:#fff}
.kpi small{color:#000;display:block;font-size:11px;font-weight:700;text-transform:uppercase}
.kpi strong{font-size:22px;color:#000;font-variant-numeric:tabular-nums}
.sub-ans{display:grid;gap:8px;margin:12px 0}.sub-ans div{padding:9px 12px;border-left:4px solid #efab00;background:#fbf4f8}
table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{padding:6px 8px;border-bottom:1px solid #e4c9d8;text-align:left;color:#000}
th{background:#fbf4f8;font-weight:700}.n{text-align:right;font-variant-numeric:tabular-nums}
.warn{background:#efab00;color:#000;font-weight:700;padding:1px 6px;border-radius:3px}.ok{color:#8a0051;font-weight:700}
.fig{margin:14px 0;padding:12px;border:1px solid #e4c9d8;border-radius:6px;background:#fff}
.fig svg{max-width:100%;height:auto;display:block}
@media print{body{max-width:none}.fig{break-inside:avoid}}
</style></head><body>
<div class="hero">
  <h1>${esc(s.headline || (s.findings[0] ? s.findings[0].text : 'PhenoPilot HCI Report'))}</h1>
  <div class="sub"><strong>Question:</strong> ${esc(st.input.goal || 'Multi-parametric profiling')}<br>
  ${esc(st.instrument)} (${esc(st.format.name)}) &middot; ${st.wells.length} wells &middot; ${st.fields.length} fields &middot; ${esc(st.finished || '')} &middot; PhenoPilot HCI v${esc(st.version)}${st.audit ? ` &middot; SHA-256: ${esc(st.audit.datasetSha256.slice(0, 12))}` : ''} &middot; Research Use Only</div>
</div>
<div class="body">
<div class="kpis">
  <div class="kpi"><small>Assay Z&prime;</small><strong>${Number.isFinite(pm.zPrime) ? pm.zPrime.toFixed(2) : 'N/A'}</strong></div>
  <div class="kpi"><small>Selective Hits</small><strong>${s.hits.length}</strong></div>
  <div class="kpi"><small>Toxic Confounders</small><strong>${s.confoundedHits.length}</strong></div>
  <div class="kpi"><small>Focus QC Pass</small><strong>${st.qcStats.passedN}/${st.fields.length}</strong></div>
</div>
${(s.subAnswers && s.subAnswers.length > 1) ? `<h2>Multi-Part Question Breakdown</h2><div class="sub-ans">${s.subAnswers.map((a) => `<div><strong>${esc(a.topic)}:</strong> ${esc(a.text)}</div>`).join('')}</div>` : ''}
${st.narrative ? `<h2>Interpretation (${esc(st.planner)})</h2><p>${esc(st.narrative)}</p>` : ''}
<h2>Critic &amp; Analyst Findings</h2><ul>${s.findings.map((f) => `<li><span class="${f.tone === 'warn' ? 'warn' : f.tone === 'ok' ? 'ok' : ''}">${esc(f.text)}</span> ${esc(f.evidence)}</li>`).join('')}</ul>
${(s.recommendations && s.recommendations.length) ? `<h2>Autonomous Experimental Design Advisor</h2><div class="sub-ans">${s.recommendations.map((r) => `<div><strong>${esc(r.category)}:</strong> ${esc(r.action)}<br><small>${esc(r.rationale)}</small></div>`).join('')}</div>` : ''}
${(st.critiqueAB && st.critiqueAB.length) ? `<h2>Closed-Loop Self-Critique A/B Log</h2><ul>${st.critiqueAB.map((c) => `<li><strong>${c.adopted ? 'ADOPTED' : 'LOGGED'}:</strong> ${esc(c.diagnosis)} &mdash; ${esc(c.hypothesis)} (${c.beforeScore} &rarr; ${c.afterScore})</li>`).join('')}</ul>` : ''}
${svgs.map((f) => `<div class="fig"><h2 style="margin:0 0 8px;border:0;padding:0">${esc(f.title)}</h2>${f.html}</div>`).join('')}
<h2>Top Ranked Wells — ${esc(prim.label)}</h2>
<table><tr><th>Well</th><th>Compound</th><th>Dose</th><th>Class</th><th class="n">Value</th><th class="n">Robust z</th><th class="n">FDR q</th><th class="n">Cells</th></tr>
${top.map((g) => `<tr><td>${esc(g.well)}</td><td>${esc(g.info.compound || g.info.role)}</td><td>${g.info.conc !== null ? esc(g.info.conc + ' ' + st.concUnit) : ''}</td><td>${esc(s.hitClasses[g.key])}</td><td class="n">${A(g.v[s.primary])}</td><td class="n">${A(g.z[s.primary])}</td><td class="n">${Number.isFinite(g.q[s.primary]) ? g.q[s.primary].toExponential(1) : '—'}</td><td class="n">${Math.round(g.v.count || 0)}</td></tr>`).join('')}
</table>
<h2>Agent Provenance Trace</h2><ol>${st.trace.map((t) => `<li><strong>[${esc(t.agent)}]</strong> ${esc(t.text)}${t.evidence ? `<br><small>${esc(t.evidence).replace(/\n/g, '<br>')}</small>` : ''}</li>`).join('')}</ol>
</div></body></html>`;
  }

  PP.report = { esc, csvCell, toCSV, crc32, makeZip, buildXLSX, wellsCSV, cellsBlob, workbookXLSX, recipeJSON, htmlReport, formatCol };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
