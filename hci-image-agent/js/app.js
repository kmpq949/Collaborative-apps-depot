(function () {
  'use strict';
  const H = window.HCI, $ = (id) => document.getElementById(id), esc = H.report.esc, sig = H.agent.sig;
  window.HCI_EMBEDDED = !!window.claude;
  let model = null, agent = null, st = null, demo = null, cur = 0, view = null, on = {}, busy = false, viewTicket = 0, preview = null, savedRecipe = null, downloads = null, lastInput = null, stratum = '';

  // ---------------------------------------------------------------- worker pool (falls back to the page itself)
  class Pool {
    constructor() { this.q = []; this.w = []; this.jobs = new Map(); this.n = 0; this.ok = true; const k = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1)); try { for (let i = 0; i < k; i++) this.add(); } catch (e) { this.ok = false; } }
    add() {
      const w = new Worker('js/worker.js?v=13'); w.job = null;
      w.onmessage = (e) => { const j = w.job; w.job = null; w.warm = true; if (e.data.error) j.no(new Error(e.data.error)); else j.ok(e.data.result); this.next(); };
      w.onerror = (e) => { e.preventDefault(); const j = w.job; w.job = null; this.w = this.w.filter((x) => x !== w); w.terminate(); if (j) { if (w.warm) { j.no(new Error('A worker ran out of memory or crashed')); try { this.add(); } catch (x) { /* fewer workers */ } } else this.q.unshift(j); } if (!this.w.length) this.ok = false; this.next(); };
      this.w.push(w);
    }
    /** Drop everything still waiting. Jobs already on a worker finish and are ignored. */
    clear() { for (const j of this.q.splice(0)) j.no(Object.assign(new Error('Stopped'), { stopped: true })); }
    run(job, skip) { return new Promise((ok, no) => { this.q.push({ job, ok, no, skip }); this.next(); }); }
    next() {
      if (!this.ok) { this.local(); return; }
      for (const w of this.limit ? this.w.slice(0, this.limit) : this.w) { if (w.job) continue; let j; do { j = this.q.shift(); if (j && j.skip && j.skip()) { j.ok(null); j.dead = true; } } while (j && j.dead); if (!j) return; w.job = j; try { w.postMessage({ id: ++this.n, job: j.job }); } catch (e) { w.job = null; j.no(e); } }
    }
    async local() { if (this.running) return; this.running = true; while (this.q.length) { const j = this.q.shift(); if (j.skip && j.skip()) { j.ok(null); continue; } await new Promise((r) => setTimeout(r)); try { j.ok(await H.measure.handle(j.job)); } catch (e) { j.no(e); } } this.running = false; }
  }
  const pool = new Pool();

  // ---------------------------------------------------------------- messages and progress
  function say(text, err, extra) { const m = $('msg'); m.hidden = !text; m.className = 'msg' + (err ? ' err' : ''); m.textContent = text || ''; if (extra) m.appendChild(extra); }
  const PH = ['survey', 'look', 'plan', 'measure', 'check', 'conclude'];
  function phase(p) { const i = p === 'done' ? 9 : PH.indexOf(p); [...$('steps').children].forEach((li, k) => (li.className = k === i ? 'on' : k < i ? 'did' : '')); if (p === 'done') $('prog').textContent = 'Finished'; else if (i >= 0) $('prog').textContent = ['Reading file names', 'Looking at sample fields', 'Trying ways to find cells', 'Measuring', 'Checking its own work', 'Comparing wells'][i]; }
  function setBusy(b) { busy = b; $('go').disabled = $('demo').disabled = $('aAll').disabled = b; $('stop').hidden = !b; }
  function logRow(e) { const li = document.createElement('li'), b = document.createElement('b'); b.textContent = e.text; if (e.tone === 'warn') { const t = document.createElement('span'); t.className = 'tag warn'; t.textContent = 'Check this'; li.appendChild(t); } li.appendChild(b); if (e.evidence) { const s = document.createElement('small'); s.textContent = e.evidence; li.appendChild(s); } $('trace').appendChild(li); }

  // ---------------------------------------------------------------- running
  async function settings(src) {
    const out = { entries: src.entries, xml: src.xml, goal: $('goal').value.trim(), plateMap: {}, concUnit: '', channelNames: {} };
    const f = $('map').files[0], text = f ? await f.text() : src.plateMapText;
    if (text) { const m = H.layout.parsePlateMap(text); out.plateMap = m.map; out.concUnit = m.concUnit; if (m.bad.length) say(`${m.bad.length} plate map rows have no valid well and were ignored.`); }
    for (const [id, role] of [['neg', 'neg'], ['pos', 'pos']]) for (const w of H.layout.parseWellList($(id).value)) out.plateMap[w] = Object.assign({ compound: '', conc: null }, out.plateMap[w], { role });
    for (const p of $('names').value.split(/[,;]/)) { const i = p.indexOf('='); if (i > 0) out.channelNames[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
    if (+$('zstep').value > 0) out.zStep = +$('zstep').value; if (+$('px').value > 0) out.pixelSize = +$('px').value; out.depth = $('depth').value; out.even = $('even').checked;
    if (+$('diam').value > 0) out.diameter = +$('diam').value;
    if ($('dcOn').value) out.deconv = { strength: $('dcOn').value, na: +$('dcNa').value || null, confocal: $('dcType').value ? $('dcType').value === 'confocal' : null, medium: $('dcMed').value || null, spots: $('dcSpots').checked };
    if (savedRecipe) out.recipe = savedRecipe;
    return out;
  }
  let turn = 0; // goes up with every new run or stop, so anything older knows to give up
  function halt() { turn++; if (agent) { agent.stop(); if (agent.release) agent.release(); } agent = null; pool.clear(); $('gate').hidden = true; if (!st || !st.summary) { st = null; $('sView').hidden = true; } setBusy(false); $('prog').textContent = 'Stopped'; }
  async function start(input, where) {
    turn++; setBusy(true); $('trace').textContent = ''; $('lead').textContent = ''; $('sub').textContent = ''; preview = null; view = null; st = null; cur = 0;
    for (const s of ['sView', 'sCurve', 'sDist', 'sSyn', 'sDose', 'sRank', 'sPca', 'sTab', 'sPlate', 'sFind', 'sTalk', 'sOut']) $(s).hidden = true;
    lastInput = Object.assign({}, input, { location: where });
    const mine = (agent = new H.agent.Agent({
      pool, model: $('useModel').checked && model ? model : null,
      approve: $('pause').checked || $('dcOn').value ? (R) => !$('pause').checked && !R.deconv ? Promise.resolve(true) :  new Promise((ok) => { phase('plan'); $('prog').textContent = 'Waiting for you'; $('gate').hidden = false; $('gateText').textContent = `${R.mode === 'bf' ? 'Organoid outlines from ' + mine.state.label(R.segChannel) + '.' : R.mode === '3d' ? 'True 3D, outline and nuclei from ' + mine.state.label(R.segChannel) + '.' : `Nuclei from ${mine.state.label(R.segChannel)} at about ${Math.round(R.diam)} px, self-score ${Math.round(100 * R.score)} of 100.`} Planned: ${R.analyses.join(', ')}. ${R.deconv && H.deconv.shows(R).length ? 'Untick Deconvolved under the image to compare with the original. Continue if the structures look real, not speckled or ringed. ' : ''}The reasons are in the log.`; const done = (v) => { $('gate').hidden = true; ok(v); }; $('gateYes').onclick = () => done(true); $('gateNo').onclick = () => done(false); mine.release = () => done(false); }) : null,
      emit: (k, e) => {
        if (agent !== mine) return;
        if (k === 'phase') phase(e); else if (k === 'log') { if (e.phase !== 'conclude' || /language model/.test(e.text)) logRow(e); }
        else if (k === 'plan') { st = mine.state; st.qc = st.qc || {}; $('sView').hidden = false; cur = 0; setAdjust(); channelTicks(); show(); }
        else if (k === 'progress') { const left = e.done > 3 ? Math.round((e.ms / e.done) * (e.total - e.done) / 1000) : null; $('prog').textContent = `Measured ${e.done} of ${e.total} fields${left ? ', about ' + (left > 90 ? Math.round(left / 60) + ' min' : left + ' s') + ' left' : ''}`; }
      }
    }));
    try { st = await mine.run(lastInput); if (agent === mine) { const h = st.summary.hits[0]; if (h) { const g = st.summary.rows.find((r) => r.key === h); cur = Math.max(0, st.fields.findIndex((f) => f.key === g.fields[0])); stratum = g.plate + '|' + g.t; } st.keepRo = false; render(); } }
    catch (e) { if (agent === mine) { if (e.stopped) $('prog').textContent = 'Stopped'; else { $('prog').textContent = 'Could not finish'; say(e.message, true); } st = st && st.summary ? st : null; if (!st) $('sView').hidden = true; } }
    if (agent === mine) setBusy(false);
  }
  async function begin(getSource, where) {
    if (busy) halt(); const my = ++turn; say(''); demo = null; setBusy(true); phase('survey');
    try { const src = await getSource(); const input = await settings(src); if (my !== turn) return; await start(input, where); }
    catch (e) { if (my !== turn) return; setBusy(false); $('prog').textContent = 'Could not start'; let x = null; if (e.needsCompanion) { x = document.createElement('div'); x.innerHTML = `<p style="margin-top:8px">Two ways to open it:</p><p><b>Quickest:</b> press Choose folder. Network drives mounted on this computer work too.</p><p><b>For typed paths and private S3:</b> download the repository and run the companion, then use the link it prints.</p><pre>python3 bridge.py --root "/path/to/plates"\npython3 bridge.py --s3 my-bucket/plates</pre>`; } say(e.message, true, x); }
  }
  $('ask').onsubmit = (e) => { e.preventDefault(); const loc = $('loc').value.trim(); if (!loc) { if (lastInput && !demo) return start(Object.assign({}, lastInput, { goal: $('goal').value.trim() }), lastInput.location); say('Give a location, or choose a folder.', true); return; } begin(() => H.sources.resolve(loc, (t) => say(t)), loc); };
  $('pickDir').onclick = () => $('dir').click(); $('pickFiles').onclick = () => $('files').click();
  for (const id of ['dir', 'files']) $(id).onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) { $('loc').value = ''; begin(() => H.sources.fromFiles(f), (f[0].webkitRelativePath || f[0].name).split('/')[0]); } };
  addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
  addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('drop'); if (e.dataTransfer.items.length) { const p = H.sources.fromDrop(e.dataTransfer.items); p.catch(() => {}); begin(() => p, 'dropped files'); } });
  $('stop').onclick = halt;
  $('recipe').onchange = async (e) => { savedRecipe = null; const f = e.target.files[0]; if (!f) return; try { const j = JSON.parse(await f.text()), r = j.recipe; if (!r || !r.segChannel || !r.seg || !(r.diam > 0) || !Array.isArray(r.spots) || !r.offsets || !r.body) throw 0; savedRecipe = r; say('Saved settings loaded. The next run will use them unchanged.'); } catch (x) { say('That file is not a run file from this tool.', true); e.target.value = ''; } };
  async function runDemo(kind = 'dataset') {
    if (busy) return; const my = ++turn; setBusy(true); say(''); savedRecipe = null; $('recipe').value = ''; $('trace').textContent = ''; phase('survey');
    const d = await H.demo[kind]((p) => { if (my !== turn) throw new Error('Stopped'); $('prog').textContent = `Drawing the synthetic demo plate, ${Math.round(100 * p)}%`; }).catch((e) => { if (my === turn) throw e; });
    if (my !== turn) return;
    demo = d; $('loc').value = ''; $('goal').value = d.goal;
    await start({ entries: d.entries, goal: d.goal, plateMap: d.plateMap, concUnit: d.concUnit, channelNames: d.channelNames, xml: d.xml }, 'Synthetic demo plate');
  }
  $('demo').onchange = () => { const k = $('demo').value; $('demo').value = ''; if (k) runDemo(k); };

  // ---------------------------------------------------------------- results
  const tipEl = $('tip');
  function tip(e, text) { if (!text) { tipEl.hidden = true; return; } tipEl.textContent = text; tipEl.hidden = false; const w = tipEl.offsetWidth, x = Math.min(innerWidth - w - 8, Math.max(8, e.clientX - w / 2)); tipEl.style.left = x + 'px'; tipEl.style.top = Math.max(8, e.clientY - tipEl.offsetHeight - 14) + 'px'; }
  document.addEventListener('pointerover', (e) => { const t = e.target.closest && e.target.closest('[data-tip]'); tip(e, t && t.dataset.tip); });
  const what = (g) => (g.info.compound || { neg: 'negative control', pos: 'positive control', sample: '' }[g.info.role]) + (g.info.conc === null || g.info.conc === undefined ? '' : ` ${g.info.conc} ${st.concUnit}`);
  const shown = () => $('ro').value || st.summary.primary;
  const inStratum = (g) => g.plate + '|' + g.t === stratum;
  const ro = (id) => st.summary.readouts.find((d) => d.id === id);
  const tipFor = (g, id) => `${g.well}${what(g).trim() ? '  ' + what(g).trim() : ''}\n${ro(id).label}: ${sig(g.v[id])} ${ro(id).unit}\nz ${sig(g.z[id])}, ${g.cells} cells`;

  function render() {
    const s = st.summary;
    for (const x of ['sPlate', 'sFind', 'sTab', 'sOut', 'sView']) $(x).hidden = false;
    $('lead').textContent = s.findings[0] ? s.findings[0].text : 'Finished';
    $('sub').textContent = (demo ? `Synthetic demo data. ` : '') + (s.findings[0] && s.findings[0].evidence || '') + (demo ? ' ' + demo.note : '');
    const opts = s.readouts.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join(''), keep = shownKeep(s); $('ro').innerHTML = opts; $('ro').value = keep;
    const strata = [...new Set(s.rows.map((g) => g.plate + '|' + g.t))]; if (!strata.includes(stratum)) stratum = strata[0];
    $('strat').hidden = strata.length < 2; $('strat').innerHTML = strata.map((k) => { const i = k.lastIndexOf('|'); return `<option value="${esc(k)}">${esc(k.slice(0, i).split('/').pop())}${st.times.length > 1 ? ', time ' + esc(k.slice(i + 1)) : ''}</option>`; }).join(''); $('strat').value = stratum;
    $('finds').innerHTML = s.findings.slice(1).map((f) => `<li>${f.tone === 'warn' ? '<span class="tag warn">Check this</span>' : ''}<b>${esc(f.text)}</b><small>${esc(f.evidence)}</small></li>`).join(''); $('sFind').hidden = s.findings.length < 2;
    $('sTalk').hidden = !(model && $('useModel').checked); if (!$('sTalk').hidden) { $('talkT').textContent = 'Interpretation by ' + model.name; $('narr').textContent = st.narrative || ''; }
    drawPlate(); drawCurve(); drawDist(); drawSyn(); drawDose(); drawRank(); drawPca(); drawTable(); drawReview(); show();
  }
  const shownKeep = (s) => { const v = $('ro').value; return st.keepRo && s.readouts.some((d) => d.id === v) ? v : s.primary; };
  $('ro').onchange = () => { st.keepRo = true; st.primaryOverride = $('ro').value; H.agent.summarise(st); render(); };
  $('strat').onchange = () => { stratum = $('strat').value; drawPlate(); drawRank(); };

  function mix(z) { const t = Math.max(-1, Math.min(1, z / 6)); return `color-mix(in oklab, var(${t < 0 ? '--c0' : '--c2'}) ${Math.round(Math.abs(t) * 100)}%, var(--c1))`; }
  function drawPlate() {
    const id = shown(), gs = st.summary.rows.filter(inStratum), f = st.format, el = $('plate'), hasZ = gs.some((g) => Number.isFinite(g.z[id])), by = new Map(gs.map((g) => [g.well, g]));
    const sel = st.fields[cur] && st.fields[cur].well;
    const btn = (g) => { const z = g.z[id], ok = g.used.length, vals = gs.map((x) => x.v[id]).filter(Number.isFinite), lo = Math.min(...vals), hi = Math.max(...vals), t = hasZ ? z : (12 * (g.v[id] - lo)) / (hi - lo || 1) - 6; return `<button data-w="${esc(g.well)}" class="${g.info.role} ${ok ? '' : 'off'} ${g.well === sel ? 'sel' : ''}" style="${ok && Number.isFinite(t) ? `background:${mix(t)};color:${t > 2.5 ? '#fff' : 'var(--ink)'}` : ''}" aria-label="${esc(tipFor(g, id))}" data-tip="${esc(tipFor(g, id))}"></button>`; };
    if (f) {
      let h = `<div class="plate" style="grid-template-columns:${f.cols > 12 ? 18 : 22}px repeat(${f.cols},minmax(0,1fr))"><span></span>`;
      for (let c = 1; c <= f.cols; c++) h += `<span>${f.cols > 12 && c % 2 === 0 ? '' : c}</span>`;
      for (let r = 1; r <= f.rows; r++) { h += `<span>${H.layout.rowName(r)}</span>`; for (let c = 1; c <= f.cols; c++) { const g = by.get(H.layout.well(r, c)); h += g ? btn(g) : '<span class="e"></span>'; } }
      el.innerHTML = h + '</div>';
    } else el.innerHTML = `<div class="row">${gs.map((g) => `<button data-w="${esc(g.well)}" data-tip="${esc(tipFor(g, id))}">${esc(g.well.slice(0, 24))}</button>`).join('')}</div>`;
    $('key').innerHTML = (hasZ ? `z -6 <i></i> +6` : `lowest <i></i> highest`) + (gs.some((g) => g.info.role === 'neg') ? '<span>○ negative</span>' : '') + (gs.some((g) => g.info.role === 'pos') ? '<span>● positive</span>' : '') + (gs.some((g) => !g.used.length) ? '<span>hatched: no usable field</span>' : '');
  }
  $('plate').onclick = (e) => { const b = e.target.closest('[data-w]'); if (b) goto(b.dataset.w); };
  function goto(w) { const i = st.fields.findIndex((f) => f.well === w && f.plate + '|' + f.t === stratum); if (i >= 0) { cur = i; preview = null; show(); drawPlate(); drawDist(); } }

  const nice = (lo, hi, n) => { const s0 = (hi - lo) / n || 1, p = Math.pow(10, Math.floor(Math.log10(s0))), k = [1, 2, 5, 10].find((m) => m * p >= s0) * p, out = []; for (let v = Math.ceil(lo / k - 1e-9) * k; v <= hi + 1e-9; v += k) out.push(+v.toPrecision(8)); return out; };
  function frame(W, Ht, x0, x1, y0, y1, xt, yt, xl, yl, fx) {
    const m = { l: 52, r: 12, t: 12, b: 40 }, X = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * (W - m.l - m.r), Y = (v) => Ht - m.b - ((v - y0) / (y1 - y0 || 1)) * (Ht - m.t - m.b);
    return { X, Y, base: yt.map((v) => `<line class="ax" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${sig(v)}</text>`).join('') + xt.map((v) => `<text x="${X(v)}" y="${Ht - m.b + 17}" text-anchor="middle">${fx ? fx(v) : sig(v)}</text>`).join('') + `<text x="${(W + m.l) / 2}" y="${Ht - 4}" text-anchor="middle">${esc(xl)}</text>` };
  }
  const mark = (x, y, role, t, w) => { const a = `data-tip="${esc(t)}" ${w ? `data-w="${esc(w)}"` : ''} style="cursor:pointer"`; return `<g ${a}><circle cx="${x}" cy="${y}" r="12" fill="transparent"/>` + (role === 'pos' ? `<rect x="${x - 4.5}" y="${y - 4.5}" width="9" height="9" transform="rotate(45 ${x} ${y})" fill="var(--pos)" stroke="var(--mul)" stroke-width="1.5"/>` : role === 'neg' ? `<circle cx="${x}" cy="${y}" r="4.5" fill="var(--bg)" stroke="var(--neg)" stroke-width="2"/>` : `<circle cx="${x}" cy="${y}" r="5" fill="var(--sample)" stroke="var(--bg)" stroke-width="1.5"/>`) + '</g>'; };
  const roleKey = (rs) => rs.map((r) => `<svg width="14" height="14" aria-hidden="true">${mark(7, 7, r, '')}</svg>${{ sample: 'test', neg: 'negative control', pos: 'positive control' }[r]}`).join(' ');

  function doseSvg(f, W) {
    const s = st.summary, Ht = 230, pts = f.points || s.rows.filter((g) => g.info.compound === f.compound && g.info.conc > 0 && g.used.length).map((g) => [g.info.conc, g.v[s.primary]]);
    const P = pts.filter((p) => Number.isFinite(p[1])); if (!P.length) return '';
    const all = s.rows.filter((g) => g.used.length).map((g) => g.v[s.primary]).filter(Number.isFinite), lx = P.map((p) => Math.log10(p[0])), x0 = Math.min(...lx) - 0.2, x1 = Math.max(...lx) + 0.2, y0 = Math.min(0, ...all), y1 = Math.max(...all) * 1.08 || 1, xt = []; for (let k = Math.ceil(x0); k <= x1; k++) xt.push(k);
    const F = frame(W, Ht, x0, x1, y0, y1, xt, nice(y0, y1, 4), `Concentration${st.concUnit ? ', ' + st.concUnit : ''}`, '', (v) => sig(Math.pow(10, v)));
    let line = ''; if (f.ok) { let d = ''; for (let i = 0; i <= 80; i++) { const x = x0 + ((x1 - x0) * i) / 80; d += (i ? 'L' : 'M') + F.X(x).toFixed(1) + ' ' + F.Y(H.stats.curve(f.p, x)).toFixed(1); } line = `<path d="${d}" fill="none" stroke="var(--sample)" stroke-width="2"/><line x1="${F.X(f.p[2])}" x2="${F.X(f.p[2])}" y1="${F.Y(y0)}" y2="${F.Y(H.stats.curve(f.p, f.p[2]))}" stroke="var(--soft)" stroke-dasharray="4 4"/>`; }
    return `<svg class="chart" viewBox="0 0 ${W} ${Ht}" role="img" aria-label="${esc(f.compound)} dose response">${F.base}${line}${P.map((p) => mark(F.X(Math.log10(p[0])), F.Y(p[1]), 'sample', `${f.compound} ${p[0]} ${st.concUnit}\n${sig(p[1])}`)).join('')}</svg>`;
  }
  function curveSvg(W) {
    const s = st.summary, R = st.recipe, G = H.agent.groups(st), three = R.mode === '3d' && R.target, id = shown(); if (!three && st.times.length < 2) return null;
    const ser = G.map((g) => { const pts = []; if (three) { const step = 10; for (let k = 0; k < 40; k++) { const v = g.rows.flatMap((r) => r.used.map((u) => u.prof && u.prof.c[R.target][k])).filter(Number.isFinite); if (v.length >= Math.max(1, g.rows.length / 2)) pts.push([k * step + step / 2, H.stats.mean(v)]); } if (pts.length) { const m = Math.max(pts[0][1], pts[1] ? pts[1][1] : 0); pts.forEach((p) => (p[1] = (100 * p[1]) / m)); } } else for (const t of st.times) { const v = g.rows.filter((r) => r.t === t && r.used.length).map((r) => r.v[id]).filter(Number.isFinite); if (v.length) pts.push([t, H.stats.mean(v)]); } return Object.assign({ pts }, g); }).filter((x) => x.pts.length > 1);
    if (!ser.length) return null; const xs = ser.flatMap((x) => x.pts.map((p) => p[0])), ys = ser.flatMap((x) => x.pts.map((p) => p[1])), x1 = Math.max(...xs), y0 = Math.min(0, ...ys), y1 = Math.max(...ys) * 1.05, x0 = three ? 0 : Math.min(...xs);
    const F = frame(W, 270, x0, x1, y0, y1, nice(x0, x1, 5), nice(y0, y1, 4), three ? 'Distance from the surface, µm' : 'Time' + (st.timeUnit ? ', ' + st.timeUnit : ', time point')), col = { neg: '#000', pos: 'var(--pos)', sample: 'var(--sample)' }, dash = { neg: '6 4', pos: '', sample: '' };
    return { title: three ? `${st.label(R.target)} by depth, % of surface` : `${ro(id).label} over time`, note: three ? 'Average of each group, corrected for light lost with depth.' : 'Average of each group.', ser, body: F.base + ser.map((x) => `<path d="${x.pts.map((p, i) => (i ? 'L' : 'M') + F.X(p[0]).toFixed(1) + ' ' + F.Y(p[1]).toFixed(1)).join('')}" fill="none" stroke="${col[x.role]}" stroke-width="2.5" stroke-dasharray="${dash[x.role]}"/>` + x.pts.map((p) => mark(F.X(p[0]), F.Y(p[1]), x.role, `${x.name}\n${sig(p[0])} ${three ? 'µm' : st.timeUnit}: ${sig(p[1])}${three ? '%' : ''}`)).join('')).join('') };
  }
  /** Control cells against the selected treatment, with the gate drawn on: the flow-cytometry view of one readout. */
  function distSvg(W) {
    const s = st.summary, id = shown(), G = s.gateFor && s.gateFor(id); if (!G) return null;
    const pick = st.fields[cur] && s.rows.find((g) => g.fields.includes(st.fields[cur].key)), who = pick && pick.info.role !== 'neg' ? pick : s.rows.find((g) => g.key === s.hits[0]) || s.rows.find((g) => g.info.role === 'sample' && g.used.length);
    if (!who) return null;
    const c = H.stats.fin(s.pool[id]), v = H.stats.fin(s.pull(who, id)); if (v.length < 15) return null;
    const lg = Math.min(...c) > 0 && Math.min(...v) > 0, tf = (x) => (lg ? Math.log10(x) : x), all = c.concat(v);
    const x0 = tf(H.stats.quantile(all, 0.002)), x1 = tf(H.stats.quantile(all, 0.998)), NB = 44, bins = (a) => { const o = new Float64Array(NB); for (const x of a) { const k = Math.floor(((tf(x) - x0) / (x1 - x0 || 1)) * NB); if (k >= 0 && k < NB) o[k]++; } return Array.from(o, (n) => n / a.length); };
    const A = bins(c), B = bins(v), y1 = Math.max(...A, ...B) * 1.12;
    const xt = nice(x0, x1, 5), F = frame(W, 250, x0, x1, 0, y1, xt, [], ro(id).label + (ro(id).unit ? ', ' + ro(id).unit : '') + (lg ? ' (log scale)' : ''), '', (t) => sig(lg ? Math.pow(10, t) : t));
    const bw = (W - 64) / NB, bar = (arr, fill, op) => arr.map((n, k) => `<rect x="${F.X(x0 + ((k + 0.03) * (x1 - x0)) / NB).toFixed(1)}" y="${F.Y(n).toFixed(1)}" width="${(bw * 0.94).toFixed(1)}" height="${Math.max(0, F.Y(0) - F.Y(n)).toFixed(1)}" fill="${fill}" fill-opacity="${op}"/>`).join('');
    const gx = F.X(Math.max(x0, Math.min(x1, tf(G.level))));
    return { who, title: `Single cells: ${esc(what(who).trim() || who.well)} against controls`,
      note: `${v.length.toLocaleString('en-US')} cells in ${esc(who.well)}, ${c.length.toLocaleString('en-US')} control cells. The gate is set so ${sig(100 * G.tail)}% of control cells fall outside it.`,
      body: F.base + bar(A, 'var(--neg)', 0.35) + bar(B, 'var(--sample)', 0.75) + `<line x1="${gx}" x2="${gx}" y1="${F.Y(y1)}" y2="${F.Y(0)}" stroke="var(--pos)" stroke-width="2.5" stroke-dasharray="5 4"/><text x="${gx + 5}" y="${F.Y(y1) + 12}" fill="var(--ink)">gate</text>` };
  }
  function drawDist() {
    $('sDist').hidden = false; const W = $('dist').clientWidth || 340, d = distSvg(W); $('sDist').hidden = !d; if (!d) return;
    $('distT').textContent = d.title; $('distN').textContent = d.note; $('dist').setAttribute('viewBox', `0 0 ${W} 250`); $('dist').innerHTML = d.body;
    $('distK').innerHTML = `<svg width="14" height="14"><rect width="14" height="14" fill="var(--neg)" fill-opacity="0.35"/></svg>controls <svg width="14" height="14"><rect width="14" height="14" fill="var(--sample)" fill-opacity="0.75"/></svg>${esc(d.who.well)}`;
  }
  function synHtml() {
    const s = st.summary; if (!s.combo || !s.combo.length) return '';
    return s.combo.map((c) => {
      const A = [...new Set(c.cells.map((r) => r.a))].sort((x, y) => x - y), B = [...new Set(c.cells.map((r) => r.b))].sort((x, y) => y - x), m = new Map(c.cells.map((r) => [r.a + '|' + r.b, r]));
      const top = Math.max(0.1, ...c.cells.map((r) => Math.abs(r.bliss)));
      let h = `<h3>${esc(c.name)}</h3><small>Bliss excess: how much more (or less) the pair did than the two alone predict. ${esc(c.readout || '')}</small><div class="mat" style="grid-template-columns:auto repeat(${A.length},minmax(0,1fr))"><span></span>`;
      for (const a of A) h += `<span>${sig(a)}</span>`;
      for (const b of B) { h += `<span>${sig(b)}</span>`; for (const a of A) { const r = m.get(a + '|' + b); h += r ? `<b style="background:${mix((6 * r.bliss) / top)};color:${Math.abs(r.bliss) > 0.55 * top ? 'var(--bg)' : 'var(--ink)'}" data-tip="${esc(`${c.a} ${sig(a)}, ${c.b} ${sig(b)}\neffect ${sig(r.e)} vs ${sig(r.e - r.bliss)} expected\nwell ${r.well}`)}">${r.bliss > 0 ? '+' : ''}${(+r.bliss.toFixed(2)).toFixed(2).replace('0.', '.')}</b>` : '<span></span>'; } }
      return h + `</div><small>Rows: ${esc(c.b)}. Columns: ${esc(c.a)}. Mulberry is more than additive.</small>`;
    }).join('');
  }
  function drawSyn() { const h = synHtml(); $('sSyn').hidden = !h; if (h) $('syn').innerHTML = h; }
  function drawCurve() {
    $('sCurve').hidden = false; const W = $('curve').clientWidth || 340, c = curveSvg(W); $('sCurve').hidden = !c; if (!c) return;
    $('curveT').textContent = c.title; $('curveN').textContent = c.note; $('curve').setAttribute('viewBox', `0 0 ${W} 270`); $('curve').innerHTML = c.body; $('curveK').innerHTML = c.ser.map((x) => `<svg width="14" height="14" aria-hidden="true">${mark(7, 7, x.role, '')}</svg>${esc(x.name)}`).join(' ');
  }
  function drawDose() {
    const s = st.summary; $('sDose').hidden = !s.fits.length; if (!s.fits.length) return;
    const two = $('dose').clientWidth > 620 && s.fits.length > 1, W = Math.floor(two ? ($('dose').clientWidth - 20) / 2 : $('dose').clientWidth) || 340;
    $('dose').style.cssText = `display:grid;gap:20px;grid-template-columns:repeat(${two ? 2 : 1},minmax(0,1fr))`;
    $('dose').innerHTML = s.fits.slice(0, 24).map((f) => `<div><h3>${esc(f.compound)}</h3><small>${f.ok ? `EC50 ${sig(f.ec50)} ${esc(st.concUnit)} (${sig(f.ci[0])} to ${sig(f.ci[1])})` : 'No EC50: ' + esc(f.reason)}</small>${doseSvg(f, W)}</div>`).join('') + (s.fits.length > 24 ? `<small>${s.fits.length - 24} more compounds are in the exports.</small>` : '');
  }
  function drawRank() {
    const id = shown(), gs = st.summary.rows.filter((g) => inStratum(g) && Number.isFinite(g.v[id])).sort((a, b) => a.v[id] - b.v[id]); $('sRank').hidden = gs.length < 3; if (gs.length < 3) return;
    const el = $('rank'), W = el.clientWidth || 340, Ht = 260, vs = gs.map((g) => g.v[id]), lo = Math.min(0, ...vs), hi = Math.max(...vs) * 1.05 || 1, F = frame(W, Ht, -1, gs.length, lo, hi, [], nice(lo, hi, 4), 'Wells, lowest to highest');
    $('rankT').textContent = ro(id).label + (ro(id).unit ? ', ' + ro(id).unit : ''); el.setAttribute('viewBox', `0 0 ${W} ${Ht}`); el.innerHTML = F.base + gs.map((g, i) => mark(F.X(i), F.Y(g.v[id]), g.info.role, tipFor(g, id), g.well)).join(''); $('roles').innerHTML = roleKey(['sample', 'neg', 'pos'].filter((r) => gs.some((g) => g.info.role === r)));
  }
  function drawPca() {
    const p = st.summary.pca; $('sPca').hidden = !p; if (!p) return; const el = $('pca'), W = el.clientWidth || 340, Ht = 300, xs = p.pts.map((q) => q.x), ys = p.pts.map((q) => q.y), pad = (a) => { const l = Math.min(...a), h = Math.max(...a), d = (h - l) * 0.06 || 1; return [l - d, h + d]; }, [x0, x1] = pad(xs), [y0, y1] = pad(ys);
    const F = frame(W, Ht, x0, x1, y0, y1, nice(x0, x1, 5), nice(y0, y1, 4), `Component 1, ${Math.round(100 * p.ev[0])}% of variation (component 2, ${Math.round(100 * (p.ev[1] || 0))}%)`), by = new Map(st.summary.rows.map((g) => [g.key, g]));
    el.setAttribute('viewBox', `0 0 ${W} ${Ht}`); el.innerHTML = F.base + p.pts.map((q) => { const g = by.get(q.key); return mark(F.X(q.x), F.Y(q.y), g.info.role, tipFor(g, shown()), g.well); }).join('');
    $('pcaNote').textContent = 'Component 1 is driven mostly by ' + p.top[0].map(([k]) => ro(k).label).join(', ') + '.';
  }
  for (const id of ['rank', 'pca']) $(id).onclick = (e) => { const g = e.target.closest('[data-w]'); if (g) { goto(g.dataset.w); $('sView').scrollIntoView({ block: 'nearest' }); } };
  function drawTable() {
    const s = st.summary, id = shown(), gs = s.rows.filter(inStratum).sort((a, b) => Math.abs(b.z[id] || 0) - Math.abs(a.z[id] || 0)), n = 12;
    const row = (g) => `<tr><td>${esc(g.well)}<td>${esc(what(g))}<td class="n">${sig(g.v[id])}<td class="n">${sig(g.z[id])}<td class="n">${sig(g.v.count)}<td class="n">${g.used.length}/${g.fields.length}</tr>`, all = $('tab').dataset.all;
    $('tab').innerHTML = `<thead><tr><th>Well<th>Treatment<th class="n">${esc(ro(id).label)}<th class="n">z<th class="n">Per field<th class="n">Fields</tr></thead><tbody>${gs.slice(0, all ? 1536 : n).map(row).join('')}</tbody>` + (gs.length > n && !all ? `<tfoot><tr><td colspan="6"><button id="allRows">Show all ${gs.length} wells</button></tfoot>` : '');
    if ($('allRows')) $('allRows').onclick = () => { $('tab').dataset.all = 1; drawTable(); };
  }
  let rs; new ResizeObserver(() => { clearTimeout(rs); rs = setTimeout(() => { if (st && st.summary) { drawCurve(); drawDist(); drawDose(); drawRank(); drawPca(); } }, 150); }).observe($('steps'));

  // ---------------------------------------------------------------- viewer
  const HUE = [[70, 130, 255], [255, 70, 170], [120, 230, 90], [255, 170, 40], [60, 220, 220]];
  const hue = (c) => { if (st.recipe.gray && st.recipe.gray[c]) return [255, 255, 255]; const i = st.channels.filter((x) => x !== st.recipe.segChannel).indexOf(c); return c === st.recipe.segChannel ? HUE[0] : HUE[1 + (Math.max(0, i) % 4)]; };
  function channelTicks() { on = { outlines: true, spots: true, sharp: true }; st.channels.forEach((c, i) => (on[c] = i < 5)); $('chs').innerHTML = st.channels.map((c) => `<label class="tick"><input type="checkbox" data-c="${esc(c)}" checked><span class="dot" style="background:rgb(${hue(c)})"></span>${esc(st.label(c))}</label>`).join('') + `<label class="tick"><input type="checkbox" data-c="outlines" checked>Outlines</label>` + (st.recipe.spots.length ? '<label class="tick"><input type="checkbox" data-c="spots" checked>Spots</label>' : '') + (st.recipe.deconv && H.deconv.shows(st.recipe).length ? '<label class="tick"><input type="checkbox" data-c="sharp" checked>Deconvolved</label>' : ''); }
  $('chs').onchange = (e) => { on[e.target.dataset.c] = e.target.checked; paint(); };
  let showing = Promise.resolve();
  function show() { return (showing = load()); }
  async function load() {
    if (!st) return; view = null; const f = st.fields[cur], my = ++viewTicket, q = (st.qc || {})[f.key];
    $('vTitle').textContent = `${f.well}, field ${f.field}${st.times.length > 1 ? ', time ' + f.t : ''}`; $('read').textContent = 'Loading this field'; labelEx();
    const r0 = st.results && st.results.get(f.key), ov = preview || (r0 && r0.repaired && r0.repaired.seg) || undefined, R = preview && preview.diam ? Object.assign({}, st.recipe, { diam: preview.diam }) : st.recipe;
    try { const v = await pool.run({ type: 'view', field: f, recipe: R, override: ov, size: 1100 }, () => my !== viewTicket); if (my !== viewTicket || !v) return; view = v; view.key = f.key; setStack(); paint(); const g = st.summary && st.summary.rows.find((x) => x.fields.includes(f.key)); $('read').textContent = `${v.result.n} ${st.recipe.mode === '3d' ? (v.result.n === 1 ? 'spheroid' : 'spheroids') : st.recipe.mode === 'bf' ? 'organoids' : st.recipe.object === 'spheroid' ? 'objects' : 'cells'}${preview ? ' in this preview, score ' + Math.round(100 * v.result.q.total) : ''}. ${g && what(g).trim() ? what(g).trim() + '. ' : ''}${q && q.flags.length ? 'Flagged: ' + q.flags.join(', ') + '. ' : ''}${st.recipe.membrane ? 'Yellow outlines have real membrane signal; red ones do not and are left out. ' : ''}Select ${st.recipe.mode === '3d' ? 'the spheroid' : st.recipe.mode === 'bf' ? 'an organoid' : 'a cell'} to see its measurements.`; $('adj').hidden = !!st.recipe.mode; }
    catch (e) { if (my === viewTicket) $('read').textContent = 'This field could not be shown: ' + e.message; }
  }
  function setStack() { const k = view.stack; $('zRow').hidden = !k; if (!k) return; $('zPos').max = k.d - 1; if (+$('zPos').value === 0 || +$('zPos').value > k.d - 1 || !setStack.seen) { $('zPos').value = Math.floor(k.d * 0.45); setStack.seen = true; } slice(); }
  function slice() { const k = view.stack, z = +$('zPos').value, n = view.w * view.h; view.nuc = k.nuc.subarray(z * n, (z + 1) * n); view.cell = k.cell.subarray(z * n, (z + 1) * n); view.images = Object.fromEntries(Object.entries(k.images).map(([c, a]) => [c, a.subarray(z * n, (z + 1) * n)])); $('zOut').textContent = `${sig(z * st.recipe.vol.dz)} µm, plane ${z + 1} of ${k.d}`; }
  $('zPos').oninput = () => { if (view && view.stack) { slice(); paint(); } };
  function paint() {
    if (!view) return; const { w, h } = view, cv = $('cv'); cv.width = w; cv.height = h; const g = cv.getContext('2d'), im = g.createImageData(w, h), d = im.data, L = view.nuc, C = view.cell;
    const act = Object.keys(view.images).filter((c) => on[c]).map((c) => { const [lo, hi] = view.range[c]; return { a: on.sharp && view.sharp && view.sharp[c] ? view.sharp[c] : view.images[c], lo, k: 1 / (hi - lo || 1), c: hue(c) }; });
    const jo = view.result.cols.indexOf('mem_ok'), okc = jo >= 0 ? view.result.data[jo] : null;
    const dim = act.length > 2 ? 0.72 : act.length > 1 ? 0.85 : 1;
    for (let p = 0; p < w * h; p++) { let r = 0, G = 0, b = 0; for (const s of act) { let v = (s.a[p] - s.lo) * s.k; v = v < 0 ? 0 : v > 1 ? 1 : v; v = Math.pow(v, 0.85) * dim; r += v * s.c[0]; G += v * s.c[1]; b += v * s.c[2]; } if (on.outlines) { const x = p % w, e = (A) => A[p] && ((x < w - 1 && A[p + 1] !== A[p]) || (p + w < w * h && A[p + w] !== A[p]) || (x > 0 && !A[p - 1]) || (p >= w && !A[p - w])); if (e(L)) { if (st.recipe.mode === 'bf') { r = 255; G = 40; b = 140; } else r = G = b = 255; } else if (st.recipe.mode === '3d' && e(C)) { r = 255; G = 225; b = 90; } else if (st.recipe.membrane && e(C)) { if (okc && !okc[C[p] - 1]) { r = 255; G = 90; b = 60; } else { r = 255; G = 225; b = 90; } } else if (st.recipe.body.channel && e(C)) { r = r * 0.4 + 110; G = G * 0.4 + 110; b = b * 0.4 + 110; } } d[4 * p] = r; d[4 * p + 1] = G; d[4 * p + 2] = b; d[4 * p + 3] = 255; }
    g.putImageData(im, 0, 0);
    if (on.spots && view.spots.length) { g.strokeStyle = '#ffe94a'; g.lineWidth = Math.max(1, w / 900); for (let i = 0; i < view.spots.length; i += 2) { g.beginPath(); g.arc((view.spots[i] + 0.5) / view.k, (view.spots[i + 1] + 0.5) / view.k, Math.max(3, w / 200), 0, 7); g.stroke(); } }
  }
  $('cv').onclick = (e) => { if (!view) return; const b = $('cv').getBoundingClientRect(), x = Math.floor(((e.clientX - b.left) / b.width) * view.w), y = Math.floor(((e.clientY - b.top) / b.height) * view.h), l = view.cell[y * view.w + x], r = view.result; if (!l) { $('read').textContent = 'Nothing outlined there.'; return; } const want = r.cols.map((c, i) => [c, r.data[i][l - 1]]).filter(([c]) => (st.recipe.mode ? !/^(x|y|edge|cut|track|nuc_ecc|nuc_solidity)$/.test(c) : (c !== 'cell_area' || st.recipe.body.channel || st.recipe.membrane) && (st.recipe.membrane ? new RegExp('nuc_area|cell_area|mem_support|spots$|^(?!' + st.recipe.segChannel + '\\|).*mem_(mean|excess)$') : /nuc_area|cell_area|cell_mean|spots$|nc_ratio/).test(c))); $('read').textContent = `${st.recipe.mode === '3d' ? 'Spheroid' : st.recipe.mode === 'bf' ? 'Organoid' : 'Cell'} ${l}${r.data[r.cols.indexOf('edge')][l - 1] ? ' (touches the border, left out of averages)' : ''}. ` + want.map(([c, v]) => `${H.report.colName(st, c).replace('mem_support', 'share of outline with signal').replace('mem_mean', 'at membrane').replace('mem_excess', 'membrane minus cytoplasm').replace('nuc_', 'nucleus ').replace(/_/g, ' ')} ${sig(v)}`).join(', ') + '.'; };
  const step = (d) => { if (!st) return; cur = (cur + d + st.fields.length) % st.fields.length; preview = null; show(); if (st.summary) { drawPlate(); drawDist(); } };
  $('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
  $('zoom').onclick = () => { const z = $('cv').style.width === '300%' ? 1 : $('cv').style.width === '200%' ? 3 : 2; $('cv').style.width = z * 100 + '%'; $('view').style.maxHeight = z > 1 ? '640px' : ''; $('zoom').textContent = z === 3 ? 'Zoom out' : 'Zoom in'; };
  function drawReview() {
    const R = st.review || []; $('sRev').hidden = !R.length; if (!R.length) return;
    st.reviewed = st.reviewed || {};
    const state = (x) => (st.excluded[x.key] || st.excluded[x.key.split('|').slice(0, 2).join('|')] ? 'excluded' : st.reviewed[x.key] ? 'accepted' : (st.qc[x.key] || {}).fail ? 'dropped by the check' : '');
    const done = R.filter((x) => st.reviewed[x.key] || st.excluded[x.key]).length;
    $('revCount').textContent = `${done} of ${R.length} checked`;
    $('rev').innerHTML = R.map((x, i) => { const p = x.key.split('|'), v = state(x); return `<li><button class="link" data-i="${i}">${esc(p[1])}, field ${esc(p[2])}${st.times.length > 1 ? ', time ' + esc(p[3] || '') : ''}</button>${v ? ` <span class="tag ${v === 'accepted' ? 'good' : 'warn'}">${esc(v)}</span>` : ''}<small>${esc(x.why.join('; '))}</small></li>`; }).join('');
  }
  $('rev').onclick = (e) => { const b = e.target.closest('button[data-i]'); if (!b || !st) return; const k = st.review[+b.dataset.i].key, i = st.fields.findIndex((f) => f.key === k); if (i >= 0) { cur = i; preview = null; show(); $('sView').scrollIntoView({ behavior: 'smooth', block: 'start' }); } };
  $('okField').onclick = () => { if (!st) return; const k = st.fields[cur].key; st.reviewed = st.reviewed || {}; if (st.reviewed[k]) delete st.reviewed[k]; else { st.reviewed[k] = true; delete st.excluded[k]; } st.narrative = ''; H.agent.summarise(st); render(); };
  function labelEx() { const f = st.fields[cur]; $('exField').textContent = st.excluded[f.key] ? 'Include this field' : 'Exclude this field'; const inRev = (st.review || []).some((x) => x.key === f.key); $('okField').hidden = !inRev; if (inRev) { const ok = (st.reviewed || {})[f.key]; $('okField').textContent = ok ? 'Marked as right' : 'Outlines look right'; $('okField').classList.toggle('main', !ok); } $('exWell').textContent = st.excluded[f.well] ? 'Include this well' : 'Exclude this well'; }
  const toggle = (k) => { if (!st || !st.summary) return; if (st.excluded[k]) delete st.excluded[k]; else { st.excluded[k] = true; if (st.reviewed) delete st.reviewed[k]; } st.narrative = ''; H.agent.summarise(st); render(); };
  $('exField').onclick = () => toggle(st.fields[cur].key); $('exWell').onclick = () => toggle(st.fields[cur].well);
  function setAdjust() { const R = st.recipe; $('aD').max = Math.max(200, Math.round(R.diam * 2.5)); $('aD').value = R.diam; $('aS').value = R.seg.sens; $('aP').value = R.seg.split; $('aM').value = R.seg.method; outs(); }
  const outs = () => { $('oD').textContent = Math.round($('aD').value); $('oS').textContent = '×' + (+$('aS').value).toFixed(2); $('oP').textContent = +$('aP').value < 0.7 ? 'more' : +$('aP').value > 1.1 ? 'less' : 'normal'; };
  for (const i of ['aD', 'aS', 'aP']) $(i).oninput = outs;
  const adjusted = () => ({ diam: +$('aD').value, method: $('aM').value, sens: +$('aS').value, split: +$('aP').value, smooth: st.recipe.seg.smooth });
  $('aTry').onclick = () => { preview = adjusted(); show(); };
  $('aAll').onclick = () => { if (!st || busy) return; const a = adjusted(), R = JSON.parse(JSON.stringify(st.recipe)); R.diam = a.diam; R.seg = { method: a.method, sens: a.sens, split: a.split, smooth: a.smooth }; R.edited = true; R.repairBelow = 0; start(Object.assign({}, lastInput, { recipe: R, excluded: st.excluded, reviewed: st.reviewed }), lastInput.location); };

  // ---------------------------------------------------------------- exports and questions
  async function save(name, data) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: name.endsWith('.html') ? 'text/html' : name.endsWith('.json') ? 'application/json' : 'text/csv' });
    if (window.HCI_EMBEDDED) { if (!downloads) { say('Downloads are not available in this view.', true); return; } try { await downloads.save({ filename: name, data: blob }); } catch (e) { say('The download was not saved.', true); } return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  function figures() {
    const inline = (s) => { const cs = getComputedStyle(document.documentElement); const probe = document.createElement('i'); document.body.appendChild(probe); const out = s.replace(/var\((--[\w]+)\)/g, (m, v) => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; }); probe.remove(); return out.replace(/class="ax"/g, 'stroke="#e4c9d8"').replace(/<text /g, '<text font-size="12" fill="#000" ').replace(/ data-tip="[^"]*"/g, ''); };
    const F = [], dv = distSvg(600), sy = synHtml(), cv = curveSvg(600); if (cv) F.push({ title: cv.title, html: inline(`<svg viewBox="0 0 600 270">${cv.body}</svg>`) + `<p>${cv.ser.map((x) => esc({ neg: 'Hollow points, dashed: ', pos: 'Gold: ', sample: 'Mulberry: ' }[x.role] + x.name)).join('<br>')}</p>` }); if (dv) F.push({ title: dv.title, html: inline(`<svg viewBox="0 0 600 250">${dv.body}</svg>`) + `<p>${esc(dv.note)} Grey: controls. Mulberry: ${esc(dv.who.well)}.</p>` });
    if (sy) F.push({ title: 'Combination', html: inline(sy) });
    if (view && view.key === st.fields[cur].key) F.push({ title: $('vTitle').textContent, html: `<img alt="Example field with outlines" src="${$('cv').toDataURL('image/jpeg', 0.85)}">` });
    st.summary.fits.slice(0, 24).forEach((f) => F.push({ title: f.compound, html: inline(doseSvg(f, 600)) })); return F;
  }
  $('sOut').onclick = async (e) => { const x = e.target.dataset.x; if (!x || !st) return; const n = 'hci-' + new Date(st.started).toLocaleDateString('sv'); if (x === 'wells') save(n + '-wells.csv', H.report.wells(st)); if (x === 'cells') save(n + '-cells.csv', H.report.cells(st)); if (x === 'run') save(n + '-run.json', H.report.record(st)); if (x === 'report') { await showing; save(n + '-report.html', H.report.html(st, figures())); } };
  $('talk').onsubmit = async (e) => { e.preventDefault(); const q = $('q').value.trim(); if (!q || !model || !st) return; $('qGo').disabled = true; const b = document.createElement('p'); b.textContent = q + '\n\nThinking'; $('answers').prepend(b); $('q').value = ''; try { b.textContent = q + '\n\n' + (await model.ask(st, q)); } catch (x) { b.textContent = q + '\n\nNo answer: ' + x.message; } $('qGo').disabled = false; };

  // ---------------------------------------------------------------- start-up
  (async () => {
    const waitModel = () => H.model.connect().then((m) => { model = m; if (m) { $('modelRow').hidden = false; $('modelName').textContent = m.name; } }).catch(() => {});
    if (window.HCI_EMBEDDED) { $('loc').placeholder = 'Use Choose folder in this copy'; window.claude.use('downloads').then((d) => (downloads = d)).catch(() => {}); waitModel(); }
    else { const c = await H.sources.detectCompanion(); if (c) { $('where').textContent = 'Companion connected: ' + ([...c.roots, ...c.s3.map((b) => 's3://' + b)].join(', ') || 'no folders allowed'); if (c.roots[0]) $('loc').placeholder = c.roots[0]; } waitModel(); }
    if (!/[?&#]nodemo/.test(location.href) && !busy && !$('loc').value) runDemo();
  })();
  window.HCI_APP = { get state() { return st; }, get busy() { return busy; }, get demo() { return demo; } };
})();
