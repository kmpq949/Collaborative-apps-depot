/*
 * MembraneColoc Studio — Pure-JS TIFF / OME-TIFF Decoder & Auto Channel Classifier
 * Zero external dependencies. Supports 8/16/32-bit Grayscale & RGB/RGBA,
 * Uncompressed (1), LZW (5, Predictor 1 & 2), PackBits (32773), stripped & tiled,
 * single-page and multi-page TIFF stacks. Dual browser / Node.js module.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MembraneColoc = root.MembraneColoc || {};
  root.MembraneColoc.TiffDecoder = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TYPE_SIZES = {
    1: 1, // BYTE
    2: 1, // ASCII
    3: 2, // SHORT
    4: 4, // LONG
    5: 8, // RATIONAL
    6: 1, // SBYTE
    7: 1, // UNDEFINED
    8: 2, // SSHORT
    9: 4, // SLONG
    10: 8, // SRATIONAL
    11: 4, // FLOAT
    12: 8, // DOUBLE
  };

  /**
   * Standard TIFF MSB-first LZW decoder (with standard TIFF early-change at 511/1023/2047).
   */
  function decodeLZW(src, expectedBytes) {
    const capacity = Math.max(expectedBytes || 0, src.length * 4, 1024);
    let out = new Uint8Array(capacity);
    let outPos = 0;

    const prefix = new Int32Array(4096);
    const suffix = new Uint8Array(4096);
    const stack = new Uint8Array(4096);
    for (let i = 0; i < 256; i++) {
      prefix[i] = -1;
      suffix[i] = i;
    }

    let bitPos = 0;
    const totalBits = src.length * 8;
    let codeSize = 9;
    let nextCode = 258;
    let oldCode = -1;
    let firstChar = 0;

    function ensureCap(extra) {
      if (outPos + extra <= out.length) return;
      const next = new Uint8Array(Math.max(out.length * 2, outPos + extra));
      next.set(out.subarray(0, outPos));
      out = next;
    }

    function readCode() {
      if (bitPos + codeSize > totalBits) return 257;
      const byteIdx = bitPos >> 3;
      const bitOff = bitPos & 7;
      const b0 = src[byteIdx];
      const b1 = byteIdx + 1 < src.length ? src[byteIdx + 1] : 0;
      const b2 = byteIdx + 2 < src.length ? src[byteIdx + 2] : 0;
      const val = (b0 << 16) | (b1 << 8) | b2;
      bitPos += codeSize;
      return (val >>> (24 - bitOff - codeSize)) & ((1 << codeSize) - 1);
    }

    while (true) {
      const code = readCode();
      if (code === 257) break;
      if (code === 256) {
        codeSize = 9;
        nextCode = 258;
        oldCode = -1;
        const c = readCode();
        if (c === 257) break;
        if (c >= 256) continue;
        ensureCap(1);
        out[outPos++] = c;
        oldCode = c;
        firstChar = c;
        continue;
      }

      if (oldCode === -1) {
        if (code < 256) {
          ensureCap(1);
          out[outPos++] = code;
          oldCode = code;
          firstChar = code;
        }
        continue;
      }

      let sp = 0;
      let inCode = code;
      if (code >= nextCode) {
        stack[sp++] = firstChar;
        inCode = oldCode;
      }
      while (inCode >= 256 && sp < 4096) {
        stack[sp++] = suffix[inCode];
        inCode = prefix[inCode];
      }
      if (inCode < 0 || inCode >= 256) break;
      firstChar = suffix[inCode];
      stack[sp++] = firstChar;

      ensureCap(sp);
      const limit = expectedBytes > 0 ? expectedBytes : out.length;
      while (sp > 0 && outPos < limit) {
        out[outPos++] = stack[--sp];
      }

      if (nextCode < 4096) {
        prefix[nextCode] = oldCode;
        suffix[nextCode] = firstChar;
        nextCode++;
        if (nextCode === 511) codeSize = 10;
        else if (nextCode === 1023) codeSize = 11;
        else if (nextCode === 2047) codeSize = 12;
      }
      oldCode = code;
      if (expectedBytes > 0 && outPos >= expectedBytes) break;
    }

    return out.subarray(0, outPos);
  }

  /**
   * Standard TIFF PackBits decoder (Compression = 32773).
   */
  function decodePackBits(src, expectedBytes) {
    const out = new Uint8Array(Math.max(expectedBytes || src.length * 2, 16));
    let outPos = 0;
    let i = 0;
    while (i < src.length && (expectedBytes <= 0 || outPos < expectedBytes)) {
      let n = src[i++];
      if (n > 127) n -= 256; // signed int8
      if (n >= 0) {
        const count = n + 1;
        for (let k = 0; k < count && i < src.length && outPos < out.length; k++) {
          out[outPos++] = src[i++];
        }
      } else if (n !== -128) {
        const count = 1 - n;
        const val = i < src.length ? src[i++] : 0;
        for (let k = 0; k < count && outPos < out.length; k++) {
          out[outPos++] = val;
        }
      }
    }
    return out.subarray(0, outPos);
  }

  /**
   * Horizontal differencing predictor undo (Predictor = 2).
   */
  function undoHorizontalPredictor(buf, width, rows, samplesPerPixel, bitsPerSample, littleEndian) {
    if (bitsPerSample === 8) {
      const rowBytes = width * samplesPerPixel;
      for (let y = 0; y < rows; y++) {
        const rowOff = y * rowBytes;
        for (let i = samplesPerPixel; i < rowBytes; i++) {
          buf[rowOff + i] = (buf[rowOff + i] + buf[rowOff + i - samplesPerPixel]) & 0xff;
        }
      }
    } else if (bitsPerSample === 16) {
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const rowSamples = width * samplesPerPixel;
      for (let y = 0; y < rows; y++) {
        const rowSampleOff = y * rowSamples;
        for (let s = samplesPerPixel; s < rowSamples; s++) {
          const curOff = (rowSampleOff + s) * 2;
          const prevOff = (rowSampleOff + s - samplesPerPixel) * 2;
          const sum = (dv.getUint16(curOff, littleEndian) + dv.getUint16(prevOff, littleEndian)) & 0xffff;
          dv.setUint16(curOff, sum, littleEndian);
        }
      }
    }
  }

  async function decodeDeflateAsync(src) {
    if (typeof DecompressionStream !== 'undefined') {
      const stream = new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate'));
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    }
    if (typeof require === 'function') {
      try {
        const zlib = require('zlib');
        return new Uint8Array(zlib.inflateSync(src));
      } catch (_err) {
        // fall through
      }
    }
    throw new Error('Deflate-compressed TIFF requires DecompressionStream support.');
  }

  function readTagValues(dv, bytes, tagEntry, littleEndian) {
    const { type, count, valueOffset } = tagEntry;
    const elemSize = TYPE_SIZES[type] || 1;
    const totalBytes = elemSize * count;
    const dataOffset = totalBytes <= 4 ? tagEntry.rawOffset : valueOffset;

    if (type === 2) {
      let end = Math.min(bytes.length, dataOffset + count);
      while (end > dataOffset && bytes[end - 1] === 0) end--;
      let str = '';
      for (let i = dataOffset; i < end; i++) str += String.fromCharCode(bytes[i]);
      return str;
    }

    const vals = [];
    for (let i = 0; i < count; i++) {
      const o = dataOffset + i * elemSize;
      if (o + elemSize > bytes.length) break;
      if (type === 1 || type === 7) vals.push(dv.getUint8(o));
      else if (type === 3) vals.push(dv.getUint16(o, littleEndian));
      else if (type === 4) vals.push(dv.getUint32(o, littleEndian));
      else if (type === 5) {
        const num = dv.getUint32(o, littleEndian);
        const den = dv.getUint32(o + 4, littleEndian);
        vals.push(den ? num / den : 0);
      } else if (type === 6) vals.push(dv.getInt8(o));
      else if (type === 8) vals.push(dv.getInt16(o, littleEndian));
      else if (type === 9) vals.push(dv.getInt32(o, littleEndian));
      else if (type === 11) vals.push(dv.getFloat32(o, littleEndian));
      else if (type === 12) vals.push(dv.getFloat64(o, littleEndian));
    }
    return vals;
  }

  function isTiffBuffer(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 8) return false;
    const b = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const le = b[0] === 0x49 && b[1] === 0x49 && b[2] === 42 && b[3] === 0;
    const be = b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 42;
    return le || be;
  }

  /**
   * Compute RGB color profile for pseudocolored microscopy exports and detect any corner scale bar.
   */
  function analyzeRgbAndExtractScalar(rgb, width, height, bitsPerSample, maxVal) {
    const N = width * height;
    const gray = new Float32Array(N);
    const scale = bitsPerSample === 16 ? 255 / 65535 : 1;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let eqCount = 0;
    let nonBlack = 0;
    let obsMax = 0;

    for (let i = 0, j = 0; i < N; i++, j += 3) {
      const r = rgb[j];
      const g = rgb[j + 1];
      const b = rgb[j + 2];
      const m = r >= g ? (r >= b ? r : b) : (g >= b ? g : b);
      gray[i] = m;
      if (m > obsMax) obsMax = m;
      rSum += r;
      gSum += g;
      bSum += b;
      if (m > 8 * (1 / scale)) {
        nonBlack++;
        const diff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
        if (diff <= 3) eqCount++;
      }
    }

    const rMean = rSum / N;
    const gMean = gSum / N;
    const bMean = bSum / N;
    const grayFraction = nonBlack > 0 ? eqCount / nonBlack : 1;

    let dominantColor = 'grey';
    if (grayFraction < 0.85) {
      const maxMean = Math.max(rMean, gMean, bMean, 1e-6);
      const rRel = rMean / maxMean;
      const gRel = gMean / maxMean;
      const bRel = bMean / maxMean;
      if (bRel >= 0.99 && rRel < 0.35) dominantColor = gRel > 0.25 ? 'cyan-blue' : 'blue';
      else if (gRel >= 0.99 && bRel < 0.35) dominantColor = 'green';
      else if (rRel >= 0.99 && gRel < 0.35 && bRel < 0.35) dominantColor = 'red';
      else if (rRel > 0.7 && bRel > 0.7 && gRel < 0.4) dominantColor = 'magenta';
      else if (rRel > 0.7 && gRel > 0.7 && bRel < 0.4) dominantColor = 'yellow';
      else dominantColor = 'mixed';
    }

    const scaleBarBox = detectScaleBarBoxFromRgb(rgb, width, height, dominantColor);

    return {
      rawIntensity: gray,
      maxPossible: maxVal,
      observedMax: obsMax,
      rgbProfile: {
        rMean,
        gMean,
        bMean,
        grayFraction,
        dominantColor,
      },
      scaleBarBox,
    };
  }

  /**
   * Detect white corner scale bars (e.g. bottom-right "10 µm" baked into microscope RGB TIFF exports).
   */
  function detectScaleBarBoxFromRgb(rgb, width, height, dominantColor) {
    if (!rgb || width < 128 || height < 128) return null;
    // Most reliable on pseudocolored channels where real fluorescence is not pure neutral white (R=G=B>180)
    if (dominantColor === 'grey' || dominantColor === 'mixed') return null;

    const corners = [
      { xStart: Math.floor(width * 0.78), xEnd: width, yStart: Math.floor(height * 0.85), yEnd: height },
      { xStart: 0, xEnd: Math.floor(width * 0.22), yStart: Math.floor(height * 0.85), yEnd: height },
    ];

    for (const c of corners) {
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      let count = 0;
      for (let y = c.yStart; y < c.yEnd; y++) {
        for (let x = c.xStart; x < c.xEnd; x++) {
          const j = (y * width + x) * 3;
          const r = rgb[j];
          const g = rgb[j + 1];
          const b = rgb[j + 2];
          if (r > 180 && g > 180 && b > 180 && Math.max(Math.abs(r - g), Math.abs(g - b)) < 25) {
            count++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (count >= 20 && maxX > minX && (maxX - minX) >= 15 && (maxY - minY) <= Math.max(80, height * 0.08)) {
        const pad = Math.max(8, Math.round(Math.min(width, height) * 0.006));
        return {
          x0: Math.max(0, minX - pad),
          y0: Math.max(0, minY - pad),
          x1: Math.min(width - 1, maxX + pad),
          y1: Math.min(height - 1, maxY + pad),
          barWidthPx: maxX - minX + 1,
          pixelCount: count,
        };
      }
    }
    return null;
  }

  /**
   * Decode a single IFD page from a TIFF buffer.
   */
  async function decodePage(dv, bytes, tags, littleEndian) {
    const getTag = (id, def) => {
      const t = tags[id];
      if (!t) return def;
      const v = readTagValues(dv, bytes, t, littleEndian);
      return Array.isArray(v) && v.length === 1 ? v[0] : v;
    };
    const getArr = (id) => {
      const t = tags[id];
      if (!t) return null;
      const v = readTagValues(dv, bytes, t, littleEndian);
      return Array.isArray(v) ? v : [v];
    };

    const width = Number(getTag(256, 0));
    const height = Number(getTag(257, 0));
    if (!width || !height) throw new Error('Invalid TIFF dimensions.');

    const bpsArr = getArr(258) || [8];
    const bitsPerSample = bpsArr[0];
    const compression = Number(getTag(259, 1));
    const photometric = Number(getTag(262, 1));
    const samplesPerPixel = Number(getTag(277, bpsArr.length || 1));
    const planarConfig = Number(getTag(284, 1));
    const predictor = Number(getTag(317, 1));
    const sampleFormatArr = getArr(339) || [1];
    const sampleFormat = sampleFormatArr[0];
    const description = typeof getTag(270, '') === 'string' ? getTag(270, '') : '';

    const bytesPerSample = Math.ceil(bitsPerSample / 8);
    const isTiled = Boolean(tags[322] && tags[323] && tags[324]);

    async function decompressChunk(rawSlice, expectedBytes) {
      if (compression === 1) return rawSlice.subarray(0, Math.min(rawSlice.length, expectedBytes));
      if (compression === 5) return decodeLZW(rawSlice, expectedBytes);
      if (compression === 32773) return decodePackBits(rawSlice, expectedBytes);
      if (compression === 8 || compression === 32946) return decodeDeflateAsync(rawSlice);
      throw new Error(`Unsupported TIFF compression code: ${compression}`);
    }

    let rawBytes;
    if (!isTiled) {
      const rowsPerStrip = Number(getTag(278, height));
      const stripOffsets = getArr(273) || [];
      const stripCounts = getArr(279) || [];
      const totalPlaneBytes = width * height * bytesPerSample * (planarConfig === 1 ? samplesPerPixel : 1);
      rawBytes = new Uint8Array(width * height * samplesPerPixel * bytesPerSample);
      const stripsPerPlane = Math.ceil(height / rowsPerStrip);

      if (planarConfig === 1) {
        let outOff = 0;
        for (let s = 0; s < stripOffsets.length; s++) {
          const rows = Math.min(rowsPerStrip, height - s * rowsPerStrip);
          if (rows <= 0) break;
          const expected = rows * width * samplesPerPixel * bytesPerSample;
          const slice = bytes.subarray(stripOffsets[s], stripOffsets[s] + stripCounts[s]);
          const dec = await decompressChunk(slice, expected);
          if (predictor === 2) {
            undoHorizontalPredictor(dec, width, rows, samplesPerPixel, bitsPerSample, littleEndian);
          }
          const copyLen = Math.min(dec.length, rawBytes.length - outOff);
          rawBytes.set(dec.subarray(0, copyLen), outOff);
          outOff += copyLen;
        }
      } else {
        // PlanarConfiguration === 2: rearrange into chunky layout
        for (let ch = 0; ch < samplesPerPixel; ch++) {
          const planeBuf = new Uint8Array(totalPlaneBytes);
          let planeOff = 0;
          for (let s = 0; s < stripsPerPlane; s++) {
            const idx = ch * stripsPerPlane + s;
            if (idx >= stripOffsets.length) break;
            const rows = Math.min(rowsPerStrip, height - s * rowsPerStrip);
            const expected = rows * width * bytesPerSample;
            const slice = bytes.subarray(stripOffsets[idx], stripOffsets[idx] + stripCounts[idx]);
            const dec = await decompressChunk(slice, expected);
            if (predictor === 2) {
              undoHorizontalPredictor(dec, width, rows, 1, bitsPerSample, littleEndian);
            }
            const copyLen = Math.min(dec.length, planeBuf.length - planeOff);
            planeBuf.set(dec.subarray(0, copyLen), planeOff);
            planeOff += copyLen;
          }
          for (let p = 0; p < width * height; p++) {
            for (let b = 0; b < bytesPerSample; b++) {
              rawBytes[(p * samplesPerPixel + ch) * bytesPerSample + b] = planeBuf[p * bytesPerSample + b];
            }
          }
        }
      }
    } else {
      const tileW = Number(getTag(322, width));
      const tileH = Number(getTag(323, height));
      const tileOffsets = getArr(324) || [];
      const tileCounts = getArr(325) || [];
      const tilesAcross = Math.ceil(width / tileW);
      const tilesDown = Math.ceil(height / tileH);
      const spp = planarConfig === 1 ? samplesPerPixel : 1;
      rawBytes = new Uint8Array(width * height * samplesPerPixel * bytesPerSample);
      const pixelStride = samplesPerPixel * bytesPerSample;
      const tilePixelStride = spp * bytesPerSample;

      for (let ty = 0; ty < tilesDown; ty++) {
        for (let tx = 0; tx < tilesAcross; tx++) {
          const tIdx = ty * tilesAcross + tx;
          if (tIdx >= tileOffsets.length) continue;
          const expected = tileW * tileH * tilePixelStride;
          const slice = bytes.subarray(tileOffsets[tIdx], tileOffsets[tIdx] + tileCounts[tIdx]);
          const dec = await decompressChunk(slice, expected);
          if (predictor === 2) {
            undoHorizontalPredictor(dec, tileW, tileH, spp, bitsPerSample, littleEndian);
          }
          const copyW = Math.min(tileW, width - tx * tileW);
          const copyH = Math.min(tileH, height - ty * tileH);
          for (let row = 0; row < copyH; row++) {
            const dstRowOff = ((ty * tileH + row) * width + tx * tileW) * pixelStride;
            const srcRowOff = row * tileW * tilePixelStride;
            rawBytes.set(dec.subarray(srcRowOff, srcRowOff + copyW * tilePixelStride), dstRowOff);
          }
        }
      }
    }

    const N = width * height;
    const rawDv = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

    if (samplesPerPixel >= 3 && (photometric === 2 || photometric === 6)) {
      const rgb8 = new Uint8Array(N * 3);
      if (bitsPerSample === 8) {
        if (samplesPerPixel === 3) {
          rgb8.set(rawBytes.subarray(0, N * 3));
        } else {
          for (let i = 0; i < N; i++) {
            rgb8[i * 3] = rawBytes[i * samplesPerPixel];
            rgb8[i * 3 + 1] = rawBytes[i * samplesPerPixel + 1];
            rgb8[i * 3 + 2] = rawBytes[i * samplesPerPixel + 2];
          }
        }
        const analyzed = analyzeRgbAndExtractScalar(rgb8, width, height, 8, 255);
        return {
          width,
          height,
          bitsPerSample,
          samplesPerPixel,
          sampleFormat,
          photometric,
          description,
          rgb: rgb8,
          ...analyzed,
        };
      } else if (bitsPerSample === 16) {
        const gray = new Float32Array(N);
        let obsMax = 0;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let eqCount = 0;
        let nonBlack = 0;
        for (let i = 0; i < N; i++) {
          const base = i * samplesPerPixel * 2;
          const r = rawDv.getUint16(base, littleEndian);
          const g = rawDv.getUint16(base + 2, littleEndian);
          const b = rawDv.getUint16(base + 4, littleEndian);
          const m = Math.max(r, g, b);
          gray[i] = m;
          if (m > obsMax) obsMax = m;
          rSum += r;
          gSum += g;
          bSum += b;
          if (m > 256) {
            nonBlack++;
            if (Math.max(Math.abs(r - g), Math.abs(g - b)) < 256) eqCount++;
          }
          rgb8[i * 3] = r >> 8;
          rgb8[i * 3 + 1] = g >> 8;
          rgb8[i * 3 + 2] = b >> 8;
        }
        const grayFraction = nonBlack > 0 ? eqCount / nonBlack : 1;
        const dominantColor =
          grayFraction >= 0.85
            ? 'grey'
            : bSum >= rSum && bSum >= gSum
            ? 'blue'
            : gSum >= rSum && gSum >= bSum
            ? 'green'
            : 'red';
        return {
          width,
          height,
          bitsPerSample,
          samplesPerPixel,
          sampleFormat,
          photometric,
          description,
          rgb: rgb8,
          rawIntensity: gray,
          maxPossible: 65535,
          observedMax: obsMax,
          rgbProfile: { rMean: rSum / N, gMean: gSum / N, bMean: bSum / N, grayFraction, dominantColor },
          scaleBarBox: detectScaleBarBoxFromRgb(rgb8, width, height, dominantColor),
        };
      }
    }

    // Single-channel grayscale (8-bit, 16-bit, or 32-bit float/int)
    const gray = new Float32Array(N);
    let obsMax = 0;
    let maxPossible = 255;

    if (bitsPerSample === 8) {
      maxPossible = 255;
      for (let i = 0; i < N; i++) {
        const v = photometric === 0 ? 255 - rawBytes[i * samplesPerPixel] : rawBytes[i * samplesPerPixel];
        gray[i] = v;
        if (v > obsMax) obsMax = v;
      }
    } else if (bitsPerSample === 16) {
      maxPossible = 65535;
      for (let i = 0; i < N; i++) {
        const off = i * samplesPerPixel * 2;
        const v = sampleFormat === 2 ? Math.max(0, rawDv.getInt16(off, littleEndian)) : rawDv.getUint16(off, littleEndian);
        const val = photometric === 0 ? 65535 - v : v;
        gray[i] = val;
        if (val > obsMax) obsMax = val;
      }
    } else if (bitsPerSample === 32) {
      for (let i = 0; i < N; i++) {
        const off = i * samplesPerPixel * 4;
        const v = sampleFormat === 3 ? rawDv.getFloat32(off, littleEndian) : rawDv.getUint32(off, littleEndian);
        const val = Number.isFinite(v) ? Math.max(0, v) : 0;
        gray[i] = val;
        if (val > obsMax) obsMax = val;
      }
      maxPossible = obsMax > 1 ? obsMax : 1;
    } else {
      throw new Error(`Unsupported BitsPerSample: ${bitsPerSample}`);
    }

    return {
      width,
      height,
      bitsPerSample,
      samplesPerPixel,
      sampleFormat,
      photometric,
      description,
      rgb: null,
      rawIntensity: gray,
      maxPossible,
      observedMax: obsMax,
      rgbProfile: { rMean: 0, gMean: 0, bMean: 0, grayFraction: 1, dominantColor: 'grey' },
      scaleBarBox: null,
    };
  }

  /**
   * Decode all pages of a TIFF ArrayBuffer / Uint8Array.
   */
  async function decodeTiff(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (!isTiffBuffer(bytes)) {
      throw new Error('Not a valid standard TIFF file (expected II* or MM* header).');
    }
    const littleEndian = bytes[0] === 0x49;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const pages = [];
    let ifdOffset = dv.getUint32(4, littleEndian);
    const visited = new Set();

    while (ifdOffset > 0 && ifdOffset + 2 < bytes.length && !visited.has(ifdOffset)) {
      visited.add(ifdOffset);
      const numEntries = dv.getUint16(ifdOffset, littleEndian);
      const tags = {};
      for (let i = 0; i < numEntries; i++) {
        const entryOff = ifdOffset + 2 + i * 12;
        if (entryOff + 12 > bytes.length) break;
        const tagId = dv.getUint16(entryOff, littleEndian);
        const type = dv.getUint16(entryOff + 2, littleEndian);
        const count = dv.getUint32(entryOff + 4, littleEndian);
        const valueOffset = dv.getUint32(entryOff + 8, littleEndian);
        tags[tagId] = { type, count, valueOffset, rawOffset: entryOff + 8 };
      }
      const page = await decodePage(dv, bytes, tags, littleEndian);
      pages.push(page);
      const nextPtrOff = ifdOffset + 2 + numEntries * 12;
      if (nextPtrOff + 4 > bytes.length) break;
      ifdOffset = dv.getUint32(nextPtrOff, littleEndian);
      if (pages.length >= 16) break;
    }

    return { pages, pageCount: pages.length };
  }

  const DEFAULT_CHANNEL_TOKENS = {
    hoechst: ['w0', 'ch0', 'c0', 'd0', 'hoechst', 'dapi', '405'],
    poi: ['w1', 'ch1', 'c1', 'd1', 'fitc', 'poi', 'gfp', 'alexa488', 'af488'],
    cellmask: ['w2', 'ch2', 'c2', 'd2', 'cellmask', 'txred', 'texas', '561', '594', 'tritc'],
    cy7: ['w4', 'w3', 'ch4', 'ch3', 'c4', 'c3', 'd3', 'cellbrite', 'cy7', 'cy4', '750', 'af750'],
  };

  /**
   * Extract an explicit wavelength/channel token (e.g. w0, w1, w2, w4, ch0..ch5) from a filename.
   * Prioritizes wN and chN over single-digit cN/dN so multi-well plate IDs like C06 or D06 never collide.
   */
  function extractChannelToken(filename) {
    const base = String(filename || '')
      .replace(/^.*[\\/]/, '')
      .replace(/\.(tiff?|ome\.tif|png|jpe?g|webp)$/i, '');

    // 1. Explicit wavelength / channel markers (w0..w9, ch0..ch9) take strict priority
    const wMatch = /(?:^|[_\-\s.])(w\d{1,2}|ch\d{1,2})(?=$|[_\-\s.])/i.exec(base);
    if (wMatch) return wMatch[1].toLowerCase();

    // 2. Fallback to single-digit c0..c5 or d0..d5 ONLY when not a 2-digit well coordinate (e.g. C06, D06)
    const allMatches = Array.from(base.matchAll(/(?:^|[_\-\s.])([cd]\d)(?=$|[_\-\s.])/gi));
    if (allMatches.length) return allMatches[allMatches.length - 1][1].toLowerCase();

    return null;
  }

  function parseTokenList(input, fallbackList) {
    if (Array.isArray(input)) {
      const cleaned = input.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean);
      return cleaned.length ? cleaned : fallbackList;
    }
    if (typeof input === 'string') {
      const cleaned = input
        .split(/[\s,;]+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      return cleaned.length ? cleaned : fallbackList;
    }
    return fallbackList;
  }

  function filenameMatchesToken(filename, token) {
    if (!token) return false;
    const tok = token.toLowerCase();
    const base = String(filename || '')
      .toLowerCase()
      .replace(/^.*[\\/]/, '')
      .replace(/\.(tiff?|ome\.tif|png|jpe?g|webp)$/i, '');
    const extracted = extractChannelToken(filename);

    // Exact channel token match (e.g. w0, w1, w2, w4, ch1)
    if (/^(w|ch)\d{1,2}$/.test(tok)) {
      return extracted === tok || new RegExp(`(?:^|[_\\-\\s.])${tok}(?=$|[_\\-\\s.])`, 'i').test(base);
    }
    if (/^[cd]\d$/.test(tok)) {
      return extracted === tok;
    }

    // Biological keyword match (delimiter-bounded so "Anti488recy" does not falsely match "488")
    if (/anti488.*(cy7|recy)/.test(base) && (tok === '488' || tok === 'cy7')) {
      return false;
    }
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[_\\-\\s.])${escaped}(?=$|[_\\-\\s.])`, 'i').test(base);
  }

  /**
   * Infer biological channel role from explicit filename tokens/keywords and/or true RGB pseudocolor profile.
   * Returns one of: 'hoechst' | 'poi' | 'cellmask' | 'cy7' | null
   */
  function inferChannelRole(filename, rgbProfile, options) {
    const opts = options || {};
    const tokenMap = {
      hoechst: parseTokenList(opts.tokenMap && opts.tokenMap.hoechst, DEFAULT_CHANNEL_TOKENS.hoechst),
      poi: parseTokenList(opts.tokenMap && opts.tokenMap.poi, DEFAULT_CHANNEL_TOKENS.poi),
      cellmask: parseTokenList(opts.tokenMap && opts.tokenMap.cellmask, DEFAULT_CHANNEL_TOKENS.cellmask),
      cy7: parseTokenList(opts.tokenMap && opts.tokenMap.cy7, DEFAULT_CHANNEL_TOKENS.cy7),
    };

    // 1. Explicit wavelength/channel token match (e.g. w0 -> hoechst, w1 -> poi, w2 -> cellmask, w4 -> cy7)
    for (const role of ['hoechst', 'poi', 'cellmask', 'cy7']) {
      for (const tok of tokenMap[role]) {
        if (filenameMatchesToken(filename, tok)) return role;
      }
    }

    // 2. Pseudocolor RGB signature (ONLY when caller confirms pseudocolored RGB export, NOT 4 grayscale TIFFs!)
    if (opts.allowRgbColor !== false && rgbProfile && rgbProfile.dominantColor) {
      const c = rgbProfile.dominantColor;
      if (c === 'blue' || c === 'cyan-blue') return 'hoechst';
      if (c === 'green') return 'poi';
      if (c === 'red') return 'cellmask';
      if (c === 'grey' && opts.allowGreyAsCy7) return 'cy7';
    }

    return null;
  }

  /**
   * Assign an array of loaded image entries to the 4 default channel slots without duplicates.
   * Priority:
   *   1. Explicit wavelength/channel tokens (w0=Hoechst, w1=POI, w2=CellMask, w4/w3=Cy7, customizable via customTokenMap).
   *   2. True pseudocolored RGB signatures (only when the image set actually contains colored RGB channels).
   *   3. Natural filename sort fallback (never arbitrary OS directory order).
   */
  function autoAssignChannels(entries, customTokenMap) {
    const roles = ['hoechst', 'poi', 'cellmask', 'cy7'];
    const assigned = { hoechst: null, poi: null, cellmask: null, cy7: null };
    const used = new Set();

    const tokenMap = {
      hoechst: parseTokenList(customTokenMap && customTokenMap.hoechst, DEFAULT_CHANNEL_TOKENS.hoechst),
      poi: parseTokenList(customTokenMap && customTokenMap.poi, DEFAULT_CHANNEL_TOKENS.poi),
      cellmask: parseTokenList(customTokenMap && customTokenMap.cellmask, DEFAULT_CHANNEL_TOKENS.cellmask),
      cy7: parseTokenList(customTokenMap && customTokenMap.cy7, DEFAULT_CHANNEL_TOKENS.cy7),
    };

    // Natural sort copy so order is 100% deterministic regardless of OS directory listing order
    const sortedEntries = Array.from(entries || []).sort((a, b) =>
      String(a.filename || '').localeCompare(String(b.filename || ''), undefined, { numeric: true, sensitivity: 'base' })
    );

    // Pass 1: Explicit token/keyword match in token preference order (so cy7 ['w4','w3'] prefers w4 over unused w3!)
    for (const role of roles) {
      for (const tok of tokenMap[role]) {
        if (assigned[role]) break;
        const match = sortedEntries.find((e) => !used.has(e) && filenameMatchesToken(e.filename, tok));
        if (match) {
          assigned[role] = match;
          used.add(match);
        }
      }
    }

    // Pass 2: Pseudocolor RGB signature ONLY when the set actually has non-grey RGB channels
    const hasColoredRgb = sortedEntries.some(
      (e) => (e.samplesPerPixel || 1) >= 3 && e.rgbProfile && e.rgbProfile.dominantColor && e.rgbProfile.dominantColor !== 'grey'
    );
    if (hasColoredRgb) {
      for (const entry of sortedEntries) {
        if (used.has(entry)) continue;
        const c = entry.rgbProfile && entry.rgbProfile.dominantColor;
        let role = null;
        if (c === 'blue' || c === 'cyan-blue') role = 'hoechst';
        else if (c === 'green') role = 'poi';
        else if (c === 'red') role = 'cellmask';
        else if (c === 'grey') role = 'cy7';
        if (role && !assigned[role]) {
          assigned[role] = entry;
          used.add(entry);
        }
      }
    }

    // Pass 3: Fill any remaining unassigned slots in natural sorted order ONLY if no explicit tokens were present
    // (When explicit w0/w1/w2/w4 tokens exist and there's an extra unmapped w3 channel, don't put w3 into an already-mapped slot)
    const anyTokenMatched = used.size > 0;
    for (const entry of sortedEntries) {
      if (used.has(entry)) continue;
      const openRole = roles.find((r) => !assigned[r]);
      if (!openRole) break;
      // If we have an explicit token on this entry that doesn't match any open slot, still allow filling only if no better match exists
      if (!anyTokenMatched || !extractChannelToken(entry.filename) || sortedEntries.length <= 4) {
        assigned[openRole] = entry;
        used.add(entry);
      }
    }

    return assigned;
  }

  /**
   * Analyze an HTML Canvas ImageData (RGBA) for PNG/JPG fallback uploads.
   */
  function decodeRgbaImageData(rgba, width, height) {
    const N = width * height;
    const rgb = new Uint8Array(N * 3);
    for (let i = 0, s = 0, d = 0; i < N; i++, s += 4, d += 3) {
      rgb[d] = rgba[s];
      rgb[d + 1] = rgba[s + 1];
      rgb[d + 2] = rgba[s + 2];
    }
    const analyzed = analyzeRgbAndExtractScalar(rgb, width, height, 8, 255);
    return {
      width,
      height,
      bitsPerSample: 8,
      samplesPerPixel: 3,
      sampleFormat: 1,
      photometric: 2,
      description: '',
      rgb,
      ...analyzed,
    };
  }

  return {
    DEFAULT_CHANNEL_TOKENS,
    extractChannelToken,
    isTiffBuffer,
    decodeLZW,
    decodePackBits,
    decodeTiff,
    decodeRgbaImageData,
    inferChannelRole,
    autoAssignChannels,
    detectScaleBarBoxFromRgb,
  };
});
