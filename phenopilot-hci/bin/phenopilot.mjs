#!/usr/bin/env node
/* PhenoPilot HCI v3.0 — Workstation Command-Line Engine
 * Runs the exact same analysis engine as the browser tool on local/network plate folders.
 * Directly solves workstation limitations:
 *   - Loads saved settings / locked Recipe JSON (--recipe saved-run.json)
 *   - Reads TIFF, OME-TIFF, PNG, and JPEG natively on the workstation
 *   - Interactive Human-in-the-Loop --pause & automatic 3D --zstep confirmation
 *   - Writes Executive HTML Report, 6-sheet Excel (.xlsx), Wells CSV, optional Cells CSV, and Recipe JSON
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import readline from 'node:readline/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const require = createRequire(import.meta.url);

for (const mod of ['tiff', 'imgio', 'layout', 'vision', 'stats', 'membrane', 'advanced', 'single', 'measure', 'agents', 'model', 'report', 'charts']) {
  require(path.join(root, 'js', mod + '.js'));
}
const PP = globalThis.PP;
const IMG_RE = /\.(tiff?|png|jpe?g)$/i;
const SIDE_RE = /(index(\.idx)?\.xml|(plate.?map|layout|metadata).*\.(csv|tsv|txt))$/i;

function usage() {
  console.log(`PhenoPilot HCI ${PP.agents.VERSION} — Workstation CLI (TIFF / OME-TIFF / PNG / JPEG)

Usage:
  phenopilot <plate-folder> --ask "<question>" [options]

Options:
  --ask, -q <text>        Scientific question in plain English (supports multi-part questions)
  --out, -o <folder>      Output folder for report.html, results.xlsx, wells.csv, recipe.json (default: ./phenopilot-out)
  --map <file>            Plate map CSV/TSV (well, compound, conc, role[, compound2, conc2, moa])
  --recipe <file.json>    Load a saved Recipe JSON to apply identical locked settings across plates
  --channels, -c <list>   Channel names, e.g. ch1=Hoechst,ch2=gH2AX,ch3=CellBrite
  --pixel <µm>            Pixel size in µm/px (if absent from metadata)
  --zstep <µm>            Z-step in µm (for 3D spheroid stacks; prompted if absent)
  --depth <auto|3d|2d>    Z-stack handling mode (default: auto)
  --flatfield             Apply retrospective flat-field illumination correction
  --deconv <light|standard|strong>  Enable optional 2D RL deconvolution for organelle networks
  --deconv-spots          Also deconvolve spot channels (opt-in)
  --pause                 Pause after Planner tournament to review & approve before full plate
  --cells                 Also export single-cell phenopilot-cells.csv
  --json                  Print summary JSON to stdout
  --quiet                 Minimal stdout
`);
}

async function walk(dir, base = dir, out = []) {
  const items = await fs.readdir(dir, { withFileTypes: true });
  for (const it of items) {
    if (it.name.startsWith('.')) continue;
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

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { usage(); process.exit(0); }

  const opt = { out: './phenopilot-out', depth: 'auto', goal: '', channels: {} };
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
    else if (a === '--deconv') opt.deconv = { strength: next() || 'standard', spots: false };
    else if (a === '--deconv-spots') { opt.deconv = opt.deconv || { strength: 'standard' }; opt.deconv.spots = true; }
    else if (a === '--pause') opt.pause = true;
    else if (a === '--cells') opt.cells = true;
    else if (a === '--json') opt.json = true;
    else if (a === '--quiet') opt.quiet = true;
    else if (!a.startsWith('-') && !loc) loc = a;
  }

  if (!loc) { console.error('Error: provide a plate folder path.'); process.exit(1); }
  const absLoc = path.resolve(loc);
  const all = await walk(absLoc);
  const entries = all.filter((f) => IMG_RE.test(f.rel)).map((f) => ({ path: f.rel, fsPath: f.fsPath }));
  if (!entries.length) { console.error('No TIFF, PNG, or JPEG images found in ' + absLoc); process.exit(1); }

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
    depth: opt.depth, useFlatField: opt.useFlatField, deconv: opt.deconv, recipe
  });

  await fs.mkdir(opt.out, { recursive: true });
  await fs.writeFile(path.join(opt.out, 'phenopilot-wells.csv'), PP.report.wellsCSV(st), 'utf8');
  await fs.writeFile(path.join(opt.out, 'phenopilot-results.xlsx'), PP.report.workbookXLSX(st));
  await fs.writeFile(path.join(opt.out, 'phenopilot-recipe.json'), PP.report.recipeJSON(st), 'utf8');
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
    if (st.reviewQueue.length) console.log(`Review Queue: ${st.reviewQueue.length} doubtful field(s) -> ${st.reviewQueue.slice(0, 5).map((q) => `${q.well}f${q.field}(${q.reasons.join(',')})`).join(', ')}`);
    console.log('Outputs written to:', path.resolve(opt.out));
  }
}

main().catch((err) => {
  console.error('\nPhenoPilot CLI Error:', err && err.message ? err.message : err);
  process.exit(1);
});
