#!/usr/bin/env node
/* HCI Image Agent on a workstation: the same engine as the browser tool, run from the command line.
   One plate in, one report and two CSV files out. No upload, no browser, no internet. */
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..'), require = createRequire(import.meta.url);
for (const f of ['tiff', 'layout', 'vision', 'track', 'traffic', 'single', 'organelle', 'membrane', 'stats', 'illum', 'brightfield', 'volume', 'rl-wasm', 'deconv', 'measure', 'agent', 'model', 'report']) require(path.join(root, 'js', f + '.js'));
const HCI = globalThis.HCI;
const IMG = /\.(tiff?|png|jpe?g)$/i, SIDE = /(\.xml$|plate.?map.*\.(csv|txt|tsv)$)/i;

function usage() {
  console.log(`HCI Image Agent ${HCI.agent.VERSION || ''} - workstation version

  hci <folder> --ask "<question>" [options]

  --ask, -q <text>     what you want to know, in plain words (required)
  --out, -o <folder>   where to write the report and CSVs (default: ./hci-report)
  --map <file>         plate map CSV (well,role,compound,conc[,compound2,conc2,moa])
  --channels <list>    name the channels, e.g. ch1=Hoechst,ch2=gH2AX,ch3=Tubulin
                       (only needed when the files carry no channel names)
  --pixel <µm>         pixel size, if the files do not carry it
  --zstep <µm>         z-step, for stacks
  --depth <auto|3d|2d> how to treat z-stacks (default: auto)
  --deconv             deconvolve before tracing organelle networks
  --deconv-spots       also count spots and vesicles on the deconvolved image
  --na <n>             objective NA (read from Harmony files when present)
  --scope <confocal|widefield>   microscope type (same)
  --medium <air|water|silicone|oil>   immersion (default: air below NA 1, else water)
  --strength <light|standard|strong>  8, 15 or 30 rounds (default: light for confocal, standard for widefield)
  --jobs, -j <n>       fields measured at once (default: cores - 1)
  --cells              also write one row per cell (large)
  --quiet              only print the answer
  --json               print the summary as JSON on stdout

Examples
  hci ./Plate1/Images -q "Does the compound raise gH2AX foci per nucleus, and at what dose?" \\
      --channels ch1=Hoechst,ch2=gH2AX,ch3=Tubulin --map platemap.csv
  hci /data/run7 -q "How deep does the drug get into the spheroids?" --map map.csv --cells
`);
}

process.on('uncaughtException', (e) => { console.error('\n' + (e && e.message ? e.message : e)); process.exit(1); });

const argv = process.argv.slice(2), opt = { out: 'hci-report', depth: 'auto', jobs: Math.max(1, (os.cpus() || { length: 2 }).length - 1) };
let loc = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], next = () => argv[++i];
  if (a === '--ask' || a === '-q') opt.goal = next();
  else if (a === '--out' || a === '-o') opt.out = next();
  else if (a === '--map') opt.map = next();
  else if (a === '--channels' || a === '-c') opt.channels = Object.fromEntries(String(next()).split(',').map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length === 2));
  else if (a === '--pixel') opt.pixelSize = +next();
  else if (a === '--zstep') opt.zStep = +next();
  else if (a === '--depth') opt.depth = next();
  else if (a === '--deconv') opt.deconv = opt.deconv || {};
  else if (a === '--deconv-spots') opt.deconv = Object.assign(opt.deconv || {}, { spots: true });
  else if (a === '--na') opt.deconv = Object.assign(opt.deconv || {}, { na: +next() });
  else if (a === '--scope') { const v = next(); if (!/^(confocal|widefield)$/.test(v)) { console.error('--scope is confocal or widefield'); process.exit(2); } opt.deconv = Object.assign(opt.deconv || {}, { confocal: v === 'confocal' }); }
  else if (a === '--medium') opt.deconv = Object.assign(opt.deconv || {}, { medium: next() });
  else if (a === '--strength') opt.deconv = Object.assign(opt.deconv || {}, { strength: next() });
  else if (a === '--jobs' || a === '-j') { opt.jobs = Math.max(1, +next() || 1); opt.jobsSet = true; }
  else if (a === '--cells') opt.cells = true;
  else if (a === '--quiet') opt.quiet = true;
  else if (a === '--json') opt.json = true;
  else if (a === '--help' || a === '-h') { usage(); process.exit(0); }
  else if (a.startsWith('-')) { console.error('Unknown option: ' + a); process.exit(2); }
  else loc = a;
}
if (!loc || !opt.goal) { usage(); process.exit(loc || opt.goal ? 2 : 0); }

