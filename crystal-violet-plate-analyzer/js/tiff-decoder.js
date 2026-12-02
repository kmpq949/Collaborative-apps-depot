/**
 * CrystalPlate — Pure-JavaScript 8-bit & 16-bit TIFF Decoder for Raw Western Blot Images
 *
 * Preserves unmodified native 16-bit / 8-bit pixel intensities (`rawGray` / `rawChannels`)
 * for linear densitometry (Bio-Rad ChemiDoc, LI-COR Odyssey, iBright, Azure, ImageQuant LAS)
 * alongside 8-bit RGBA display buffers.
 *
 * Supports:
 *  - Little-endian (II) & Big-endian (MM) TIFFs
 *  - 8-bit and 16-bit grayscale (WhiteIsZero, BlackIsZero), RGB, RGBA, and Palette
 *  - Strip-based and Tile-based layouts, Chunky (1) and Planar (2)
 *  - Compression: Uncompressed (1), LZW (5), Deflate/Zlib (8 / 32946), PackBits (32773)
 *  - Horizontal differencing predictor (Predictor=2)
 */
(function (root) {
  'use strict';

  const TYPE_SIZES = {
    1: 1,
    2: 1,
    3: 2,
    4: 4,
    5: 8,
    6: 1,
    7: 1,
    8: 2,
    9: 4,
    10: 8,
    11: 4,
    12: 8,
  };

  function isTiffBuffer(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 8) return false;
    const bytes = new Uint8Array(arrayBuffer, 0, 4);
    const isLE = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0;
    const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42;
    return isLE || isBE;
  }

  function readTagValues(view, type, count, valueOffset, littleEndian) {
    const typeSize = TYPE_SIZES[type] || 1;
    const totalBytes = typeSize * count;
    const offset = totalBytes <= 4 ? valueOffset : view.getUint32(valueOffset, littleEndian);

    if (type === 2) {
      let str = '';
      for (let i = 0; i < count; i++) {
        const c = view.getUint8(offset + i);
        if (c === 0) break;
        str += String.fromCharCode(c);
      }
      return str;
    }

    const values = new Array(count);
    for (let i = 0; i < count; i++) {
      const pos = offset + i * typeSize;
      switch (type) {
        case 1:
        case 7:
          values[i] = view.getUint8(pos);
          break;
        case 6:
          values[i] = view.getInt8(pos);
          break;
        case 3:
          values[i] = view.getUint16(pos, littleEndian);
          break;
        case 8:
          values[i] = view.getInt16(pos, littleEndian);
          break;
        case 4:
          values[i] = view.getUint32(pos, littleEndian);
          break;
        case 9:
          values[i] = view.getInt32(pos, littleEndian);
          break;
        case 5: {
          const num = view.getUint32(pos, littleEndian);
          const den = view.getUint32(pos + 4, littleEndian);
          values[i] = den ? num / den : 0;
          break;
        }
        case 10: {
          const num = view.getInt32(pos, littleEndian);
          const den = view.getInt32(pos + 4, littleEndian);
          values[i] = den ? num / den : 0;
          break;
        }
        case 11:
          values[i] = view.getFloat32(pos, littleEndian);
          break;
        case 12:
          values[i] = view.getFloat64(pos, littleEndian);
          break;
        default:
          values[i] = view.getUint8(pos);
      }
    }
    return values;
  }

  function decodePackBits(input, expectedLen) {
    const out = new Uint8Array(expectedLen);
    let inPos = 0;
    let outPos = 0;
    const len = input.length;

    while (inPos < len && outPos < expectedLen) {
      const n = (input[inPos++] << 24) >> 24;
      if (n >= 0) {
        const count = n + 1;
        for (let i = 0; i < count && inPos < len && outPos < expectedLen; i++) {
          out[outPos++] = input[inPos++];
        }
      } else if (n !== -128) {
        const count = -n + 1;
        const val = input[inPos++];
        for (let i = 0; i < count && outPos < expectedLen; i++) {
          out[outPos++] = val;
        }
      }
    }
    return out;
  }

  function decodeLZW(input, expectedLen) {
    const CLEAR = 256;
    const EOI = 257;
    const out = new Uint8Array(expectedLen);
    let outPos = 0;

    const prefix = new Int32Array(4096);
    const suffix = new Uint8Array(4096);
    const stack = new Uint8Array(4096);

    let bitPos = 0;
    const totalBits = input.length * 8;

    function readCode(bits) {
      if (bitPos + bits > totalBits) return EOI;
      let code = 0;
      let remaining = bits;
      while (remaining > 0) {
        const byteIdx = bitPos >> 3;
        const bitOffset = bitPos & 7;
        const avail = 8 - bitOffset;
        const take = remaining < avail ? remaining : avail;
        const shift = avail - take;
        const mask = (1 << take) - 1;
        code = (code << take) | ((input[byteIdx] >> shift) & mask);
        bitPos += take;
        remaining -= take;
      }
      return code;
    }

    let codeBits = 9;
    let nextCode = 258;
    let oldCode = -1;
    let firstByte = 0;

    for (let i = 0; i < 256; i++) {
      prefix[i] = -1;
      suffix[i] = i;
    }

    while (outPos < expectedLen) {
      const code = readCode(codeBits);
      if (code === EOI) break;

      if (code === CLEAR) {
        codeBits = 9;
        nextCode = 258;
        oldCode = -1;
        continue;
      }

      if (oldCode === -1) {
        if (code >= 256) break;
        out[outPos++] = code;
        oldCode = code;
        firstByte = code;
        continue;
      }

      let curCode = code;
      let stackLen = 0;

      if (curCode >= nextCode) {
        stack[stackLen++] = firstByte;
        curCode = oldCode;
      }

      while (curCode >= 256) {
        stack[stackLen++] = suffix[curCode];
        curCode = prefix[curCode];
      }
      firstByte = suffix[curCode];
      stack[stackLen++] = firstByte;

      for (let i = stackLen - 1; i >= 0 && outPos < expectedLen; i--) {
        out[outPos++] = stack[i];
      }

      if (nextCode < 4096) {
        prefix[nextCode] = oldCode;
        suffix[nextCode] = firstByte;
        nextCode++;
        if (nextCode === 511) codeBits = 10;
        else if (nextCode === 1023) codeBits = 11;
        else if (nextCode === 2047) codeBits = 12;
      }

      oldCode = code;
    }

    return out;
  }

  async function decodeDeflate(input, expectedLen) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Deflate-compressed TIFF requires DecompressionStream support in this browser.');
    }
    const stream = new DecompressionStream('deflate');
    const writer = stream.writable.getWriter();
    writer.write(input);
    writer.close();

    const chunks = [];
    let total = 0;
    const reader = stream.readable.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(Math.max(total, expectedLen));
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  function undoHorizontalPredictor(data, width, rows, samplesPerPixel, bitsPerSample, littleEndian) {
    if (bitsPerSample === 8) {
      const stride = width * samplesPerPixel;
      for (let y = 0; y < rows; y++) {
        const rowStart = y * stride;
        for (let i = samplesPerPixel; i < stride; i++) {
          data[rowStart + i] = (data[rowStart + i] + data[rowStart + i - samplesPerPixel]) & 0xff;
        }
      }
    } else if (bitsPerSample === 16) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const stride = width * samplesPerPixel;
      for (let y = 0; y < rows; y++) {
        const rowStart = y * stride;
        for (let i = samplesPerPixel; i < stride; i++) {
          const prev = view.getUint16((rowStart + i - samplesPerPixel) * 2, littleEndian);
          const cur = view.getUint16((rowStart + i) * 2, littleEndian);
          view.setUint16((rowStart + i) * 2, (cur + prev) & 0xffff, littleEndian);
        }
      }
    }
  }

  async function decompressChunk(rawSlice, compression, expectedBytes) {
    switch (compression) {
      case 1:
        return rawSlice;
      case 5:
        return decodeLZW(rawSlice, expectedBytes);
      case 8:
      case 32946:
        return await decodeDeflate(rawSlice, expectedBytes);
      case 32773:
        return decodePackBits(rawSlice, expectedBytes);
      default:
        throw new Error(
          `Unsupported TIFF compression scheme (${compression}). Export as Uncompressed, LZW, PackBits, or Deflate TIFF, or PNG/JPG.`
        );
    }
  }

  /**
   * Decodes a TIFF ArrayBuffer preserving full native 8-bit or 16-bit raw intensities.
   * Returns { width, height, rgba, rawGray, rawChannels, bitsPerSample, maxPossible, photometric, compression }.
   */
  async function decodeTiff(arrayBuffer) {
    if (!isTiffBuffer(arrayBuffer)) {
      throw new Error('File is not a valid standard TIFF image.');
    }

    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    const littleEndian = bytes[0] === 0x49;
    const ifdOffset = view.getUint32(4, littleEndian);

    const entryCount = view.getUint16(ifdOffset, littleEndian);
    const tags = {};
    for (let i = 0; i < entryCount; i++) {
      const entryPos = ifdOffset + 2 + i * 12;
      const tag = view.getUint16(entryPos, littleEndian);
      const type = view.getUint16(entryPos + 2, littleEndian);
      const count = view.getUint32(entryPos + 4, littleEndian);
      tags[tag] = readTagValues(view, type, count, entryPos + 8, littleEndian);
    }

    const getFirst = (id, fallback) => (tags[id] && tags[id].length ? tags[id][0] : fallback);

    const width = getFirst(256, 0);
    const height = getFirst(257, 0);
    if (!width || !height) {
      throw new Error('TIFF header is missing image width or height.');
    }

    const bitsPerSampleArr = tags[258] || [8];
    const bps = bitsPerSampleArr[0];
    if (bps !== 8 && bps !== 16) {
      throw new Error(`Unsupported TIFF bit depth: ${bps}-bit (expected 8-bit or 16-bit).`);
    }

    const compression = getFirst(259, 1);
    const photometric = getFirst(262, 1);
    const samplesPerPixel = getFirst(277, bitsPerSampleArr.length || 1);
    const planarConfig = getFirst(284, 1);
    const predictor = getFirst(317, 1);
    const colorMap = tags[320] || null;

    const bytesPerSample = bps / 8;
    const isTiled = Boolean(tags[324] && tags[322] && tags[323]);
    const totalSamples = width * height * samplesPerPixel;
    const rawBuffer = new Uint8Array(totalSamples * bytesPerSample);

    if (isTiled) {
      const tileW = getFirst(322, width);
      const tileH = getFirst(323, height);
      const tileOffsets = tags[324];
      const tileCounts = tags[325];
      const tilesAcross = Math.ceil(width / tileW);
      const tilesDown = Math.ceil(height / tileH);
      const tileSpp = planarConfig === 2 ? 1 : samplesPerPixel;
      const expectedTileBytes = tileW * tileH * tileSpp * bytesPerSample;

      for (let tIdx = 0; tIdx < tileOffsets.length; tIdx++) {
        const plane = planarConfig === 2 ? Math.floor(tIdx / (tilesAcross * tilesDown)) : 0;
        const planeTileIdx = planarConfig === 2 ? tIdx % (tilesAcross * tilesDown) : tIdx;
        const ty = Math.floor(planeTileIdx / tilesAcross);
        const tx = planeTileIdx % tilesAcross;

        const slice = bytes.subarray(tileOffsets[tIdx], tileOffsets[tIdx] + tileCounts[tIdx]);
        const decoded = await decompressChunk(slice, compression, expectedTileBytes);
        if (predictor === 2) {
          undoHorizontalPredictor(decoded, tileW, tileH, tileSpp, bps, littleEndian);
        }

        const copyW = Math.min(tileW, width - tx * tileW);
        const copyH = Math.min(tileH, height - ty * tileH);

        for (let r = 0; r < copyH; r++) {
          const dstY = ty * tileH + r;
          if (planarConfig === 1) {
            const srcStart = r * tileW * samplesPerPixel * bytesPerSample;
            const dstStart = (dstY * width + tx * tileW) * samplesPerPixel * bytesPerSample;
            rawBuffer.set(decoded.subarray(srcStart, srcStart + copyW * samplesPerPixel * bytesPerSample), dstStart);
          } else {
            const planeOffset = plane * width * height * bytesPerSample;
            const srcStart = r * tileW * bytesPerSample;
            const dstStart = planeOffset + (dstY * width + tx * tileW) * bytesPerSample;
            rawBuffer.set(decoded.subarray(srcStart, srcStart + copyW * bytesPerSample), dstStart);
          }
        }
      }
    } else {
      const stripOffsets = tags[273];
      const stripCounts = tags[279];
      if (!stripOffsets || !stripCounts) {
        throw new Error('TIFF is missing strip offsets/byte counts.');
      }
      const rowsPerStrip = getFirst(278, height);
      const stripsPerPlane = Math.ceil(height / rowsPerStrip);
      const stripSpp = planarConfig === 2 ? 1 : samplesPerPixel;

      for (let sIdx = 0; sIdx < stripOffsets.length; sIdx++) {
        const plane = planarConfig === 2 ? Math.floor(sIdx / stripsPerPlane) : 0;
        const planeStripIdx = planarConfig === 2 ? sIdx % stripsPerPlane : sIdx;
        const startRow = planeStripIdx * rowsPerStrip;
        const stripRows = Math.min(rowsPerStrip, height - startRow);
        if (stripRows <= 0) continue;

        const expectedBytes = width * stripRows * stripSpp * bytesPerSample;
        const slice = bytes.subarray(stripOffsets[sIdx], stripOffsets[sIdx] + stripCounts[sIdx]);
        const decoded = await decompressChunk(slice, compression, expectedBytes);
        if (predictor === 2) {
          undoHorizontalPredictor(decoded, width, stripRows, stripSpp, bps, littleEndian);
        }

        const dstBase =
          planarConfig === 2
            ? plane * width * height * bytesPerSample + startRow * width * bytesPerSample
            : startRow * width * samplesPerPixel * bytesPerSample;

        const copyLen = Math.min(decoded.length, expectedBytes, rawBuffer.length - dstBase);
        rawBuffer.set(decoded.subarray(0, copyLen), dstBase);
      }
    }

    const pixelCount = width * height;
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    const rawGray = new Float64Array(pixelCount);
    const maxPossible = bps === 16 ? 65535 : 255;

    let rawView = null;
    let displayScale = 1;
    if (bps === 16) {
      rawView = new DataView(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);
      let maxObserved = 0;
      const step = Math.max(1, Math.floor(totalSamples / 30000));
      for (let i = 0; i < totalSamples; i += step) {
        const v = rawView.getUint16(i * 2, littleEndian);
        if (v > maxObserved) maxObserved = v;
      }
      if (maxObserved > 0 && maxObserved <= 4095) {
        displayScale = 255 / 4095;
      } else if (maxObserved > 4095 && maxObserved <= 16383) {
        displayScale = 255 / 16383;
      } else {
        displayScale = 255 / 65535;
      }
    }

    const readRawSample = (sampleIdx) => {
      if (bps === 8) return rawBuffer[sampleIdx];
      return rawView.getUint16(sampleIdx * 2, littleEndian);
    };

    const getRawChannel = (pxIdx, ch) => {
      const idx = planarConfig === 2 ? ch * pixelCount + pxIdx : pxIdx * samplesPerPixel + ch;
      return readRawSample(idx);
    };

    let rawChannels = null;

    if (photometric === 2 && samplesPerPixel >= 3) {
      const rArr = new Float64Array(pixelCount);
      const gArr = new Float64Array(pixelCount);
      const bArr = new Float64Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) {
        const r = getRawChannel(i, 0);
        const g = getRawChannel(i, 1);
        const b = getRawChannel(i, 2);
        rArr[i] = r;
        gArr[i] = g;
        bArr[i] = b;
        rawGray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        const o = i * 4;
        rgba[o] = Math.min(255, Math.round(r * displayScale));
        rgba[o + 1] = Math.min(255, Math.round(g * displayScale));
        rgba[o + 2] = Math.min(255, Math.round(b * displayScale));
        rgba[o + 3] = samplesPerPixel >= 4 ? Math.min(255, Math.round(getRawChannel(i, 3) * displayScale)) : 255;
      }
      rawChannels = { r: rArr, g: gArr, b: bArr };
    } else if (photometric === 3 && colorMap) {
      const paletteSize = 1 << bps;
      const rArr = new Float64Array(pixelCount);
      const gArr = new Float64Array(pixelCount);
      const bArr = new Float64Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) {
        const idx = bps === 8 ? rawBuffer[i] : rawView.getUint16(i * 2, littleEndian);
        const r = (colorMap[idx] || 0) >> 8;
        const g = (colorMap[paletteSize + idx] || 0) >> 8;
        const b = (colorMap[paletteSize * 2 + idx] || 0) >> 8;
        rArr[i] = r;
        gArr[i] = g;
        bArr[i] = b;
        rawGray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        const o = i * 4;
        rgba[o] = r;
        rgba[o + 1] = g;
        rgba[o + 2] = b;
        rgba[o + 3] = 255;
      }
      rawChannels = { r: rArr, g: gArr, b: bArr };
    } else {
      // Grayscale: Photometric 0 = WhiteIsZero, 1 = BlackIsZero
      const invert = photometric === 0;
      for (let i = 0; i < pixelCount; i++) {
        let v = getRawChannel(i, 0);
        if (invert) v = maxPossible - v;
        rawGray[i] = v;
        const d = Math.min(255, Math.round(v * displayScale));
        const o = i * 4;
        rgba[o] = d;
        rgba[o + 1] = d;
        rgba[o + 2] = d;
        rgba[o + 3] = 255;
      }
    }

    return {
      width,
      height,
      rgba,
      rawGray,
      rawChannels,
      bitsPerSample: bps,
      maxPossible,
      samplesPerPixel,
      photometric,
      compression,
    };
  }

  /**
   * Encodes an uncompressed 16-bit grayscale TIFF (BlackIsZero) — standard format for raw Western blots.
   */
  function encodeTiffGray16(width, height, gray16) {
    const numEntries = 10;
    const pixelBytes = width * height * 2;
    const headerSize = 8;
    const ifdSize = 2 + numEntries * 12 + 4;
    const pixelOffset = headerSize + ifdSize;
    const totalSize = pixelOffset + pixelBytes;

    const buf = new ArrayBuffer(totalSize);
    const view = new DataView(buf);
    const out = new Uint8Array(buf);

    out[0] = 0x49;
    out[1] = 0x49;
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);

    let pos = 8;
    view.setUint16(pos, numEntries, true);
    pos += 2;

    function writeEntry(tag, type, count, value) {
      view.setUint16(pos, tag, true);
      view.setUint16(pos + 2, type, true);
      view.setUint32(pos + 4, count, true);
      if (type === 3 && count === 1) {
        view.setUint16(pos + 8, value, true);
      } else {
        view.setUint32(pos + 8, value, true);
      }
      pos += 12;
    }

    writeEntry(256, 4, 1, width);
    writeEntry(257, 4, 1, height);
    writeEntry(258, 3, 1, 16);
    writeEntry(259, 3, 1, 1);
    writeEntry(262, 3, 1, 1); // BlackIsZero
    writeEntry(273, 4, 1, pixelOffset);
    writeEntry(277, 3, 1, 1);
    writeEntry(278, 4, 1, height);
    writeEntry(279, 4, 1, pixelBytes);
    writeEntry(284, 3, 1, 1);

    view.setUint32(pos, 0, true);

    for (let i = 0; i < width * height; i++) {
      const clamped = Math.max(0, Math.min(65535, Math.round(gray16[i])));
      view.setUint16(pixelOffset + i * 2, clamped, true);
    }

    return buf;
  }

  /**
   * Encodes an uncompressed 8-bit RGB TIFF from RGBA pixel data.
   */
  function encodeTiffRGB(width, height, rgba) {
    const numEntries = 11;
    const pixelBytes = width * height * 3;
    const headerSize = 8;
    const ifdSize = 2 + numEntries * 12 + 4;
    const extraBytes = 6;
    const pixelOffset = headerSize + ifdSize + extraBytes;
    const totalSize = pixelOffset + pixelBytes;

    const buf = new ArrayBuffer(totalSize);
    const view = new DataView(buf);
    const out = new Uint8Array(buf);

    out[0] = 0x49;
    out[1] = 0x49;
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);

    let pos = 8;
    view.setUint16(pos, numEntries, true);
    pos += 2;

    const bpsOffset = headerSize + ifdSize;

    function writeEntry(tag, type, count, value) {
      view.setUint16(pos, tag, true);
      view.setUint16(pos + 2, type, true);
      view.setUint32(pos + 4, count, true);
      if (type === 3 && count === 1) {
        view.setUint16(pos + 8, value, true);
      } else {
        view.setUint32(pos + 8, value, true);
      }
      pos += 12;
    }

    writeEntry(256, 4, 1, width);
    writeEntry(257, 4, 1, height);
    writeEntry(258, 3, 3, bpsOffset);
    writeEntry(259, 3, 1, 1);
    writeEntry(262, 3, 1, 2);
    writeEntry(273, 4, 1, pixelOffset);
    writeEntry(277, 3, 1, 3);
    writeEntry(278, 4, 1, height);
    writeEntry(279, 4, 1, pixelBytes);
    writeEntry(284, 3, 1, 1);
    writeEntry(317, 3, 1, 1);

    view.setUint32(pos, 0, true);

    view.setUint16(bpsOffset, 8, true);
    view.setUint16(bpsOffset + 2, 8, true);
    view.setUint16(bpsOffset + 4, 8, true);

    let dst = pixelOffset;
    for (let i = 0; i < width * height; i++) {
      const s = i * 4;
      out[dst++] = rgba[s];
      out[dst++] = rgba[s + 1];
      out[dst++] = rgba[s + 2];
    }

    return buf;
  }

  const api = {
    isTiffBuffer,
    decodeTiff,
    encodeTiffGray16,
    encodeTiffRGB,
    decodeLZW,
    decodePackBits,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.TiffDecoder = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
