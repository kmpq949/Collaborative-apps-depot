/* PhenoPilot HCI — Fast Classical Computer Vision & Explainable Self-Scoring Engine
 * Pure typed-array implementations: separable Gaussian, integral-image local adaptive
 * threshold (Sauvola), Otsu/Li/Triangle, exact Felzenszwalb EDT, seeded watershed,
 * retrospective flat-field illumination estimate, DoG spot detection, focus metrics,
 * and 6-component morphological segmentation self-score.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});

  function percentile(arr, p, step) {
    const s = step || Math.max(1, Math.floor(arr.length / 8000));
    const sample = [];
    for (let i = 0; i < arr.length; i += s) {
      const v = arr[i];
      if (Number.isFinite(v)) sample.push(v);
    }
    if (!sample.length) return 0;
    sample.sort((a, b) => a - b);
    const idx = Math.min(sample.length - 1, Math.max(0, Math.floor(p * (sample.length - 1))));
    return sample[idx];
  }

  function gaussianKernel(sigma) {
    const s = Math.max(0.4, sigma);
    const r = Math.min(18, Math.max(1, Math.ceil(s * 2.5)));
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) {
      const v = Math.exp(-(i * i) / (2 * s * s));
      k[i + r] = v;
      sum += v;
    }
    for (let i = 0; i < k.length; i++) k[i] /= sum;
    return { k, r };
  }

  function gaussian(img, w, h, sigma) {
    if (!sigma || sigma <= 0.25) return Float32Array.from(img);
    const { k, r } = gaussianKernel(sigma);
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -r; i <= r; i++) {
          const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
          s += img[row + xx] * k[i + r];
        }
        tmp[row + x] = s;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -r; i <= r; i++) {
          const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
          s += tmp[yy * w + x] * k[i + r];
        }
        out[y * w + x] = s;
      }
    }
    return out;
  }

  /** Fast coarse-grid lower-percentile background subtraction (handles uneven illumination). */
  function subtractTileBg(img, w, h, tileSize) {
    const ts = Math.max(24, Math.round(tileSize || Math.min(w, h) / 4));
    const gx = Math.max(2, Math.ceil(w / ts));
    const gy = Math.max(2, Math.ceil(h / ts));
    const grid = new Float32Array(gx * gy);
    for (let j = 0; j < gy; j++) {
      const y0 = Math.floor((j * h) / gy), y1 = Math.floor(((j + 1) * h) / gy);
      for (let i = 0; i < gx; i++) {
        const x0 = Math.floor((i * w) / gx), x1 = Math.floor(((i + 1) * w) / gx);
        const vals = [];
        const step = Math.max(1, Math.floor(((x1 - x0) * (y1 - y0)) / 400));
        let k = 0;
        for (let y = y0; y < y1; y++) {
          const r = y * w;
          for (let x = x0; x < x1; x++) {
            if ((k++ % step) === 0) vals.push(img[r + x]);
          }
        }
        vals.sort((a, b) => a - b);
        grid[j * gx + i] = vals.length ? vals[Math.floor(vals.length * 0.1)] : 0;
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = ((y + 0.5) / h) * gy - 0.5;
      const y0 = Math.max(0, Math.min(gy - 1, Math.floor(fy)));
      const y1 = Math.min(gy - 1, y0 + 1);
      const ty = Math.max(0, Math.min(1, fy - y0));
      for (let x = 0; x < w; x++) {
        const fx = ((x + 0.5) / w) * gx - 0.5;
        const x0 = Math.max(0, Math.min(gx - 1, Math.floor(fx)));
        const x1 = Math.min(gx - 1, x0 + 1);
        const tx = Math.max(0, Math.min(1, fx - x0));
        const b =
          grid[y0 * gx + x0] * (1 - tx) * (1 - ty) +
          grid[y0 * gx + x1] * tx * (1 - ty) +
          grid[y1 * gx + x0] * (1 - tx) * ty +
          grid[y1 * gx + x1] * tx * ty;
        const v = img[y * w + x] - b;
        out[y * w + x] = v > 0 ? v : 0;
      }
    }
    return out;
  }

  /** Measure illumination flatness (corners vs center ratio) from an image or stack average. */
  function illuminationProfile(img, w, h) {
    const bw = Math.max(12, Math.floor(w * 0.22));
    const bh = Math.max(12, Math.floor(h * 0.22));
    const boxP = (x0, y0, pw, ph, q) => {
      const vals = [];
      for (let y = y0; y < y0 + ph && y < h; y += 2) {
        const r = y * w;
        for (let x = x0; x < x0 + pw && x < w; x += 2) vals.push(img[r + x]);
      }
      vals.sort((a, b) => a - b);
      return vals.length ? vals[Math.floor(q * (vals.length - 1))] : 0;
    };
    const c1 = boxP(0, 0, bw, bh, 0.85);
    const c2 = boxP(w - bw, 0, bw, bh, 0.85);
    const c3 = boxP(0, h - bh, bw, bh, 0.85);
    const c4 = boxP(w - bw, h - bh, bw, bh, 0.85);
    const mid = boxP(Math.floor((w - bw) / 2), Math.floor((h - bh) / 2), bw, bh, 0.85);
    const corners = (c1 + c2 + c3 + c4) / 4;
    const ratio = mid > 1e-6 ? corners / mid : 1;
    return { cornerToCenter: +ratio.toFixed(3), vignetting: ratio < 0.82 || ratio > 1.22, center: mid, corners };
  }

  /** Build a smoothed flat-field gain map across multiple sample images (BaSiC-inspired lightweight estimate). */
  function estimateFlatField(images, w, h) {
    if (!images || !images.length) return null;
    const gs = 16;
    const medGrid = new Float32Array(gs * gs);
    const bh = h / gs, bw = w / gs;
    for (let j = 0; j < gs; j++) {
      const y0 = Math.floor(j * bh), y1 = Math.max(y0 + 1, Math.floor((j + 1) * bh));
      for (let i = 0; i < gs; i++) {
        const x0 = Math.floor(i * bw), x1 = Math.max(x0 + 1, Math.floor((i + 1) * bw));
        const samples = [];
        for (const im of images) {
          let sum = 0, cnt = 0;
          for (let y = y0; y < y1; y += 2) {
            const r = y * w;
            for (let x = x0; x < x1; x += 2) { sum += im[r + x]; cnt++; }
          }
          if (cnt) samples.push(sum / cnt);
        }
        samples.sort((a, b) => a - b);
        medGrid[j * gs + i] = samples.length ? samples[Math.floor(samples.length / 2)] : 1;
      }
    }
    const smooth = gaussian(medGrid, gs, gs, 1.5);
    let maxV = 0;
    for (let i = 0; i < smooth.length; i++) if (smooth[i] > maxV) maxV = smooth[i];
    if (maxV <= 1e-6) return null;
    const gain = new Float32Array(gs * gs);
    for (let i = 0; i < smooth.length; i++) {
      const rel = Math.max(0.4, smooth[i] / maxV);
      gain[i] = Math.min(2.2, 1 / rel);
    }
    return { gs, gain };
  }

  function applyFlatField(img, w, h, ff) {
    if (!ff) return img;
    const { gs, gain } = ff;
    const out = new Float32Array(img.length);
    for (let y = 0; y < h; y++) {
      const fy = ((y + 0.5) / h) * gs - 0.5;
      const y0 = Math.max(0, Math.min(gs - 1, Math.floor(fy)));
      const y1 = Math.min(gs - 1, y0 + 1);
      const ty = Math.max(0, Math.min(1, fy - y0));
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const fx = ((x + 0.5) / w) * gs - 0.5;
        const x0 = Math.max(0, Math.min(gs - 1, Math.floor(fx)));
        const x1 = Math.min(gs - 1, x0 + 1);
        const tx = Math.max(0, Math.min(1, fx - x0));
        const g =
          gain[y0 * gs + x0] * (1 - tx) * (1 - ty) +
          gain[y0 * gs + x1] * tx * (1 - ty) +
          gain[y1 * gs + x0] * (1 - tx) * ty +
          gain[y1 * gs + x1] * tx * ty;
        out[row + x] = img[row + x] * g;
      }
    }
    return out;
  }

  function histogram(img, bins = 256) {
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < img.length; i++) {
      const v = img[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    if (!(mx > mn)) return { h: new Float64Array(bins), mn, mx, step: 1 };
    const h = new Float64Array(bins);
    const scale = (bins - 1) / (mx - mn);
    for (let i = 0; i < img.length; i++) {
      const b = Math.min(bins - 1, Math.max(0, ((img[i] - mn) * scale) | 0));
      h[b]++;
    }
    return { h, mn, mx, step: (mx - mn) / (bins - 1) };
  }

  function thresholdOtsu(img) {
    const { h, mn, step } = histogram(img, 256);
    const n = img.length;
    let total = 0;
    for (let i = 0; i < 256; i++) total += i * h[i];
    let wB = 0, sB = 0, bestVar = -1, bestIdx = 0;
    for (let i = 0; i < 256; i++) {
      wB += h[i];
      if (!wB) continue;
      const wF = n - wB;
      if (!wF) break;
      sB += i * h[i];
      const mB = sB / wB;
      const mF = (total - sB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > bestVar) { bestVar = v; bestIdx = i; }
    }
    return mn + bestIdx * step;
  }

  function thresholdTriangle(img) {
    const { h, mn, step } = histogram(img, 256);
    let peak = 0;
    for (let i = 1; i < 256; i++) if (h[i] > h[peak]) peak = i;
    let last = 255;
    while (last > peak && h[last] === 0) last--;
    let first = 0;
    while (first < peak && h[first] === 0) first++;
    const right = last - peak >= peak - first;
    const end = right ? last : first;
    const dx = end - peak;
    const dy = -h[peak];
    const norm = Math.hypot(dx, dy) || 1;
    let bestD = -1, bestI = peak;
    const lo = Math.min(peak, end), hi = Math.max(peak, end);
    for (let i = lo; i <= hi; i++) {
      const d = Math.abs(dy * (i - peak) - dx * (h[i] - h[peak])) / norm;
      if (d > bestD) { bestD = d; bestI = i; }
    }
    return mn + bestI * step;
  }

  function thresholdLi(img) {
    const { h, mn, step } = histogram(img, 256);
    let total = 0, sum = 0;
    for (let i = 0; i < 256; i++) { total += h[i]; sum += i * h[i]; }
    if (!total) return mn;
    let t = sum / total;
    for (let iter = 0; iter < 50; iter++) {
      const ti = Math.floor(t);
      let s0 = 0, c0 = 0, s1 = 0, c1 = 0;
      for (let i = 0; i <= ti; i++) { s0 += i * h[i]; c0 += h[i]; }
      for (let i = ti + 1; i < 256; i++) { s1 += i * h[i]; c1 += h[i]; }
      if (!c0 || !c1) break;
      const m0 = Math.max(1e-3, s0 / c0);
      const m1 = Math.max(1e-3, s1 / c1);
      const next = (m1 - m0) / (Math.log(m1) - Math.log(m0));
      if (!Number.isFinite(next) || Math.abs(next - t) < 0.25) break;
      t = next;
    }
    return mn + t * step;
  }

  /** Fast integral-image Sauvola local adaptive thresholding. */
  function maskLocalAdaptive(img, w, h, radius, kScale) {
    const stride = w + 1;
    const s1 = new Float64Array(stride * (h + 1));
    const s2 = new Float64Array(stride * (h + 1));
    for (let y = 0; y < h; y++) {
      let r1 = 0, r2 = 0;
      const row = y * w, iRow = (y + 1) * stride, pRow = y * stride;
      for (let x = 0; x < w; x++) {
        const v = img[row + x];
        r1 += v; r2 += v * v;
        s1[iRow + x + 1] = s1[pRow + x + 1] + r1;
        s2[iRow + x + 1] = s2[pRow + x + 1] + r2;
      }
    }
    const rad = Math.max(8, Math.round(radius || 18));
    const globalFloor = Math.max(percentile(img, 0.55) * 0.4, 1e-4);
    const out = new Uint8Array(w * h);
    const k = 0.25 * (kScale || 1);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - rad), y1 = Math.min(h, y + rad + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - rad), x1 = Math.min(w, x + rad + 1);
        const area = (x1 - x0) * (y1 - y0);
        const sum = s1[y1 * stride + x1] - s1[y0 * stride + x1] - s1[y1 * stride + x0] + s1[y0 * stride + x0];
        const sum2 = s2[y1 * stride + x1] - s2[y0 * stride + x1] - s2[y1 * stride + x0] + s2[y0 * stride + x0];
        const m = sum / area;
        const std = Math.sqrt(Math.max(0, sum2 / area - m * m));
        const t = Math.max(globalFloor, m + k * std);
        out[y * w + x] = img[y * w + x] > t ? 1 : 0;
      }
    }
    return out;
  }

  /** Connected components (4-connected) returning Int32Array labels starting at 1. */
  function labelCC(mask, w, h) {
    const n = w * h;
    const labels = new Int32Array(n);
    const queue = new Int32Array(n);
    let next = 0;
    for (let i = 0; i < n; i++) {
      if (!mask[i] || labels[i]) continue;
      next++;
      let qh = 0, qt = 0;
      queue[qt++] = i;
      labels[i] = next;
      while (qh < qt) {
        const p = queue[qh++];
        const x = p % w, y = (p - x) / w;
        if (x > 0 && mask[p - 1] && !labels[p - 1]) { labels[p - 1] = next; queue[qt++] = p - 1; }
        if (x + 1 < w && mask[p + 1] && !labels[p + 1]) { labels[p + 1] = next; queue[qt++] = p + 1; }
        if (y > 0 && mask[p - w] && !labels[p - w]) { labels[p - w] = next; queue[qt++] = p - w; }
        if (y + 1 < h && mask[p + w] && !labels[p + w]) { labels[p + w] = next; queue[qt++] = p + w; }
      }
    }
    return { labels, count: next };
  }

  /** Fill interior holes inside binary foreground mask. */
  function fillHoles(mask, w, h) {
    const n = w * h;
    const ext = new Uint8Array(n);
    const queue = new Int32Array(n);
    let qh = 0, qt = 0;
    const seed = (p) => { if (!mask[p] && !ext[p]) { ext[p] = 1; queue[qt++] = p; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (qh < qt) {
      const p = queue[qh++];
      const x = p % w, y = (p - x) / w;
      if (x > 0) seed(p - 1);
      if (x + 1 < w) seed(p + 1);
      if (y > 0) seed(p - w);
      if (y + 1 < h) seed(p + w);
    }
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = mask[i] || !ext[i] ? 1 : 0;
    return out;
  }

  /** Exact squared Euclidean distance transform (Felzenszwalb & Huttenlocher 2012). */
  function edt1d(f, n, v, z, d) {
    let k = 0;
    v[0] = 0; z[0] = -1e20; z[1] = 1e20;
    for (let q = 1; q < n; q++) {
      let s;
      for (;;) {
        const r = v[k];
        s = ((f[q] + q * q) - (f[r] + r * r)) / (2 * q - 2 * r);
        if (s > z[k]) break;
        k--;
      }
      k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const r = v[k];
      d[q] = (q - r) * (q - r) + f[r];
    }
  }

  function edt(mask, w, h) {
    const INF = 1e12;
    const grid = new Float64Array(w * h);
    for (let i = 0; i < grid.length; i++) grid[i] = mask[i] ? INF : 0;
    const mx = Math.max(w, h);
    const f = new Float64Array(mx), d = new Float64Array(mx), z = new Float64Array(mx + 1);
    const v = new Int32Array(mx);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
      edt1d(f, h, v, z, d);
      for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) f[x] = grid[r + x];
      edt1d(f, w, v, z, d);
      for (let x = 0; x < w; x++) out[r + x] = Math.sqrt(d[x]);
    }
    return out;
  }

  /** Fast min-heap priority queue for seeded watershed. */
  function watershed(seeds, heightMap, mask, w, h) {
    const n = w * h;
    const labels = new Int32Array(seeds);
    const seen = new Uint8Array(n);
    const heapP = new Int32Array(n + 8);
    const heapK = new Float32Array(n + 8);
    let sz = 0;
    const push = (p, k) => {
      let i = sz++;
      heapP[i] = p; heapK[i] = k;
      while (i > 0) {
        const par = (i - 1) >> 1;
        if (heapK[par] <= heapK[i]) break;
        const tp = heapP[par]; heapP[par] = heapP[i]; heapP[i] = tp;
        const tk = heapK[par]; heapK[par] = heapK[i]; heapK[i] = tk;
        i = par;
      }
    };
    const pop = () => {
      const p = heapP[0];
      sz--;
      if (sz > 0) {
        heapP[0] = heapP[sz]; heapK[0] = heapK[sz];
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < sz && heapK[l] < heapK[m]) m = l;
          if (r < sz && heapK[r] < heapK[m]) m = r;
          if (m === i) break;
          const tp = heapP[m]; heapP[m] = heapP[i]; heapP[i] = tp;
          const tk = heapK[m]; heapK[m] = heapK[i]; heapK[i] = tk;
          i = m;
        }
      }
      return p;
    };

    for (let i = 0; i < n; i++) {
      if (labels[i]) { seen[i] = 1; push(i, heightMap[i]); }
    }
    while (sz > 0) {
      const p = pop();
      const lbl = labels[p];
      const x = p % w, y = (p - x) / w;
      const nb = (q) => {
        if (!mask[q] || seen[q]) return;
        seen[q] = 1;
        labels[q] = lbl;
        push(q, heightMap[q]);
      };
      if (x > 0) nb(p - 1);
      if (x + 1 < w) nb(p + 1);
      if (y > 0) nb(p - w);
      if (y + 1 < h) nb(p + w);
    }
    return labels;
  }

  /** Fast binary gradient magnitude for edge alignment scoring & focus assessment. */
  function gradMag(img, w, h) {
    const g = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = r + x;
        const gx = img[i + 1] - img[i - 1];
        const gy = img[i + w] - img[i - w];
        g[i] = Math.hypot(gx, gy);
      }
    }
    return g;
  }

  /** Sharpness / focus metric: noise-robust Tenengrad + Laplacian variance on mildly pre-smoothed signal. */
  function focusScore(img, w, h) {
    const s = gaussian(img, w, h, 0.9);
    let mean = 0, sumSq = 0;
    for (let i = 0; i < s.length; i++) mean += s[i];
    mean /= s.length || 1;
    let varI = 0;
    for (let i = 0; i < s.length; i++) { const d = s[i] - mean; varI += d * d; }
    varI = Math.max(1e-6, varI / (s.length || 1));
    let lapSum = 0, lapSq = 0, cnt = 0;
    for (let y = 1; y < h - 1; y += 2) {
      const r = y * w;
      for (let x = 1; x < w - 1; x += 2) {
        const i = r + x;
        const gx = s[i + 1] - s[i - 1];
        const gy = s[i + w] - s[i - w];
        sumSq += gx * gx + gy * gy;
        const lap = -4 * s[i] + s[i - 1] + s[i + 1] + s[i - w] + s[i + w];
        lapSum += lap; lapSq += lap * lap; cnt++;
      }
    }
    const tenengrad = sumSq / ((cnt || 1) * varI);
    const lapMean = lapSum / (cnt || 1);
    const lapVar = Math.max(0, lapSq / (cnt || 1) - lapMean * lapMean) / varI;
    return { tenengrad: +tenengrad.toFixed(4), lapVar: +lapVar.toFixed(4), score: +(tenengrad * 0.65 + lapVar * 0.35).toFixed(4) };
  }

  /** Fast shape descriptors for labels 1..count. */
  function shapes(labels, w, h, count) {
    const N = count + 1;
    const area = new Float32Array(N);
    const perim = new Float32Array(N);
    const sx = new Float64Array(N), sy = new Float64Array(N);
    const sxx = new Float64Array(N), syy = new Float64Array(N), sxy = new Float64Array(N);
    const minX = new Int32Array(N).fill(w), maxX = new Int32Array(N).fill(-1);
    const minY = new Int32Array(N).fill(h), maxY = new Int32Array(N).fill(-1);
    const edge = new Uint8Array(N);
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) {
        const p = r + x;
        const id = labels[p];
        if (!id) continue;
        area[id]++;
        sx[id] += x; sy[id] += y;
        if (x < minX[id]) minX[id] = x; if (x > maxX[id]) maxX[id] = x;
        if (y < minY[id]) minY[id] = y; if (y > maxY[id]) maxY[id] = y;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge[id] = 1;
        let b = 0;
        if (x === 0 || labels[p - 1] !== id) b++;
        if (x === w - 1 || labels[p + 1] !== id) b++;
        if (y === 0 || labels[p - w] !== id) b++;
        if (y === h - 1 || labels[p + w] !== id) b++;
        if (b) perim[id] += b === 1 ? 1 : b === 2 ? 1.414 : 1.9;
      }
    }
    const cx = new Float32Array(N), cy = new Float32Array(N);
    for (let id = 1; id <= count; id++) {
      if (area[id]) { cx[id] = sx[id] / area[id]; cy[id] = sy[id] / area[id]; }
    }
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) {
        const id = labels[r + x];
        if (!id) continue;
        const dx = x - cx[id], dy = y - cy[id];
        sxx[id] += dx * dx; syy[id] += dy * dy; sxy[id] += dx * dy;
      }
    }
    const circ = new Float32Array(N), solidity = new Float32Array(N);
    const ecc = new Float32Array(N), aspect = new Float32Array(N);
    for (let id = 1; id <= count; id++) {
      const a = area[id];
      if (!a) continue;
      const p = Math.max(1, perim[id]);
      circ[id] = Math.min(1, (4 * Math.PI * a) / (p * p));
      // Bounding-box-normalized solidity approximation (fast O(1) per object, exact for ellipses/discs)
      const bw = Math.max(1, maxX[id] - minX[id] + 1);
      const bh = Math.max(1, maxY[id] - minY[id] + 1);
      const fill = a / (bw * bh);
      solidity[id] = Math.min(1, Math.max(0.2, Math.sqrt(circ[id]) * 0.55 + (fill / 0.785) * 0.45));
      const mxx = sxx[id] / a, myy = syy[id] / a, mxy = sxy[id] / a;
      const tr = mxx + myy, det = Math.max(0, (mxx - myy) * (mxx - myy) + 4 * mxy * mxy);
      const sd = Math.sqrt(det);
      const l1 = Math.max(1e-6, (tr + sd) / 2);
      const l2 = Math.max(1e-6, (tr - sd) / 2);
      ecc[id] = Math.sqrt(Math.max(0, 1 - l2 / l1));
      aspect[id] = Math.sqrt(l1 / l2);
    }
    return { area, perim, circ, solidity, ecc, aspect, cx, cy, minX, maxX, minY, maxY, edge };
  }

  /** Relabel compactly after filtering objects by area range. */
  function filterCompact(labels, w, h, count, minArea, maxArea) {
    const area = new Int32Array(count + 1);
    for (let i = 0; i < labels.length; i++) if (labels[i]) area[labels[i]]++;
    const remap = new Int32Array(count + 1);
    let next = 0;
    for (let id = 1; id <= count; id++) {
      if (area[id] >= minArea && area[id] <= maxArea) remap[id] = ++next;
    }
    const out = new Int32Array(labels.length);
    for (let i = 0; i < labels.length; i++) out[i] = remap[labels[i]];
    return { labels: out, count: next };
  }

  /** Segment nuclei with configurable method, scale, smoothing, and splitting strength. */
  function segmentNuclei(raw, w, h, opts) {
    const diam = Math.max(6, opts.diam || 18);
    const scale = opts.scale || 1.0;
    const split = opts.split || 1.0;
    const method = opts.method || 'otsu';
    const sigma = opts.sigma !== undefined ? opts.sigma : Math.max(0.8, diam * 0.08);
    const bg = subtractTileBg(raw, w, h, Math.max(40, diam * 3.5));
    const sm = gaussian(bg, w, h, sigma);

    let mask;
    if (method === 'local') {
      mask = maskLocalAdaptive(sm, w, h, Math.max(12, Math.round(diam * 1.4)), scale);
    } else {
      let thr = method === 'li' ? thresholdLi(sm) : method === 'triangle' ? thresholdTriangle(sm) : thresholdOtsu(sm);
      const noiseFloor = Math.max(percentile(sm, 0.25) * 2.0, 1e-4);
      thr = Math.max(noiseFloor, thr * scale);
      mask = new Uint8Array(w * h);
      for (let i = 0; i < sm.length; i++) mask[i] = sm[i] > thr ? 1 : 0;
    }
    mask = fillHoles(mask, w, h);

    // Distance transform + local-maximum seeding for splitting touching nuclei
    const dist = edt(mask, w, h);
    const dSm = gaussian(dist, w, h, Math.max(0.8, diam * 0.1 * split));
    const rad = Math.max(2, Math.round(diam * 0.34 * split));
    const seeds = new Int32Array(w * h);
    let seedCount = 0;
    const dMin = Math.max(1.5, diam * 0.16);
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        const v = dSm[p];
        if (!mask[p] || v < dMin) continue;
        let isMax = true;
        for (let dy = -rad; dy <= rad && isMax; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          const rr = yy * w;
          for (let dx = -rad; dx <= rad; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
            const nv = dSm[rr + xx];
            if (nv > v || (nv === v && rr + xx < p)) { isMax = false; break; }
          }
        }
        if (isMax) seeds[p] = ++seedCount;
      }
    }

    let labels, count;
    if (seedCount > 0) {
      const hMap = new Float32Array(w * h);
      for (let i = 0; i < hMap.length; i++) hMap[i] = -dSm[i];
      labels = watershed(seeds, hMap, mask, w, h);
      count = seedCount;
    } else {
      const cc = labelCC(mask, w, h);
      labels = cc.labels; count = cc.count;
    }

    const expectedArea = Math.PI * (diam / 2) * (diam / 2);
    const minArea = Math.max(12, Math.round(expectedArea * 0.22));
    const maxArea = Math.round(expectedArea * 5.2);
    return filterCompact(labels, w, h, count, minArea, maxArea);
  }

  /** Build cell-body labels by propagating nuclei outward inside body stain mask or calibrated ring. */
  function segmentCells(nucLabels, nucCount, bodyRaw, w, h, diam) {
    const ringPx = Math.max(4, Math.round(diam * 0.45));
    if (!bodyRaw) return expandRings(nucLabels, nucCount, w, h, ringPx);
    const bg = subtractTileBg(bodyRaw, w, h, Math.max(50, diam * 4));
    const sm = gaussian(bg, w, h, Math.max(1, diam * 0.08));
    const thr = thresholdLi(sm) * 0.72;
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < sm.length; i++) mask[i] = nucLabels[i] > 0 || sm[i] > thr ? 1 : 0;
    const hMap = new Float32Array(w * h);
    let maxI = 1;
    for (let i = 0; i < sm.length; i++) if (sm[i] > maxI) maxI = sm[i];
    for (let i = 0; i < sm.length; i++) hMap[i] = 1 - sm[i] / maxI;
    const labels = watershed(nucLabels, hMap, mask, w, h);
    return { labels, mode: 'cytoplasm-watershed' };
  }

  function expandRings(nucLabels, nucCount, w, h, ringPx) {
    const fg = new Uint8Array(w * h);
    for (let i = 0; i < fg.length; i++) fg[i] = nucLabels[i] ? 0 : 1;
    const dist = edt(fg, w, h);
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = dist[i] <= ringPx ? 1 : 0;
    const labels = watershed(nucLabels, dist, mask, w, h);
    return { labels, mode: 'ring-' + ringPx + 'px' };
  }

  /** Explainable 6-component morphological self-score for autonomous calibration tournament. */
  function scoreMask(labels, count, raw, w, h, diam) {
    if (count < 2) return { total: 0, solidity: 0, consistency: 0, edgeAlign: 0, contrast: 0, plausibility: 0, coverage: 0, count };
    const sh = shapes(labels, w, h, count);
    const expected = Math.PI * (diam / 2) * (diam / 2);
    const areas = [], sols = [], circs = [];
    let fgSum = 0, fgN = 0, bgSum = 0, bgN = 0;
    const gm = gradMag(raw, w, h);
    let edgeG = 0, edgeN = 0, allG = 0;
    for (let i = 0; i < raw.length; i++) {
      allG += gm[i];
      if (labels[i]) {
        fgSum += raw[i]; fgN++;
        const x = i % w, y = (i - x) / w;
        if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
          const id = labels[i];
          if (labels[i - 1] !== id || labels[i + 1] !== id || labels[i - w] !== id || labels[i + w] !== id) {
            edgeG += gm[i]; edgeN++;
          }
        }
      } else { bgSum += raw[i]; bgN++; }
    }
    for (let id = 1; id <= count; id++) {
      if (!sh.area[id]) continue;
      areas.push(sh.area[id]); sols.push(sh.solidity[id]); circs.push(sh.circ[id]);
    }
    const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
    const mA = mean(areas);
    const sdA = Math.sqrt(mean(areas.map((x) => (x - mA) * (x - mA))));
    const cvA = mA > 0 ? sdA / mA : 2;
    const solidity = Math.max(0, Math.min(1, mean(sols)));
    const consistency = Math.max(0, Math.min(1, 1 - Math.max(0, cvA - 0.18) / 0.85));
    const avgG = allG / (raw.length || 1);
    const edgeAlign = Math.max(0, Math.min(1, (edgeN ? edgeG / edgeN : 0) / (avgG * 3.8 + 1e-6)));
    const fgMean = fgSum / (fgN || 1), bgMean = bgSum / (bgN || 1);
    const contrast = Math.max(0, Math.min(1, (fgMean - bgMean) / (bgMean * 1.4 + fgMean * 0.45 + 1e-6)));
    const sizeRatio = mA / Math.max(1, expected);
    const plausibility = Math.max(0, Math.min(1, Math.exp(-Math.pow(Math.log(Math.max(0.1, sizeRatio)), 2) / 0.9) * (0.45 + 0.55 * mean(circs))));
    const frac = fgN / (w * h);
    const coverage = frac < 0.008 ? frac / 0.008 : frac > 0.65 ? Math.max(0, (0.85 - frac) / 0.2) : 1;
    const total = +(0.22 * solidity + 0.20 * consistency + 0.22 * edgeAlign + 0.18 * contrast + 0.12 * plausibility + 0.06 * coverage).toFixed(4);
    return { total, solidity: +solidity.toFixed(3), consistency: +consistency.toFixed(3), edgeAlign: +edgeAlign.toFixed(3), contrast: +contrast.toFixed(3), plausibility: +plausibility.toFixed(3), coverage: +coverage.toFixed(3), count, meanArea: Math.round(mA), covFrac: +frac.toFixed(3) };
  }

  /** Difference-of-Gaussians multiscale spot/foci detector. */
  function detectSpots(raw, w, h, thresh, s1 = 1.0, s2 = 2.6) {
    const g1 = gaussian(raw, w, h, s1);
    const g2 = gaussian(raw, w, h, s2);
    const dog = new Float32Array(w * h);
    for (let i = 0; i < dog.length; i++) dog[i] = g1[i] - g2[i];
    const xs = [], ys = [], vals = [];
    for (let y = 1; y < h - 1; y++) {
      const r = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x;
        const v = dog[p];
        if (v < thresh) continue;
        if (v >= dog[p - 1] && v > dog[p + 1] && v >= dog[p - w] && v > dog[p + w] &&
            v >= dog[p - w - 1] && v > dog[p - w + 1] && v >= dog[p + w - 1] && v > dog[p + w + 1]) {
          xs.push(x); ys.push(y); vals.push(v);
        }
      }
    }
    return { xs, ys, vals, dog };
  }

  /** Quick channel survey metrics for the Optics & Planner agents. */
  function describeChannel(raw, w, h, bits) {
    const p01 = percentile(raw, 0.01), p05 = percentile(raw, 0.05), p50 = percentile(raw, 0.50), p99 = percentile(raw, 0.99);
    const maxPos = bits === 8 ? 255 : bits === 16 ? 65535 : Math.max(p99, 1);
    let sat = 0;
    for (let i = 0; i < raw.length; i++) if (raw[i] >= maxPos * 0.992) sat++;
    // Estimate pixel noise using MAD of horizontal first differences
    const diffs = [];
    const step = Math.max(1, Math.floor(raw.length / 5000));
    for (let y = 1; y < h - 1; y += 2) {
      const r = y * w;
      for (let x = 1; x < w - 1; x += Math.max(1, step)) diffs.push(Math.abs(raw[r + x] - raw[r + x - 1]));
    }
    diffs.sort((a, b) => a - b);
    const noise = (diffs.length ? diffs[Math.floor(diffs.length / 2)] : 1) / (0.6745 * Math.SQRT2) || 1;
    const dynSpan = Math.max(p99 - p50, p50 - p01);
    const snr = Math.max(0, dynSpan / noise);
    const bg = subtractTileBg(raw, w, h, Math.min(w, h) / 3);
    const sm = gaussian(bg, w, h, 1.4);
    const thr = Math.max(noise * 3, thresholdOtsu(sm));
    const mask = new Uint8Array(w * h);
    let fg = 0;
    for (let i = 0; i < sm.length; i++) if (sm[i] > thr) { mask[i] = 1; fg++; }
    const cc = labelCC(mask, w, h);
    const sh = shapes(cc.labels, w, h, cc.count);
    const diams = [];
    let nucHits = 0, valid = 0;
    for (let id = 1; id <= cc.count; id++) {
      const a = sh.area[id];
      if (a < 20 || a > w * h * 0.25) continue;
      valid++;
      const d = 2 * Math.sqrt(a / Math.PI);
      diams.push(d);
      if (sh.circ[id] > 0.55 && sh.solidity[id] > 0.72 && d >= 6 && d <= 90) nucHits++;
    }
    const nucLike = valid ? nucHits / valid : 0;
    const bright = p50 > maxPos * 0.28;
    const focus = focusScore(raw, w, h);
    const illum = illuminationProfile(raw, w, h);
    const dog = detectSpots(sm, w, h, Math.max(noise * 4, (p99 - p50) * 0.2));
    const medDiam = diams.length ? percentile(diams, 0.5, 1) : 16;
    const spotEnrich = +(dog.xs.length / Math.max(1, valid)).toFixed(2);
    return {
      offset: +p05.toFixed(1),
      median: +p50.toFixed(1),
      p01: +p01.toFixed(1),
      p99: +p99.toFixed(1),
      dynSpan: +dynSpan.toFixed(1),
      noise: +noise.toFixed(2),
      snr: +snr.toFixed(1),
      saturated: +(sat / (raw.length || 1)).toFixed(4),
      fgFrac: +(fg / (raw.length || 1)).toFixed(3),
      nucLike: +nucLike.toFixed(3),
      bright,
      focus: focus.score,
      tenengrad: focus.tenengrad,
      illum,
      objCount: valid,
      diam: +Math.max(8, Math.min(80, medDiam)).toFixed(1),
      spotNoise: +Math.max(noise * 4.5, (p99 - p50) * 0.14).toFixed(1),
      sampleSpots: dog.xs.length,
      spotEnrich
    };
  }

  /** Detect whether an entire image has no real biological signal above camera background noise. */
  function isBlankChannel(st) {
    if (!st) return true;
    const span = st.dynSpan !== undefined ? st.dynSpan : Math.max(st.p99 - st.median, st.median - (st.p01 ?? st.median));
    return st.snr < 2.2 && span < Math.max(25, st.noise * 3.5);
  }

  /** Auto-calibrate DoG spot scale across low-mag (10x/20x) and high-mag (40x/63x) objectives. */
  function calibrateSpotScale(sampleImages, w, h, nucDiam, spotNoise) {
    // Images with nuclei under ~30 px use diffraction-limited scale; larger nuclei test multiple spot radii
    if (!nucDiam || nucDiam < 30 || !sampleImages || !sampleImages.length) {
      return { s1: 0.65, s2: 1.65, thresh: +(spotNoise * 0.85).toFixed(1), reason: 'standard 10x-20x diffraction scale' };
    }
    const candidates = [
      { s1: 0.65, s2: 1.65 },
      { s1: 1.0, s2: 2.4 },
      { s1: 1.4, s2: 3.4 },
      { s1: 2.0, s2: 4.5 }
    ];
    let best = candidates[0], bestScore = -1;
    const thr = Math.max(spotNoise * 0.75, 25);
    for (const c of candidates) {
      let score = 0;
      for (const im of sampleImages.slice(0, 2)) {
        const bg = subtractTileBg(im, w, h, Math.max(40, nucDiam * 3));
        const sp = detectSpots(bg, w, h, thr, c.s1, c.s2);
        const meanV = sp.vals.length ? sp.vals.reduce((a, b) => a + b, 0) / sp.vals.length : 0;
        // Prefer scales yielding strong peak response with reasonable spot density (avoid noise explosion)
        const densityPenalty = sp.xs.length > 600 ? 0.3 : 1;
        score += Math.log1p(sp.xs.length) * meanV * densityPenalty;
      }
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return { s1: best.s1, s2: best.s2, thresh: +(spotNoise * 0.82).toFixed(1), reason: `auto-tuned for ${Math.round(nucDiam)}px nuclei (s1=${best.s1}, s2=${best.s2})` };
  }

  /** Active Human-in-the-Loop Learner: optimizes segmentation parameters against user-marked
   *  missed cells (+) and false positives (-) directly in the browser. */
  function learnFromCorrections(raw, w, h, baseSeg, corrections) {
    const missed = (corrections && corrections.missed) || [];
    const falsePos = (corrections && corrections.falsePos) || [];
    if (!missed.length && !falsePos.length) return null;

    const baseDiam = baseSeg.diam || 18;
    const methods = ['otsu', 'li', 'triangle', 'local'];
    const scales = [0.65, 0.8, 0.95, 1.1, 1.3];
    const splits = [0.7, 1.0, 1.3];
    const diams = [Math.max(8, Math.round(baseDiam * 0.8)), baseDiam, Math.min(70, Math.round(baseDiam * 1.2))];

    const evalCfg = (cfg) => {
      const seg = segmentNuclei(raw, w, h, cfg);
      const sc = scoreMask(seg.labels, seg.count, raw, w, h, cfg.diam);
      let hitMissed = 0;
      const seenLabels = new Set();
      for (const pt of missed) {
        const x = Math.max(0, Math.min(w - 1, Math.round(pt.x)));
        const y = Math.max(0, Math.min(h - 1, Math.round(pt.y)));
        // Check a 3px radius around clicked point
        let found = 0;
        for (let dy = -3; dy <= 3 && !found; dy++) {
          for (let dx = -3; dx <= 3 && !found; dx++) {
            const yy = y + dy, xx = x + dx;
            if (yy >= 0 && yy < h && xx >= 0 && xx < w && seg.labels[yy * w + xx]) found = seg.labels[yy * w + xx];
          }
        }
        if (found) { hitMissed++; seenLabels.add(found); }
      }
      let rejectedFP = 0;
      for (const pt of falsePos) {
        const x = Math.max(0, Math.min(w - 1, Math.round(pt.x)));
        const y = Math.max(0, Math.min(h - 1, Math.round(pt.y)));
        if (!seg.labels[y * w + x]) rejectedFP++;
      }
      const recallM = missed.length ? hitMissed / missed.length : 1;
      const specFP = falsePos.length ? rejectedFP / falsePos.length : 1;
      // Distinct labels reward splitting merged cells when user clicks multiple nearby missed centers
      const splitBonus = missed.length >= 2 ? (seenLabels.size / missed.length) * 0.12 : 0;
      const objective = 0.45 * recallM + 0.35 * specFP + 0.20 * sc.total + splitBonus;
      return { cfg, segCount: seg.count, selfScore: sc.total, hitMissed, rejectedFP, objective: +objective.toFixed(4) };
    };

    const before = evalCfg(baseSeg);
    let best = before;
    // Focused grid search around base parameters (fast <250ms on typical FOV)
    for (const method of methods) {
      for (const scale of scales) {
        const r = evalCfg({ method, scale, split: baseSeg.split || 1.0, diam: baseDiam });
        if (r.objective > best.objective) best = r;
      }
    }
    for (const diam of diams) {
      for (const split of splits) {
        const r = evalCfg({ method: best.cfg.method, scale: best.cfg.scale, split, diam });
        if (r.objective > best.objective) best = r;
      }
    }
    return {
      before,
      after: best,
      improved: best.objective > before.objective + 0.005,
      missedTotal: missed.length,
      fpTotal: falsePos.length
    };
  }

  PP.vision = {
    percentile, gaussian, subtractTileBg, illuminationProfile, estimateFlatField, applyFlatField,
    thresholdOtsu, thresholdLi, thresholdTriangle, maskLocalAdaptive,
    labelCC, fillHoles, edt, watershed, gradMag, focusScore,
    shapes, filterCompact, segmentNuclei, segmentCells, expandRings,
    scoreMask, detectSpots, describeChannel, isBlankChannel, calibrateSpotScale, learnFromCorrections
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);