/** Every image under the folder, read lazily, plus any plate map or Harmony index beside them. */
async function collect(dir) {
  const entries = [], side = [];
  const walk = async (d, rel) => {
    let list; try { list = await fs.readdir(d, { withFileTypes: true }); } catch (e) { throw new Error(`Cannot read ${d}: ${e.message}`); }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(d, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await walk(abs, r);
      else if (IMG.test(e.name)) entries.push({ path: r, local: abs });
      else if (SIDE.test(e.name)) side.push({ path: r, local: abs });
    }
  };
  const stat = await fs.stat(dir).catch(() => null);
  if (!stat) throw new Error(`No such folder: ${dir}`);
  if (stat.isDirectory()) await walk(dir, ''); else if (IMG.test(dir)) entries.push({ path: path.basename(dir), local: dir });
  if (!entries.length) throw new Error('No TIFF, PNG or JPEG images were found there.');
  const x = side.find((s) => /\.xml$/i.test(s.path)), p = side.find((s) => /plate.?map/i.test(s.path));
  return { entries, xml: x ? await fs.readFile(x.local, 'utf8') : null, plateMapText: p ? await fs.readFile(p.local, 'utf8') : null, sideFiles: side.map((s) => s.path) };
}

/** A pool of worker threads running the same measurement code as the browser's workers. */
class Pool {
  constructor(n) {
    this.w = Array.from({ length: n }, () => { const w = new Worker(path.join(here, 'worker.cjs')); w.job = null; w.on('message', (m) => this.done(w, m)); w.on('error', (e) => this.done(w, { error: e.message })); return w; });
    this.q = []; this.n = 0; this.map = new Map();
  }
  run(job) { return new Promise((ok, no) => { this.q.push({ job, ok, no }); this.pump(); }); }
  pump() { for (const w of this.limit ? this.w.slice(0, Math.max(this.limit, this.big || 0)) : this.w) { if (w.job || !this.q.length) continue; const j = this.q.shift(); w.job = j; w.postMessage({ id: ++this.n, job: j.job }); } }
  done(w, m) { const j = w.job; w.job = null; if (j) { if (m.error) j.no(new Error(m.error)); else j.ok(m.result); } this.pump(); }
  async close() { await Promise.all(this.w.map((w) => w.terminate())); }
}

const t0 = Date.now(), bar = { last: '' };
const say = (s) => { if (!opt.quiet) process.stderr.write(s + '\n'); };
const src = await collect(loc);
say(`${src.entries.length.toLocaleString('en-US')} images under ${path.resolve(loc)}${src.sideFiles.length ? ` (plus ${src.sideFiles.join(', ')})` : ''}`);

const plateMapText = opt.map ? await fs.readFile(opt.map, 'utf8') : src.plateMapText;
const parsed = plateMapText ? HCI.layout.parsePlateMap(plateMapText) : null;
if (opt.map && !parsed) throw new Error('Could not read that plate map. Expected columns: well, role, compound, conc.');
const pool = new Pool(opt.jobs);
pool.big = opt.jobsSet ? opt.jobs : Math.min(opt.jobs, Math.max(1, Math.floor(os.totalmem() / 3e9))); // about 3 GB per stack being deconvolved
const agent = new HCI.agent.Agent({
  pool,
  emit: (kind, e) => {
    if (opt.quiet) return;
    if (kind === 'log') process.stderr.write(`[${e.phase}] ${e.text}\n${e.evidence ? '    ' + String(e.evidence).replace(/\n/g, '\n    ') + '\n' : ''}`);
    else if (kind === 'progress' && e.total) { const s = `  measuring ${e.done}/${e.total} fields`; if (s !== bar.last) { bar.last = s; process.stderr.write('\r' + s + '   '); } if (e.done === e.total) process.stderr.write('\n'); }
  }
});

let st;
try {
  st = await agent.run({
    entries: src.entries, xml: src.xml, location: path.resolve(loc), goal: opt.goal, depth: opt.depth,
    pixelSize: opt.pixelSize, zStep: opt.zStep, deconv: opt.deconv, plateMap: (parsed && parsed.map) || {}, concUnit: (parsed && parsed.concUnit) || '', channelNames: opt.channels || {}
  });
} catch (err) { await pool.close(); console.error('\n' + (err && err.message ? err.message : String(err))); process.exit(1); } finally { await pool.close(); }

const out = path.resolve(opt.out);
await fs.mkdir(out, { recursive: true });
const asText = async (v) => (typeof v === 'string' ? v : v && typeof v.text === 'function' ? v.text() : String(v)); // the engine hands the browser a Blob for big tables
const html = HCI.report.html(st), wells = await asText(HCI.report.wells(st));
await fs.writeFile(path.join(out, 'report.html'), html);
await fs.writeFile(path.join(out, 'wells.csv'), wells);
if (opt.cells) await fs.writeFile(path.join(out, 'cells.csv'), await asText(HCI.report.cells(st)));
const rec = HCI.report.record(st); await fs.writeFile(path.join(out, 'run.json'), typeof rec === 'string' ? rec : JSON.stringify(rec, null, 1));

const s = st.summary, lead = (s.findings[0] || {}).text || 'No clear answer; see the report.';
if (opt.json) process.stdout.write(JSON.stringify({ answer: s.findings.map((f) => f.text), primary: s.primary, wells: s.rows.length, out }, null, 1) + '\n');
else process.stdout.write(lead + '\n');
say(`\n${s.rows.length} wells, ${[...st.results.values()].reduce((a, r) => a + r.n, 0).toLocaleString('en-US')} objects, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
say(`Report: ${path.join(out, 'report.html')}`);
