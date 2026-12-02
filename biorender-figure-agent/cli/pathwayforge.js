#!/usr/bin/env node
/**
 * PathwayForge CLI — used by the BioRender figure agent (Claude Code skill)
 * and by humans/CI.
 *
 *   node cli/pathwayforge.js presets
 *   node cli/pathwayforge.js preset egfr-mapk > my.pf
 *   node cli/pathwayforge.js validate my.pf [--json] [--strict]
 *   node cli/pathwayforge.js prompt my.pf [--include-uncited]
 *   node cli/pathwayforge.js legend my.pf [--figure 2] [--citation "Created in BioRender. ..."]
 *   node cli/pathwayforge.js checklist my.pf
 *   node cli/pathwayforge.js svg my.pf -o fig.svg [--journal nature-double] [--font 13] [--no-legend]
 *   node cli/pathwayforge.js png my.pf -o fig.png [--dpi 600]          (needs Playwright + Chromium)
 *   node cli/pathwayforge.js convert my.pf --to json|dsl
 *   node cli/pathwayforge.js bundle my.pf -d out/                     (all of the above in one go)
 *
 * Input may be the text DSL (.pf / .txt) or JSON (.json).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const JS = path.join(__dirname, '..', 'js');
const Spec = require(path.join(JS, 'spec.js'));
const Validator = require(path.join(JS, 'validator.js'));
const Layout = require(path.join(JS, 'layout.js'));
const Renderer = require(path.join(JS, 'renderer.js'));
const Prompt = require(path.join(JS, 'prompt-compiler.js'));
const Presets = require(path.join(JS, 'presets.js'));
const Exporter = require(path.join(JS, 'exporter.js'));

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        args[k] = next;
        i++;
      } else args[k] = true;
    } else if (a === '-o' || a === '-d') {
      args[a.slice(1)] = argv[++i];
    } else args._.push(a);
  }
  return args;
}

function loadSpec(file) {
  if (!file) fail('Missing input file.');
  const text = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return { spec: Spec.normalizeSpec(JSON.parse(trimmed)), errors: [] };
  return Spec.parseDSL(text);
}

function fail(msg) {
  process.stderr.write(`pathwayforge: ${msg}\n`);
  process.exit(2);
}

function out(args, content) {
  if (args.o) {
    fs.mkdirSync(path.dirname(path.resolve(args.o)), { recursive: true });
    fs.writeFileSync(args.o, content);
    process.stderr.write(`wrote ${args.o}\n`);
  } else process.stdout.write(content.endsWith('\n') ? content : content + '\n');
}

function formatIssues(res, parseErrors) {
  const lines = [];
  for (const e of parseErrors) lines.push(`  ✖ PARSE line ${e.line}: ${e.message}`);
  const icon = { error: '✖', warning: '▲', info: '·' };
  for (const i of res.issues) lines.push(`  ${icon[i.severity]} ${i.code} ${i.message}`);
  lines.push('');
  lines.push(
    `  ${res.counts.error + parseErrors.length} error(s), ${res.counts.warning} warning(s), ${res.counts.info} note(s) — ${
      res.publicationReady && !parseErrors.length ? 'PUBLICATION-READY SPEC' : 'NOT READY: fix errors and evidence warnings'
    }`
  );
  return lines.join('\n');
}

function renderSvg(spec, args) {
  const fontSize = Number(args.font) || 13;
  const journal = args.journal || spec.meta.journal;
  const L = Layout.layout(spec, { fontSize, workflowPerRow: Number(args['per-row']) || 4 });
  const svg = Renderer.render(spec, { layout: L, journal, fontSize, showLegend: !args['no-legend'], showTitle: !!args.title });
  const typo = Validator.checkTypography({ width: L.width }, journal, fontSize);
  return { svg, L, typo, journal };
}

async function renderPng(svg, widthMm, dpi) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (e) {
    fail('PNG export needs Playwright (npm i -D playwright). Use `svg` instead, or export PNG/TIFF from the browser app.');
  }
  const pxW = Exporter.pixelWidthFor(widthMm, dpi);
  const vb = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  const w = Number(vb[1]);
  const h = Number(vb[2]);
  const scale = pxW / w;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: Math.ceil(w), height: Math.ceil(h) }, deviceScaleFactor: scale });
    const inline = svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/ width="[^"]+" height="[^"]+"/, ` width="${w}" height="${h}"`);
    await page.setContent(`<html><body style="margin:0;background:#fff">${inline}</body></html>`);
    const el = await page.$('svg');
    const buf = await el.screenshot({ type: 'png', omitBackground: false });
    return Exporter.setPngDpi(new Uint8Array(buf), dpi);
  } finally {
    await browser.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const file = args._[1];
  switch (cmd) {
    case 'presets':
      for (const p of Presets.PRESETS) process.stdout.write(`${p.id.padEnd(22)} ${p.category.padEnd(26)} ${p.name}\n`);
      return;
    case 'preset': {
      const p = Presets.PRESETS.find((x) => x.id === file);
      if (!p) fail(`Unknown preset "${file}". Run "presets" to list.`);
      return out(args, p.dsl);
    }
    case 'validate': {
      const { spec, errors } = loadSpec(file);
      const res = Validator.validate(spec);
      const { L } = renderSvg(spec, args);
      const typo = Validator.checkTypography({ width: L.width }, args.journal || spec.meta.journal, Number(args.font) || 13);
      if (args.json) out(args, JSON.stringify({ parseErrors: errors, ...res, typography: typo }, null, 2));
      else {
        process.stdout.write(`Validating "${spec.meta.title}" (${spec.nodes.length} components, ${spec.edges.length} interactions)\n`);
        process.stdout.write(formatIssues(res, errors) + '\n');
        if (typo) process.stdout.write(`  ${typo.ok ? '✓' : '▲'} Typography: ${typo.message}\n`);
      }
      const bad = errors.length || res.counts.error || (args.strict && !res.publicationReady);
      process.exit(bad ? 1 : 0);
      return;
    }
    case 'prompt': {
      const { spec } = loadSpec(file);
      const r = Prompt.compileBioRenderPrompt(spec, { includeUncited: !!args['include-uncited'], compact: !!args.compact });
      return out(args, r.text);
    }
    case 'legend': {
      const { spec } = loadSpec(file);
      const r = Prompt.buildLegend(spec, { figureNumber: args.figure || 1, biorenderCitation: args.citation || '' });
      return out(args, `${r.legend}\n\nReferences\n${r.references.join('\n')}\n`);
    }
    case 'checklist': {
      const { spec } = loadSpec(file);
      const items = Prompt.auditChecklist(spec);
      return out(args, args.json ? JSON.stringify(items, null, 2) : items.map((i) => `- [ ] (${i.group}) ${i.text}`).join('\n'));
    }
    case 'svg': {
      const { spec } = loadSpec(file);
      const { svg, typo } = renderSvg(spec, args);
      if (typo && !typo.ok) process.stderr.write(`warning: ${typo.message}\n`);
      return out(args, svg);
    }
    case 'png': {
      const { spec } = loadSpec(file);
      const { svg, journal } = renderSvg(spec, args);
      const preset = Spec.JOURNAL_PRESETS[journal] || { widthMm: 183 };
      const png = await renderPng(svg, preset.widthMm, Number(args.dpi) || 300);
      if (!args.o) fail('png needs -o <file>');
      fs.writeFileSync(args.o, png);
      process.stderr.write(`wrote ${args.o} (${Exporter.pixelWidthFor(preset.widthMm, Number(args.dpi) || 300)} px wide, ${Number(args.dpi) || 300} dpi)\n`);
      return;
    }
    case 'convert': {
      const { spec } = loadSpec(file);
      return out(args, args.to === 'dsl' ? Spec.toDSL(spec) : JSON.stringify(spec, null, 2));
    }
    case 'bundle': {
      const { spec, errors } = loadSpec(file);
      const dir = args.d || 'figure-bundle';
      fs.mkdirSync(dir, { recursive: true });
      const base = path.basename(file).replace(/\.[^.]+$/, '');
      const res = Validator.validate(spec);
      const { svg, typo } = renderSvg(spec, args);
      fs.writeFileSync(path.join(dir, `${base}.svg`), svg);
      fs.writeFileSync(path.join(dir, `${base}.json`), JSON.stringify(spec, null, 2));
      fs.writeFileSync(path.join(dir, `${base}.biorender-prompt.txt`), Prompt.compileBioRenderPrompt(spec).text + '\n');
      const lg = Prompt.buildLegend(spec, { biorenderCitation: args.citation || '' });
      fs.writeFileSync(path.join(dir, `${base}.legend.md`), `${lg.legend}\n\n**References**\n\n${lg.references.join('\n')}\n`);
      fs.writeFileSync(
        path.join(dir, `${base}.audit-checklist.md`),
        Prompt.auditChecklist(spec).map((i) => `- [ ] (${i.group}) ${i.text}`).join('\n') + '\n'
      );
      fs.writeFileSync(
        path.join(dir, `${base}.validation.txt`),
        formatIssues(res, errors) + (typo ? `\n  Typography: ${typo.message}` : '') + '\n'
      );
      process.stdout.write(`Bundle written to ${dir}/ (svg, json, BioRender prompt, legend, audit checklist, validation report)\n`);
      process.exit(errors.length || res.counts.error ? 1 : 0);
      return;
    }
    default:
      process.stdout.write(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 19).map((l) => l.replace(/^ \* ?/, '')).join('\n') + '\n');
      process.exit(cmd ? 2 : 0);
  }
}

main().catch((e) => fail(e.stack || String(e)));
