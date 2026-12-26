#!/usr/bin/env node
/* PhenoPilot HCI v4.0 — Workstation Command-Line Engine
 * Runs the exact same analysis engine as the browser tool on local/network plate folders & OME-Zarr stores:
 *   - Loads saved settings / locked Recipe JSON (--recipe saved-run.json)
 *   - Reads TIFF, OME-TIFF, PNG, JPEG, and OME-Zarr (NGFF v0.4) natively
 *   - Supports --denoise, --unmix, --custom "Name=expr", interactive --pause & 3D --zstep confirmation
 *   - Writes Executive HTML Report, 6-sheet Excel (.xlsx), GraphPad Prism (.pzfx), Wells CSV, optional Cells CSV, and FAIR SHA-256 Recipe JSON
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import readline from 'node:readline/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(import.meta.url);

for (const mod of [
  'tiff', 'imgio', 'zarr', 'layout', 'vision', 'stats', 'optics', 'membrane',
  'classifier', 'advanced', 'spatial3d', 'microscopy5', 'phenoai', 'single',
  'autonomy', 'campaign', 'concordance', 'measure', 'agents', 'model', 'report', 'charts'
]) {
  require(path.join(root, 'js', mod + '.js'));
}
const PP = globalThis.PP;
const IMG_RE = /\.(tiff?|png|jpe?g)$/i;
const SIDE_RE = /(index(\.idx)?\.xml|(plate.?map|layout|metadata).*\.(csv|tsv|txt))$/i;

function usage() {
  console.log(`PhenoPilot HCI ${PP.agents.VERSION} — Workstation CLI (TIFF / OME-TIFF / PNG / JPEG / OME-Zarr)

Usage:
  phenopilot <plate-folder-or-zarr> --ask "<question>" [options]

Options:
  --ask, -q <text>        Scientific question in plain English (supports multi-part questions)
  --out, -o <folder>      Output folder for report.html, results.xlsx, prism.pzfx, wells.csv, recipe.json (default: ./phenopilot-out)
  --map <file>            Plate map CSV/TSV (well, compound, conc, role[, compound2, conc2, moa])
  --recipe <file.json>    Load a saved Recipe JSON to apply identical locked settings across plates
  --channels, -c <list>   Channel names, e.g. ch1=Hoechst,ch2=gH2AX,ch3=CellBrite
  --pixel <µm>            Pixel size in µm/px (if absent from metadata)
  --zstep <µm>            Z-step in µm (for 3D spheroid stacks; prompted if absent)
  --depth <auto|3d|2d>    Z-stack handling mode (default: auto)
  --flatfield             Apply retrospective flat-field illumination correction
  --denoise               Enable low-photon Anscombe/bilateral edge-preserving denoising
  --unmix                 Enable automatic NNLS cross-channel spectral unmixing
  --deconv <light|standard|strong>  Enable optional 2D/3D RL deconvolution
  --deconv-spots          Also deconvolve spot channels (opt-in)
  --bscore                Compute Tukey median-polish B-score spatial bias correction
  --gr-t0 <cells>         Compute division-rate-independent oncology GR50/GRmax from T0 cell count
  --custom <Name=expr>    Evaluate a sandboxed single-cell formula across the plate (repeatable)
  --spotfire              Also export Spotfire/Benchling assay registration CSV
  --anndata               Also export AnnData-compatible single-cell JSON
  --pause                 Pause after Planner tournament to review & approve before full plate
  --cells                 Also export single-cell phenopilot-cells.csv
  --json                  Print summary JSON to stdout
  --quiet                 Minimal stdout
`);
}

async function walk(dir, base = dir, out = []) {
  const items = await fs.readdir(dir, { withFileTypes: true });
  for (const it of items) {
    if (it.name.startsWith('.') && !/^\.z(attrs|array|group|metadata)$/.test(it.name)) continue;
    const full = path.join(dir, it.name);
    if (it.isDirectory()) await walk(full, base, out);
    else out.push({ rel: path.relative(base, full).replace(/\\/g, '/'), fsPath: full });
  }
  return out;
}

async function promptLine(question) {
  if (!process.stdin.isTTY) return '';
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

async function loadZarrEntriesFromDir(absDir, allFiles) {
  const byRel = new Map(allFiles.map((f) => [f.rel.replace(/^\/+/, ''), f.fsPath]));
  const store = {
    async getJSON(rel) {
      const fp = byRel.get(rel.replace(/^\/+/, ''));
      if (!fp) return null;
      return JSON.parse(await fs.readFile(fp, 'utf8'));
    },
    async getBytes(rel) {
      const fp = byRel.get(rel.replace(/^\/+/, ''));
      if (!fp) return null;
      const b = await fs.readFile(fp);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    }
  };
  return PP.zarr.openZarr(store);
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { usage(); process.exit(0); }

  const opt = { out: './phenopilot-out', depth: 'auto', goal: '', channels: {}, customMetrics: [] };
  let loc = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === '--ask' || a === '-q') opt.goal = next();
    else if (a === '--out' || a === '-o') opt.out = next();
    else if (a === '--map') opt.map = next();
    else if (a === '--recipe') opt.recipePath = next();
    else if (a === '--channels' || a === '-c') {
      opt.channels = Object.fromEntries(String(next()).split(',').map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length === 2));
    }
    else if (a === '--pixel') opt.pixelSize = Number(next());
    else if (a === '--zstep') opt.zStep = Number(next());
    else if (a === '--depth') opt.depth = next();
    else if (a === '--flatfield') opt.useFlatField = true;
    else if (a === '--denoise') opt.denoise = true;
    else if (a === '--unmix') opt.unmix = true;
    else if (a === '--bscore') opt.bscore = true;
    else if (a === '--gr-t0') opt.grT0 = Number(next());
    else if (a === '--spotfire') opt.spotfire = true;
    else if (a === '--anndata') opt.anndata = true;
    else if (a === '--deconv') opt.deconv = { strength: next() || 'standard', spots: false };
    else if (a === '--deconv-spots') { opt.deconv = opt.deconv || { strength: 'standard' }; opt.deconv.spots = true; }
    else if (a === '--custom') {
      const raw = String(next() || '');
      const eq = raw.indexOf('=');
      if (eq > 0) opt.customMetrics.push({ name: raw.slice(0, eq).trim(), expr: raw.slice(eq + 1).trim() });
    }
    else if (a === '--pause') opt.pause = true;
    else if (a === '--cells') opt.cells = true;
    else if (a === '--json') opt.json = true;
    else if (a === '--quiet') opt.quiet = true;
    else if (!a.startsWith('-') && !loc) loc = a;
  }

  if (!loc) { console.error('Error: provide a plate folder or .zarr store path.'); process.exit(1); }
  const absLoc = path.resolve(loc);
  const all = await walk(absLoc);
  const isZarr = /\.zarr$/i.test(absLoc) || all.some((f) => f.rel === '.zattrs' || f.rel === '.zarray');
  let entries = [];
  if (isZarr) {
    const zLoaded = await loadZarrEntriesFromDir(absLoc, all);
    entries = zLoaded.entries;
    opt.channels = Object.assign({}, zLoaded.channelNames, opt.channels);
    if (!opt.pixelSize && zLoaded.pixelSize) opt.pixelSize = zLoaded.pixelSize;
    if (!opt.zStep && zLoaded.zStep) opt.zStep = zLoaded.zStep;
  } else {
    entries = all.filter((f) => IMG_RE.test(f.rel)).map((f) => ({ path: f.rel, fsPath: f.fsPath }));
  }
  if (!entries.length) { console.error('No TIFF, PNG, JPEG, or OME-Zarr images found in ' + absLoc); process.exit(1); }

  const xmlFile = all.find((f) => /\.xml$/i.test(f.rel));
  const xml = xmlFile ? await fs.readFile(xmlFile.fsPath, 'utf8') : null;
  let plateMap = {}, concUnit = 'µM';
  const mapPath = opt.map || (all.find((f) => SIDE_RE.test(f.rel) && !/\.xml$/i.test(f.rel)) || {}).fsPath;
  if (mapPath) {
    const parsed = PP.layout.parsePlateMap(await fs.readFile(mapPath, 'utf8'));
    plateMap = parsed.map; concUnit = parsed.concUnit;
  }

  let recipe = null;
  if (opt.recipePath) {
    const raw = JSON.parse(await fs.readFile(opt.recipePath, 'utf8'));
    recipe = raw.recipe || raw;
  }

  const orch = new PP.agents.Orchestrator({
    emit: (ev, p) => {
      if (opt.quiet || opt.json) return;
      if (ev === 'log') console.log(`[${p.agent}] ${p.text}`);
      else if (ev === 'progress' && (p.done === p.total || p.done % 10 === 0)) {
        process.stdout.write(`  Measured ${p.done}/${p.total} fields...\r`);
      }
    },
    askZStep: async () => {
      const ans = await promptLine('3D Z-stack detected without z-step metadata. Enter z-step in µm (default 5.0): ');
      return ans ? Number(ans) : null;
    },
    approve: opt.pause ? async (rec, st) => {
      console.log(`\nBlueprint: ${rec.mode.toUpperCase()} | Seg=${st.label(rec.segChannel)} (${rec.seg.method}, diam=${rec.seg.diam}px) | ${st.fields.length} fields`);
      const ans = await promptLine('Proceed with full plate run? [Y/n]: ');
      return !/^n/i.test(ans);
    } : null
  });

  const st = await orch.run({
    entries, xml, goal: opt.goal, location: absLoc, plateMap, concUnit,
    channelNames: opt.channels, pixelSize: opt.pixelSize, zStep: opt.zStep,
    depth: opt.depth, useFlatField: opt.useFlatField, denoise: opt.denoise, unmix: opt.unmix,
    deconv: opt.deconv, customMetrics: opt.customMetrics, recipe
  });

  if (opt.bscore && PP.campaign) PP.campaign.computeBScore(st, st.summary.primary);
  if (opt.grT0 && PP.campaign) st.summary.grMetrics = PP.campaign.computeGRMetrics(st, opt.grT0);

  await fs.mkdir(opt.out, { recursive: true });
  await fs.writeFile(path.join(opt.out, 'phenopilot-wells.csv'), PP.report.wellsCSV(st), 'utf8');
  await fs.writeFile(path.join(opt.out, 'phenopilot-results.xlsx'), PP.report.workbookXLSX(st));
  await fs.writeFile(path.join(opt.out, 'phenopilot-prism.pzfx'), PP.concordance.buildPrismPZFX(st), 'utf8');
  await fs.writeFile(path.join(opt.out, 'phenopilot-recipe.json'), PP.report.recipeJSON(st), 'utf8');
  if (opt.spotfire && PP.phenoai) {
    await fs.writeFile(path.join(opt.out, 'phenopilot-spotfire-benchling.csv'), PP.phenoai.buildSpotfireBenchlingCSV(st), 'utf8');
  }
  if (opt.anndata && PP.phenoai) {
    await fs.writeFile(path.join(opt.out, 'phenopilot-anndata.json'), PP.phenoai.buildAnndataJSON(st), 'utf8');
  }
  const svgs = [
    { title: 'Plate Heatmap', html: PP.charts.plateSVG(st, st.summary.primary) },
    { title: 'Efficacy vs. Viability Quadrant', html: PP.charts.quadrantSVG(st, false) },
    ...st.summary.fits.map((f) => ({ title: `Dose Response: ${f.compound}`, html: PP.charts.doseSVG(f) }))
  ];
  await fs.writeFile(path.join(opt.out, 'phenopilot-report.html'), PP.report.htmlReport(st, svgs), 'utf8');

  if (opt.cells) {
    const sampleRes = [...st.results.values()].find((r) => r.cols && r.cols.length);
    if (sampleRes) {
      const lines = ['\uFEFF' + ['plate', 'well', 'field', 'time', 'qc_excluded', 'cell_id', ...sampleRes.cols.map((c) => PP.report.formatCol(st, c))].map(PP.report.csvCell).join(',')];
      for (const f of st.fields) {
        const r = st.results.get(f.key);
        if (!r || !r.n) continue;
        const ex = st.qc[f.key].fail ? 1 : 0;
        const pre = [f.plate, f.well, f.field, f.t, ex].map(PP.report.csvCell).join(',');
        for (let i = 0; i < r.n; i++) {
          let row = `${pre},${i + 1}`;
          for (const arr of r.data) row += ',' + (Number.isFinite(arr[i]) ? +arr[i].toPrecision(6) : '');
          lines.push(row);
        }
      }
      await fs.writeFile(path.join(opt.out, 'phenopilot-cells.csv'), lines.join('\r\n'), 'utf8');
    }
  }

  if (opt.json) {
    console.log(PP.report.recipeJSON(st));
  } else {
    console.log('\n' + '='.repeat(68));
    console.log('HEADLINE:', st.summary.headline);
    if (st.audit) console.log(`FAIR SHA-256: dataset=${st.audit.datasetSha256.slice(0, 16)}… recipe=${st.audit.recipeSha256.slice(0, 16)}…`);
    if (st.summary.recommendations && st.summary.recommendations[0]) {
      console.log(`Next Experiment [${st.summary.recommendations[0].category}]: ${st.summary.recommendations[0].action}`);
    }
    if (st.reviewQueue.length) console.log(`Review Queue: ${st.reviewQueue.length} doubtful field(s) -> ${st.reviewQueue.slice(0, 5).map((q) => `${q.well}f${q.field}(${q.reasons.join(',')})`).join(', ')}`);
    console.log('Outputs written to:', path.resolve(opt.out));
  }
}

main().catch((err) => {
  console.error('\nPhenoPilot CLI Error:', err && err.message ? err.message : err);
  process.exit(1);
});
