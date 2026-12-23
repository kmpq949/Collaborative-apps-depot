/* Exports: CSV tables, run record, and a standalone HTML report. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // Text that a spreadsheet would run as a formula is prefixed; numbers are left alone.
  const cell = (v) => { if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''; let s = String(v === null || v === undefined ? '' : v); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = (rows) => '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n');

  const colName = (st, c) => { const [a, b] = c.split('|'); return b ? a.split('~').map(st.label).join('~') + ' ' + b : c; };
  function wells(st) {
    const s = st.summary, head = ['plate', 'well', 'time', 'role', 'compound', 'concentration', 'conc_unit', 'fields_used', 'fields_total', 'cells'];
    const D = s.readouts;
    return csv([[...head, ...D.map((d) => d.label + (d.unit ? ' (' + d.unit + ')' : '')), ...D.map((d) => 'z: ' + d.label)],
      ...s.rows.map((g) => [g.plate, g.well, g.t, g.info.role, g.info.compound, g.info.conc, st.concUnit, g.used.length, g.fields.length, g.cells, ...D.map((d) => g.v[d.id]), ...D.map((d) => g.z[d.id])])]);
  }
  function cells(st) { // Blob parts, so large plates do not build one giant string
    const any = [...st.results.values()][0], parts = ['\uFEFF' + ['plate', 'well', 'field', 'time', 'excluded', 'cell', ...any.cols.map((c) => colName(st, c))].map(cell).join(',') + '\r\n'];
    for (const f of st.fields) {
      const r = st.results.get(f.key); if (!r) continue;
      const pre = [f.plate, f.well, f.field, f.t, st.excluded[f.key] || st.excluded[f.well] || st.qc[f.key].fail ? 1 : 0].map(cell).join(','); let s = '';
      for (let i = 0; i < r.n; i++) { s += pre + ',' + (i + 1); for (const d of r.data) s += ',' + (Number.isFinite(d[i]) ? +d[i].toPrecision(6) : ''); s += '\r\n'; }
      parts.push(s);
    }
    return new Blob(parts, { type: 'text/csv' });
  }
  function record(st) {
    const s = st.summary;
    return JSON.stringify({ tool: 'HCI Image Agent', version: st.version, started: st.started, finished: st.finished, planner: st.planner, question: st.input.goal, location: st.input.location, instrument: st.instrument, channels: st.channels.map((c) => ({ id: c, name: st.label(c) })), wells: st.wells.length, fields: st.fields.length,
      recipe: st.recipe, plateMap: st.plateMap, concUnit: st.concUnit, excludedByUser: Object.keys(st.excluded), reviewQueue: (st.review || []).map((x) => ({ field: x.key, why: x.why, checkedByEye: !!(st.reviewed || {})[x.key], excluded: !!st.excluded[x.key] })), qc: Object.fromEntries(Object.entries(st.qc).filter(([, q]) => q.flags.length)), sampleFields: st.sample, primaryReadout: s.primary, findings: s.findings, mechanism: s.mech || undefined, kinetics: s.kinetics ? s.kinetics.map((k) => ({ name: k.name, ok: k.ok, halfTime: k.halfTime, plateau: k.plateau, r2: k.r2, points: k.points })) : undefined, doseResponse: s.fits.map((f) => ({ compound: f.compound, ok: f.ok, reason: f.reason, ec50: f.ok ? f.ec50 : undefined, ci95: f.ci, r2: f.r2 })), trace: st.trace }, null, 1);
  }
  function html(st, figs) {
    figs = figs || []; // the command-line version has no charts to embed
    const s = st.summary, D = s.readouts.find((d) => d.id === s.primary), A = HCI.agent.sig, top = s.rows.slice().sort((a, b) => Math.abs(b.z[s.primary] || 0) - Math.abs(a.z[s.primary] || 0)).slice(0, 25);
    return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Imaging report</title><style>body{font:16px/1.55 system-ui,sans-serif;color:#000;max-width:900px;margin:32px auto;padding:0 16px}h1{font-size:30px;line-height:1.1;background:#8a0051;color:#fff;border-bottom:8px solid #efab00;padding:24px;-webkit-print-color-adjust:exact;print-color-adjust:exact}h2{font-size:20px;margin-top:32px}small,.m{color:#000}table{border-collapse:collapse;font-size:14px;width:100%}td,th{padding:5px 8px;border-bottom:1px solid #e4c9d8;text-align:left}img,svg{max-width:100%;height:auto}.mat{display:grid;gap:2px;font-size:12px;max-width:520px}.mat b{display:grid;place-items:center;aspect-ratio:1;border-radius:3px;font-variant-numeric:tabular-nums}.mat span{display:grid;place-items:center;color:#444;font-size:11px}li{margin:8px 0}</style>
<h1>${esc(s.findings[0] ? s.findings[0].text : 'Imaging report')}</h1><p class="m">Question: ${esc(st.input.goal || 'none given')}<br>${esc(st.instrument)}; ${st.wells.length} wells, ${st.fields.length} fields. ${esc(st.finished)}. HCI Image Agent ${esc(st.version)}, planned by ${esc(st.planner)}. Research use only.</p>
${st.narrative ? `<h2>Interpretation by ${esc(st.planner)}</h2><p>${esc(st.narrative)}</p><small>Written by a language model from the summary table. Check it against the numbers below.</small>` : ''}
<h2>Findings</h2><ul>${s.findings.map((f) => `<li><b>${esc(f.text)}</b> ${esc(f.evidence)}</li>`).join('')}</ul>${figs.map((f) => `<h2>${esc(f.title)}</h2>${f.html}`).join('')}
<h2>Strongest wells: ${esc(D.label)}</h2><table><tr><th>Well<th>Treatment<th>Dose<th>Value<th>z<th>Cells</tr>${top.map((g) => `<tr><td>${esc(g.well)}<td>${esc(g.info.compound || g.info.role)}<td>${esc(g.info.conc === null ? '' : g.info.conc + ' ' + st.concUnit)}<td>${A(g.v[s.primary])}<td>${A(g.z[s.primary])}<td>${g.cells}</tr>`).join('')}</table>
${s.mech && s.mech.length ? `<h2>Closest reference mechanism</h2><p class="m">Each test compound's whole profile against the labelled reference compounds on this plate, by correlation. A match is only suggestive: two mechanisms can share a morphology.</p><table><tr><th>Compound<th>Closest reference<th>Mechanism<th>r<th>Next closest<th>r</tr>${s.mech.map((m) => `<tr><td>${esc(m.name)}<td>${esc(m.best.ref)}<td>${esc(m.best.moa || '')}<td>${A(m.best.r)}<td>${esc(m.second ? m.second.ref : '')}<td>${m.second ? A(m.second.r) : ''}</tr>`).join('')}</table>` : ''}
${s.kinetics && s.kinetics.length ? `<h2>Uptake over time</h2><table><tr><th>Treatment<th>Half-time<th>Plateau<th>At the first time point<th>Fit r²<th>Curve</tr>${s.kinetics.map((k) => `<tr><td>${esc(k.name)}<td>${k.ok ? A(k.halfTime) + ' ' + esc(st.timeUnit || 'frames') : esc(k.reason)}<td>${k.ok ? A(k.plateau) + '%' : ''}<td>${k.ok ? A(k.base) + '%' : ''}<td>${k.ok ? A(k.r2) : ''}<td>${k.points.map((q) => A(q[1])).join(' &rarr; ')}</tr>`).join('')}</table>` : ''}
<h2>What the agent did</h2><ol>${st.trace.filter((t) => t.phase !== 'conclude').map((t) => `<li>${esc(t.text)}${t.evidence ? `<br><small>${esc(t.evidence).replace(/\n/g, '<br>')}</small>` : ''}</li>`).join('')}</ol></html>`;
  }
  HCI.report = { wells, cells, record, html, esc, csv, cell, colName };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);
