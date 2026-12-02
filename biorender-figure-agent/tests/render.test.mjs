import test from 'node:test';
import assert from 'node:assert/strict';
import Spec from '../js/spec.js';
import Layout from '../js/layout.js';
import Renderer from '../js/renderer.js';
import Prompt from '../js/prompt-compiler.js';
import Presets from '../js/presets.js';
import Exporter from '../js/exporter.js';

const egfr = Spec.parseDSL(Presets.PRESETS.find((p) => p.id === 'egfr-mapk').dsl).spec;

test('layout is deterministic and keeps nodes inside their compartment band', () => {
  const a = Layout.layout(egfr);
  const b = Layout.layout(egfr);
  assert.deepEqual(a, b);
  const pos = new Map(a.nodes.map((n) => [n.id, n]));
  for (const n of egfr.nodes) {
    const band = a.bands.find((x) => x.comp === n.compartment);
    const p = pos.get(n.id);
    assert.ok(p.y >= band.y && p.y <= band.y + band.h, `${n.id} outside ${n.compartment}`);
  }
});

test('no two nodes overlap in any preset layout', () => {
  for (const pr of Presets.PRESETS) {
    const L = Layout.layout(Spec.parseDSL(pr.dsl).spec);
    for (let i = 0; i < L.nodes.length; i++)
      for (let j = i + 1; j < L.nodes.length; j++) {
        const a = L.nodes[i];
        const b = L.nodes[j];
        const ov = Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2;
        assert.ok(!ov, `${pr.id}: ${a.id} overlaps ${b.id}`);
      }
  }
});

test('manual positions override the automatic layout', () => {
  const s = Spec.clone(egfr);
  s.nodes[0].x = 123;
  s.nodes[0].y = 45;
  const L = Layout.layout(s);
  assert.equal(L.nodes[0].x, 123);
  assert.equal(L.nodes[0].y, 45);
});

test('SVG contains exactly one glyph per component and one path group per interaction', () => {
  const svg = Renderer.render(egfr, { journal: 'nature-double' });
  assert.equal((svg.match(/class="pf-node"/g) || []).length, egfr.nodes.length);
  assert.equal((svg.match(/class="pf-edge"/g) || []).length, egfr.edges.length);
  assert.match(svg, /width="183mm"/);
  assert.ok(!svg.includes('class="pf-uncited"'));
  for (const n of egfr.nodes) assert.ok(svg.includes(`>${n.label.replace(/&/g, '&amp;')}<`), n.label);
});

test('uncited interactions are marked in the SVG and excluded from the BioRender prompt', () => {
  const s = Spec.parseDSL('title: X\nnode A protein @cytoplasm "Alpha"\nnode B protein @cytoplasm "Beta"\nnode C protein @cytoplasm "Gamma"\nA -> B [PMID:1]\nB -> C').spec;
  assert.ok(Renderer.render(s).includes('pf-uncited'));
  const p = Prompt.compileBioRenderPrompt(s);
  assert.equal(p.interactionCount, 1);
  assert.deepEqual(p.excluded, ['e2']);
  assert.match(p.text, /DO NOT DRAW[\s\S]*"Beta" → "Gamma"/);
  assert.equal(Prompt.compileBioRenderPrompt(s, { includeUncited: true }).interactionCount, 2);
});

test('prompt enumerates every component with exact labels and forbids additions', () => {
  const p = Prompt.compileBioRenderPrompt(egfr);
  assert.equal(p.componentCount, egfr.nodes.length);
  for (const n of egfr.nodes) assert.ok(p.text.includes(`"${n.label}"`), n.label);
  assert.match(p.text, /Do not add, remove, merge/);
  assert.match(p.text, /no photorealistic rendering/);
  assert.match(p.text, /"ERK1\/2" \[the copy in the cytoplasm\] → "ERK1\/2" \[the copy in the nucleus\]/);
  assert.match(p.text, /Do not draw a figure title/);
  assert.match(p.text, /Text in square brackets is guidance for you only/);
});

test('legend numbers references in citation order and compresses ranges', () => {
  const lg = Prompt.buildLegend(egfr, { figureNumber: 3 });
  assert.match(lg.legend, /^Figure 3 \| EGFR–RAS–MAPK signalling\./);
  assert.match(lg.legend, /refs\. 1–4/);
  assert.equal(lg.references.length, 4);
  assert.match(lg.references[0], /^1\. Lemmon MA/);
  assert.equal(Prompt.compressRange([1, 2, 3, 5, 7, 8]), '1–3, 5, 7, 8');
});

test('audit checklist covers every component, interaction and global checks', () => {
  const items = Prompt.auditChecklist(egfr);
  assert.equal(items.filter((i) => i.group === 'Components').length, egfr.nodes.length);
  assert.equal(items.filter((i) => i.group === 'Interactions').length, egfr.edges.length);
  assert.ok(items.some((i) => i.id === 'global:extra'));
});

test('PNG pHYs chunk is injected with correct CRC and DPI', () => {
  // Minimal 1×1 PNG
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const src = Uint8Array.from(Buffer.from(b64, 'base64'));
  const out = Exporter.setPngDpi(src, 600);
  const buf = Buffer.from(out);
  const i = buf.indexOf('pHYs');
  assert.ok(i > 0);
  assert.equal(buf.readUInt32BE(i + 4), Math.round(600 / 0.0254));
  assert.equal(buf[i + 12], 1);
  assert.equal(buf.readUInt32BE(i + 13), Exporter.crc32(out.subarray(i, i + 13)));
  // idempotent: re-applying replaces rather than duplicates
  const twice = Buffer.from(Exporter.setPngDpi(out, 300));
  assert.equal(twice.toString('latin1').split('pHYs').length - 1, 1);
});

test('TIFF encoder writes a valid little-endian RGB header with resolution', () => {
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0]);
  const t = Buffer.from(Exporter.encodeTiff(rgba, 2, 1, 300));
  assert.equal(t.toString('latin1', 0, 2), 'II');
  assert.equal(t.readUInt16LE(2), 42);
  const dataOff = t.length - 6;
  assert.deepEqual([...t.subarray(dataOff)], [255, 0, 0, 255, 255, 255]); // transparent → white
  assert.equal(Exporter.pixelWidthFor(183, 300), 2161);
});
