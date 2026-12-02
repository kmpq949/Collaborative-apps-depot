/* PathwayForge — browser UI controller. */
(function () {
  'use strict';
  const PF = window.PathwayForge;
  const { Spec, Validator, Layout, Renderer, Prompt, Presets, Exporter } = PF;
  const $ = (id) => document.getElementById(id);
  const STORE = 'pathwayforge.v1';

  const state = {
    spec: null,
    parseErrors: [],
    validation: null,
    layout: null,
    positions: {}, // id -> {x,y} manual overrides
    zoom: 1,
    selected: null,
    audit: {},
  };

  // ------------------------------------------------------------- storage --
  function save() {
    try {
      localStorage.setItem(
        STORE,
        JSON.stringify({
          dsl: $('editor').value,
          positions: state.positions,
          journal: $('journal').value,
          fontSize: $('fontSize').value,
          audit: state.audit,
          brUrl: $('brUrl').value,
          brCitation: $('brCitation').value,
          theme: document.documentElement.dataset.theme || '',
        })
      );
    } catch (e) {
      /* storage unavailable — app still works */
    }
  }
  function load() {
    try {
      return JSON.parse(localStorage.getItem(STORE) || 'null');
    } catch (e) {
      return null;
    }
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 1800);
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  }
  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 500);
  }
  function slug() {
    return (state.spec ? state.spec.meta.title : 'figure').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'figure';
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to clipboard');
    } catch (e) {
      toast('Copy failed — select the text and copy manually');
    }
  }

  // ------------------------------------------------------------ pipeline --
  function specWithPositions() {
    const s = Spec.clone(state.spec);
    for (const n of s.nodes) {
      const p = state.positions[n.id];
      if (p) {
        n.x = p.x;
        n.y = p.y;
      }
    }
    return s;
  }

  function update() {
    const res = Spec.parseDSL($('editor').value);
    state.spec = res.spec;
    state.parseErrors = res.errors;
    if (res.spec.meta.journal && Spec.JOURNAL_PRESETS[res.spec.meta.journal] && !update._journalTouched) {
      $('journal').value = res.spec.meta.journal;
    }
    state.validation = Validator.validate(state.spec);
    renderFigure();
    renderValidation();
    renderPrompt();
    renderLegend();
    renderAudit();
    refreshQuickAdd();
    save();
  }

  function renderFigure() {
    const fontSize = Number($('fontSize').value) || 13;
    const s = specWithPositions();
    state.layout = Layout.layout(s, { fontSize });
    const svg = Renderer.render(s, {
      layout: state.layout,
      journal: $('journal').value,
      fontSize,
      showLegend: $('showLegend').checked,
      showTitle: $('showTitle').checked,
    });
    state.svg = svg;
    const c = $('canvas');
    c.innerHTML = svg.replace(/^<\?xml[^>]*>\s*/, '');
    const el = c.querySelector('svg');
    // Display at a comfortable on-screen size; exports keep physical mm size.
    el.setAttribute('width', state.layout.width);
    el.removeAttribute('height');
    el.style.height = 'auto';
    c.style.zoom = state.zoom;
    const uncited = new Set(state.validation.uncitedEdges);
    c.querySelectorAll('.pf-edge').forEach((g) => {
      if (uncited.has(g.dataset.id)) g.classList.add('flagged');
    });
    const flagged = new Set(state.validation.issues.filter((i) => i.node && i.severity !== 'info').map((i) => i.node));
    c.querySelectorAll('.pf-node').forEach((g) => {
      if (flagged.has(g.dataset.id)) g.classList.add('flagged');
      if (g.dataset.id === state.selected) g.classList.add('selected');
    });
    const v = state.validation;
    const st = $('status');
    const errs = v.counts.error + state.parseErrors.length;
    st.className = 'badge ' + (errs ? 'err' : v.publicationReady ? 'ok' : 'warn');
    st.textContent = errs ? `${errs} error(s)` : v.publicationReady ? 'Publication-ready spec' : `${v.counts.warning} warning(s)`;
  }

  function renderValidation() {
    const v = state.validation;
    const errs = v.counts.error + state.parseErrors.length;
    const r = $('readiness');
    r.className = 'readiness ' + (errs ? 'err' : v.publicationReady ? 'ok' : 'warn');
    r.innerHTML = errs
      ? `✖ Not ready — ${errs} blocking error(s)<small>Errors are scientific or structural problems that would produce a wrong figure.</small>`
      : v.publicationReady
        ? `✓ Specification is publication-ready<small>${state.spec.nodes.length} components · ${state.spec.edges.length} interactions · every interaction cited.</small>`
        : `▲ Review needed — ${v.counts.warning} warning(s)<small>Resolve evidence/compartment warnings before sending to BioRender.</small>`;
    const typo = Validator.checkTypography({ width: state.layout.width }, $('journal').value, Number($('fontSize').value) || 13);
    $('typo').innerHTML = typo ? `<span style="color:var(${typo.ok ? '--ok' : '--warn'})">${typo.ok ? '✓' : '▲'}</span> ${esc(typo.message)}` : '';
    const ul = $('issues');
    ul.innerHTML = '';
    for (const e of state.parseErrors) {
      const li = document.createElement('li');
      li.className = 'error';
      li.dataset.line = e.line;
      li.innerHTML = `<b>PARSE</b>Line ${e.line}: ${esc(e.message)}`;
      li.style.cursor = 'pointer';
      li.onclick = () => selectLine(e.line);
      ul.appendChild(li);
    }
    for (const i of v.issues) {
      const li = document.createElement('li');
      li.className = i.severity;
      li.innerHTML = `<b>${i.code}</b>${esc(i.message)}`;
      if (i.node) {
        li.dataset.node = i.node;
        li.onclick = () => selectNode(i.node);
      } else if (i.edge) {
        li.dataset.edge = i.edge;
        li.onclick = () => selectEdge(i.edge);
      }
      ul.appendChild(li);
    }
    if (!v.issues.length && !state.parseErrors.length) ul.innerHTML = '<li class="info">No issues found.</li>';
    $('parseErrors').innerHTML = state.parseErrors.map((e) => `<li class="error"><b>L${e.line}</b>${esc(e.message)}</li>`).join('');
  }

  function renderPrompt() {
    const r = Prompt.compileBioRenderPrompt(state.spec, { includeUncited: $('includeUncited').checked });
    $('prompt').value = r.text;
    $('promptStats').textContent = `${r.componentCount} components · ${r.interactionCount} interactions${
      r.excluded.length ? ` · ${r.excluded.length} uncited interaction(s) excluded` : ''
    } · ${r.text.length} characters`;
  }

  function renderLegend() {
    const r = Prompt.buildLegend(state.spec, { figureNumber: $('figNo').value || 1, biorenderCitation: $('brCitation').value.trim() });
    state.legendText = `${r.legend}\n\nReferences\n${r.references.join('\n')}`;
    $('legendOut').innerHTML = `<p>${esc(r.legend)}</p>${
      r.references.length ? `<strong>References</strong><ol>${r.references.map((x) => `<li>${esc(x.replace(/^\d+\.\s*/, ''))}</li>`).join('')}</ol>` : ''
    }`;
  }

  function renderAudit() {
    const items = Prompt.auditChecklist(state.spec);
    const host = $('auditList');
    host.innerHTML = '';
    let group = null;
    let done = 0;
    for (const it of items) {
      if (it.group !== group) {
        group = it.group;
        const h = document.createElement('h3');
        h.textContent = group;
        host.appendChild(h);
      }
      const lab = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!state.audit[it.id];
      if (cb.checked) done++;
      cb.onchange = () => {
        state.audit[it.id] = cb.checked;
        renderAuditProgress(items);
        save();
      };
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(it.text));
      host.appendChild(lab);
    }
    state.auditItems = items;
    renderAuditProgress(items);
  }
  function renderAuditProgress(items) {
    const done = items.filter((i) => state.audit[i.id]).length;
    $('auditProgress').firstElementChild.style.width = `${items.length ? (100 * done) / items.length : 0}%`;
    $('auditProgress').title = `${done}/${items.length} checked`;
  }

  // ------------------------------------------------------------ selection --
  function selectLine(lineNo) {
    const ta = $('editor');
    const lines = ta.value.split('\n');
    let start = 0;
    for (let i = 0; i < lineNo - 1; i++) start += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(start, start + (lines[lineNo - 1] || '').length);
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 18;
    ta.scrollTop = Math.max(0, (lineNo - 4) * lh);
  }
  function selectNode(id) {
    state.selected = id;
    const lines = $('editor').value.split('\n');
    const idx = lines.findIndex((l) => new RegExp('^\\s*node\\s+' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(l));
    if (idx >= 0) selectLine(idx + 1);
    renderFigure();
  }
  function selectEdge(eid) {
    const e = state.spec.edges.find((x) => x.id === eid);
    if (!e) return;
    const lines = $('editor').value.split('\n');
    const idx = lines.findIndex((l) => l.trim().startsWith(e.source + ' ') && l.includes(' ' + e.target));
    if (idx >= 0) selectLine(idx + 1);
  }

  // ----------------------------------------------------------------- drag --
  function setupDrag() {
    const c = $('canvas');
    let drag = null;
    c.addEventListener('pointerdown', (ev) => {
      const g = ev.target.closest('.pf-node');
      if (!g) return;
      const svg = c.querySelector('svg');
      const id = g.dataset.id;
      const p = state.layout.nodes.find((n) => n.id === id);
      const pt = toSvg(svg, ev);
      drag = { id, dx: pt.x - p.x, dy: pt.y - p.y, moved: false, svg };
      g.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    c.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const pt = toSvg(drag.svg, ev);
      const x = Math.round(pt.x - drag.dx);
      const y = Math.round(pt.y - drag.dy - (($('showTitle').checked && Number($('fontSize').value) * 2.4) || 0));
      state.positions[drag.id] = { x, y };
      drag.moved = true;
      renderFigure();
      drag.svg = c.querySelector('svg');
    });
    c.addEventListener('pointerup', () => {
      if (!drag) return;
      if (!drag.moved) selectNode(drag.id);
      else {
        save();
        renderValidation();
      }
      drag = null;
    });
  }
  function toSvg(svg, ev) {
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }

  // --------------------------------------------------------------- export --
  function exportSvg() {
    return Renderer.render(specWithPositions(), {
      layout: state.layout,
      journal: $('journal').value,
      fontSize: Number($('fontSize').value) || 13,
      showLegend: $('showLegend').checked,
      showTitle: $('showTitle').checked,
    });
  }
  function rasterize(dpi) {
    return new Promise((resolve, reject) => {
      const svg = exportSvg();
      const preset = Spec.JOURNAL_PRESETS[$('journal').value] || { widthMm: 183 };
      const vb = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
      const w = Number(vb[1]);
      const h = Number(vb[2]);
      const pxW = Exporter.pixelWidthFor(preset.widthMm, dpi);
      const pxH = Math.round((pxW * h) / w);
      if (pxW * pxH > 120e6) return reject(new Error('Image too large for this browser; use SVG or a lower dpi.'));
      const img = new Image();
      const sized = svg.replace(/ width="[^"]+" height="[^"]+"/, ` width="${pxW}" height="${pxH}"`);
      img.onload = () => {
        const cv = document.createElement('canvas');
        cv.width = pxW;
        cv.height = pxH;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, pxW, pxH);
        ctx.drawImage(img, 0, 0, pxW, pxH);
        resolve({ canvas: cv, pxW, pxH, widthMm: preset.widthMm });
      };
      img.onerror = () => reject(new Error('Could not rasterize SVG'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sized);
    });
  }
  async function doExport(kind) {
    const base = slug();
    try {
      if (kind === 'svg') download(`${base}.svg`, exportSvg(), 'image/svg+xml');
      else if (kind === 'json') download(`${base}.json`, JSON.stringify(specWithPositions(), null, 2), 'application/json');
      else if (kind === 'dsl') download(`${base}.pf`, Spec.toDSL(specWithPositions()));
      else if (kind === 'pdf') window.print();
      else if (kind.startsWith('png')) {
        const dpi = Number(kind.slice(3));
        const r = await rasterize(dpi);
        const blob = await new Promise((res) => r.canvas.toBlob(res, 'image/png'));
        const bytes = Exporter.setPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi);
        download(`${base}-${dpi}dpi.png`, new Blob([bytes], { type: 'image/png' }));
        $('exportInfo').textContent = `PNG ${r.pxW}×${r.pxH} px = ${r.widthMm} mm at ${dpi} dpi.`;
      } else if (kind.startsWith('tif')) {
        const dpi = Number(kind.slice(3));
        const r = await rasterize(dpi);
        const data = r.canvas.getContext('2d').getImageData(0, 0, r.pxW, r.pxH).data;
        download(`${base}-${dpi}dpi.tif`, new Blob([Exporter.encodeTiff(data, r.pxW, r.pxH, dpi)], { type: 'image/tiff' }));
        $('exportInfo').textContent = `TIFF ${r.pxW}×${r.pxH} px (RGB, uncompressed) = ${r.widthMm} mm at ${dpi} dpi.`;
      }
      toast('Export ready');
    } catch (e) {
      toast(e.message);
    }
  }

  function auditReport() {
    const items = state.auditItems || [];
    const done = items.filter((i) => state.audit[i.id]).length;
    const v = state.validation;
    const lines = [
      `# Figure audit — ${state.spec.meta.title}`,
      '',
      `- Date: ${new Date().toISOString().slice(0, 10)}`,
      `- BioRender figure: ${$('brUrl').value || '(not recorded)'}`,
      `- Specification: ${state.spec.nodes.length} components, ${state.spec.edges.length} interactions`,
      `- Validator: ${v.counts.error} error(s), ${v.counts.warning} warning(s), ${v.counts.info} note(s)`,
      `- Checklist: ${done}/${items.length} items confirmed`,
      '',
      '## Checklist',
      '',
      ...items.map((i) => `- [${state.audit[i.id] ? 'x' : ' '}] (${i.group}) ${i.text}`),
      '',
      '## Figure legend',
      '',
      state.legendText,
      '',
      '## Specification',
      '',
      '```',
      Spec.toDSL(specWithPositions()).trim(),
      '```',
    ];
    return lines.join('\n') + '\n';
  }

  async function verifyPmids() {
    const ids = [...new Set(Spec.citedEvidence(state.spec).filter((e) => e.startsWith('PMID:')).map((e) => e.slice(5)))];
    const ul = $('pmidResults');
    if (!ids.length) {
      ul.innerHTML = '<li class="info">No PMIDs cited.</li>';
      return;
    }
    ul.innerHTML = '<li class="info">Querying NCBI E-utilities…</li>';
    try {
      const r = await fetch(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}`);
      const j = await r.json();
      ul.innerHTML = ids
        .map((id) => {
          const d = j.result && j.result[id];
          if (!d || d.error) return `<li class="error"><b>PMID:${id}</b>not found in PubMed</li>`;
          return `<li class="info"><b>PMID:${id}</b>${esc(d.title)} — <i>${esc(d.source)}</i> ${esc(d.pubdate || '')}</li>`;
        })
        .join('');
    } catch (e) {
      ul.innerHTML = '<li class="warning"><b>OFFLINE</b>Could not reach NCBI from this browser. Use the Claude agent (PubMed connector) to verify.</li>';
    }
  }

  // ------------------------------------------------------------ quick add --
  function refreshQuickAdd() {
    const opts = state.spec.nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.id)} — ${esc(n.label)}</option>`).join('');
    const src = $('addEdgeSrc');
    const tgt = $('addEdgeTgt');
    const sv = src.value;
    const tv = tgt.value;
    src.innerHTML = opts;
    tgt.innerHTML = opts;
    if (sv) src.value = sv;
    if (tv) tgt.value = tv;
  }
  function appendLine(line) {
    const ta = $('editor');
    ta.value = ta.value.replace(/\s*$/, '\n') + line + '\n';
    update();
  }

  // ----------------------------------------------------------------- init --
  function init() {
    // selects
    $('journal').innerHTML = Object.entries(Spec.JOURNAL_PRESETS)
      .map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`)
      .join('');
    const cats = {};
    for (const p of Presets.PRESETS) (cats[p.category] = cats[p.category] || []).push(p);
    $('presetSelect').innerHTML = Object.entries(cats)
      .map(([c, ps]) => `<optgroup label="${esc(c)}">${ps.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</optgroup>`)
      .join('');
    $('addNodeType').innerHTML = Object.entries(Spec.NODE_TYPES).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('');
    $('addNodeType').value = 'protein';
    $('addNodeComp').innerHTML = Object.entries(Spec.COMPARTMENTS).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('');
    $('addNodeComp').value = 'cytoplasm';
    $('addEdgeOp').innerHTML = Object.entries(Spec.EDGE_TYPES).map(([k, v]) => `<option value="${v.op}">${esc(v.symbol + '  ' + v.name)}</option>`).join('');
    $('addEdgeOp').value = '->';
    $('vocab').innerHTML =
      `<p><b>Types:</b> ${Object.keys(Spec.NODE_TYPES).join(', ')}</p><p><b>Compartments:</b> ${Object.keys(Spec.COMPARTMENTS).join(', ')}</p>` +
      `<p><b>Evidence:</b> PMID:…, DOI:10…, PMC:PMC…, Reactome:R-HSA-…, KEGG:hsa04010, WP:WP…, UniProt:…, Protocol:…, Internal:…</p>`;

    const saved = load();
    if (saved && saved.dsl) {
      $('editor').value = saved.dsl;
      state.positions = saved.positions || {};
      state.audit = saved.audit || {};
      if (saved.journal) {
        $('journal').value = saved.journal;
        update._journalTouched = true;
      }
      if (saved.fontSize) $('fontSize').value = saved.fontSize;
      $('brUrl').value = saved.brUrl || '';
      $('brCitation').value = saved.brCitation || '';
      if (saved.theme) document.documentElement.dataset.theme = saved.theme;
    } else {
      $('editor').value = Presets.PRESETS[0].dsl;
    }

    // events
    let t = null;
    $('editor').addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(update, 250);
    });
    $('loadPreset').onclick = () => {
      const p = Presets.PRESETS.find((x) => x.id === $('presetSelect').value);
      if (!p) return;
      if ($('editor').value.trim() && !confirm(`Replace the current specification with "${p.name}"?`)) return;
      $('editor').value = p.dsl;
      state.positions = {};
      state.audit = {};
      update._journalTouched = false;
      update();
      toast(`Loaded: ${p.name}`);
    };
    $('newPathway').onclick = () => {
      if ($('editor').value.trim() && !confirm('Start a new, empty pathway?')) return;
      $('editor').value =
        'title: My pathway\ntype: pathway\nspecies: human\njournal: nature-double\n\nnode LIG ligand @extracellular "Ligand"\nnode REC receptor @membrane "Receptor"\n\nLIG -> REC [PMID:]\n';
      state.positions = {};
      state.audit = {};
      update();
    };
    $('newWorkflow').onclick = () => {
      if ($('editor').value.trim() && !confirm('Start a new, empty workflow?')) return;
      $('editor').value = 'title: My workflow\ntype: workflow\njournal: nature-double\n\nnode S1 sample "Sample"\nnode S2 step "Processing"\nnode S3 data "Analysis"\n\nS1 -> S2\nS2 -> S3\n';
      state.positions = {};
      state.audit = {};
      update();
    };
    $('importBtn').onclick = () => $('importFile').click();
    $('importFile').onchange = async (ev) => {
      const f = ev.target.files[0];
      if (!f) return;
      const text = await f.text();
      $('editor').value = text.trim().startsWith('{') ? Spec.toDSL(JSON.parse(text)) : text;
      state.positions = {};
      update();
      toast(`Imported ${f.name}`);
      ev.target.value = '';
    };
    ['fontSize', 'showLegend', 'showTitle'].forEach((id) => $(id).addEventListener('change', update));
    $('journal').addEventListener('change', () => {
      update._journalTouched = true;
      update();
    });
    $('includeUncited').addEventListener('change', renderPrompt);
    $('figNo').addEventListener('input', renderLegend);
    $('brCitation').addEventListener('input', () => {
      renderLegend();
      save();
    });
    $('brUrl').addEventListener('input', save);
    $('copyPrompt').onclick = () => copy($('prompt').value);
    $('downloadPrompt').onclick = () => download(`${slug()}.biorender-prompt.txt`, $('prompt').value);
    $('copyLegend').onclick = () => copy(state.legendText);
    $('exportAudit').onclick = () => download(`${slug()}.audit.md`, auditReport(), 'text/markdown');
    $('clearAudit').onclick = () => {
      state.audit = {};
      renderAudit();
      save();
    };
    $('verifyPmids').onclick = verifyPmids;
    document.querySelectorAll('[data-export]').forEach((b) => (b.onclick = () => doExport(b.dataset.export)));
    document.querySelectorAll('.tabs button').forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
        document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('hidden', x.id !== 'tab-' + b.dataset.tab));
      };
    });
    $('zoomIn').onclick = () => setZoom(state.zoom * 1.2);
    $('zoomOut').onclick = () => setZoom(state.zoom / 1.2);
    $('zoomFit').onclick = fitZoom;
    $('resetPos').onclick = () => {
      state.positions = {};
      update();
    };
    $('themeBtn').onclick = () => {
      const cur = document.documentElement.dataset.theme;
      const dark = cur ? cur === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.dataset.theme = dark ? 'light' : 'dark';
      save();
    };
    $('addNode').onsubmit = (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const id = String(f.get('id')).trim().replace(/\s+/g, '_');
      if (!id) return;
      const label = String(f.get('label') || id).trim() || id;
      const sym = String(f.get('symbol') || '').trim();
      appendLine(`node ${id} ${f.get('type')} @${f.get('compartment')} "${label.replace(/"/g, "'")}"${sym ? ' symbol=' + sym : ''}`);
      ev.target.reset();
      $('addNodeType').value = 'protein';
      $('addNodeComp').value = 'cytoplasm';
    };
    $('addEdge').onsubmit = (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const lab = String(f.get('label') || '').trim();
      const evid = String(f.get('evidence') || '').trim();
      appendLine(`${f.get('source')} ${f.get('op')} ${f.get('target')}${lab ? ` "${lab.replace(/"/g, "'")}"` : ''}${evid ? ` [${evid}]` : ''}`);
      ev.target.querySelector('[name=label]').value = '';
      ev.target.querySelector('[name=evidence]').value = '';
    };
    setupDrag();
    update();
    fitZoom();
  }

  function setZoom(z) {
    state.zoom = Math.max(0.25, Math.min(3, z));
    $('canvas').style.zoom = state.zoom;
  }
  function fitZoom() {
    const wrap = $('canvasWrap');
    if (!state.layout) return;
    setZoom(Math.min(1.4, (wrap.clientWidth - 34) / state.layout.width));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
