// Reproduces VALIDATION.md. Get the images first:
//   curl -LO https://github.com/stardist/stardist/releases/download/0.1.0/dsb2018.zip && unzip dsb2018.zip
//   node tests/benchmark.mjs dsb2018/test
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
require('../js/tiff.js'); require('../js/vision.js');
const { vision: V, tiff: T } = globalThis.HCI, dir = process.argv[2];
if (!dir) { console.error('usage: node tests/benchmark.mjs <folder with images/ and masks/>'); process.exit(1); }
const read = async (f) => { const b = fs.readFileSync(f); return T.readPage(T.open(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), 0); };
const sum = [0, 0, 0], per = [];
for (const f of fs.readdirSync(path.join(dir, 'images')).filter((x) => x.endsWith('.tif'))) {
  const im = await read(path.join(dir, 'images', f)), gt = (await read(path.join(dir, 'masks', f))).bands[0], { width: w, height: h } = im;
  let best = null;
  for (const d of V.diameterHypotheses(im.bands[0], w, h)) {
    const P = V.prepare(im.bands[0], w, h, d);
    for (const c of V.candidates(1)) { const S = V.segmentPrepared(P, c), q = V.score(P, S).total; if (!best || q > best.q) best = { q, S, b: P.b }; }
  }
  const a = V.upscale(best.S, w, h, best.b), A = new Map(), G = new Map(), I = new Map(), inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (let i = 0; i < a.length; i++) { if (a[i]) inc(A, a[i]); if (gt[i]) inc(G, gt[i]); if (a[i] && gt[i]) inc(I, a[i] * 1e5 + gt[i]); }
  let tp = 0; for (const [k, v] of I) if (v / (A.get(Math.floor(k / 1e5)) + G.get(k % 1e5) - v) > 0.5) tp++;
  const r = [tp, A.size - tp, G.size - tp]; r.forEach((x, i) => (sum[i] += x)); per.push((2 * tp) / (2 * tp + r[1] + r[2]));
}
const [tp, fp, fn] = sum;
console.log({ images: per.length, nuclei: tp + fn, precision: +(tp / (tp + fp)).toFixed(3), recall: +(tp / (tp + fn)).toFixed(3), f1: +((2 * tp) / (2 * tp + fp + fn)).toFixed(3), meanF1: +(per.reduce((s, x) => s + x, 0) / per.length).toFixed(3) });
