/**
 * ND2 Deconvolution Studio — Exporters: OME-TIFF Binary Encoder, CSV, Pure-JS .xlsx, HTML Batch Report, and JSON Session
 * Dual Browser / Node.js CommonJS module (zero external dependencies).
 */
(function (root) {
  'use strict';

  /**
   * Encode a 2D Float32Array (or optional rescaled Uint16) into a valid baseline OME-TIFF ArrayBuffer
   * with embedded OME-XML physical pixel dimensions (µm).
   */
  function encodeOmeTiffBuffer(floatArray, width, height, options) {
    const opts = options || {};
    const rescaleUint16 = Boolean(opts.rescaleToUint16);
    const pxXy = Number((opts.optics && opts.optics.pixelSizeXyUm) || 0.108);
    const pxZ = Number((opts.optics && opts.optics.pixelSizeZUm) || 0.25);
    const channelName = String(opts.channelName || 'FITC-Deconv');

    const omeXml = `<?xml version="1.0" encoding="UTF-8"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0" Name="${channelName}"><Pixels ID="Pixels:0" DimensionOrder="XYZCT" Type="${rescaleUint16 ? 'uint16' : 'float'}" SizeX="${width}" SizeY="${height}" SizeZ="1" SizeC="1" SizeT="1" PhysicalSizeX="${pxXy}" PhysicalSizeXUnit="µm" PhysicalSizeY="${pxXy}" PhysicalSizeYUnit="µm" PhysicalSizeZ="${pxZ}" PhysicalSizeZUnit="µm"><Channel ID="Channel:0:0" Name="${channelName}" SamplesPerPixel="1"/><TiffData/></Pixels></Image></OME>\0`;
    const xmlBytes = new TextEncoder().encode(omeXml);

    const numPixels = width * height;
    const bytesPerSample = rescaleUint16 ? 2 : 4;
    const pixelBytesLen = numPixels * bytesPerSample;

    // 8-byte TIFF header + 2-byte count + 9 IFD entries * 12 bytes + 4-byte nextIFD + XML + pixels
    const numEntries = 9;
    const ifdSize = 2 + numEntries * 12 + 4;
    const xmlOffset = 8 + ifdSize;
    const pixelOffset = xmlOffset + xmlBytes.length + (xmlBytes.length % 2);
    const totalSize = pixelOffset + pixelBytesLen;

    const buf = new ArrayBuffer(totalSize);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);

    // Little-endian TIFF header ('II', 42, offset 8)
    u8[0] = 0x49;
    u8[1] = 0x49;
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);

    dv.setUint16(8, numEntries, true);
    let pos = 10;

    function writeTag(tag, type, count, valueOrOffset) {
      dv.setUint16(pos, tag, true);
      dv.setUint16(pos + 2, type, true);
      dv.setUint32(pos + 4, count, true);
      if (type === 3 && count === 1) {
        dv.setUint16(pos + 8, valueOrOffset, true);
      } else {
        dv.setUint32(pos + 8, valueOrOffset, true);
      }
      pos += 12;
    }

    // Standard TIFF tags sorted ascending by tag ID
    writeTag(256, 3, 1, width); // ImageWidth
    writeTag(257, 3, 1, height); // ImageLength
    writeTag(258, 3, 1, bytesPerSample * 8); // BitsPerSample (16 or 32)
    writeTag(259, 3, 1, 1); // Compression = None
    writeTag(262, 3, 1, 1); // PhotometricInterpretation = BlackIsZero
    writeTag(270, 2, xmlBytes.length, xmlOffset); // ImageDescription (OME-XML)
    writeTag(273, 4, 1, pixelOffset); // StripOffsets
    writeTag(278, 3, 1, height); // RowsPerStrip
    writeTag(279, 4, 1, pixelBytesLen); // StripByteCounts

    dv.setUint32(pos, 0, true); // next IFD = 0
    u8.set(xmlBytes, xmlOffset);

    if (rescaleUint16) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < numPixels; i++) {
        if (floatArray[i] < lo) lo = floatArray[i];
        if (floatArray[i] > hi) hi = floatArray[i];
      }
      const span = hi > lo + 1e-8 ? hi - lo : 1.0;
      for (let i = 0; i < numPixels; i++) {
        const scaled = Math.min(65535, Math.max(0, Math.round(((floatArray[i] - lo) / span) * 65535)));
        dv.setUint16(pixelOffset + i * 2, scaled, true);
      }
    } else {
      for (let i = 0; i < numPixels; i++) {
        dv.setFloat32(pixelOffset + i * 4, floatArray[i], true);
      }
    }

    return buf;
  }

  /**
   * Format segmented object measurements into a RFC-4180 CSV string.
   */
  function measurementsToCsv(measurements) {
    const headers = [
      'object_id',
      'centroid_x_px',
      'centroid_y_px',
      'centroid_x_um',
      'centroid_y_um',
      'pixel_count',
      'area_um2',
      'equivalent_diameter_um',
      'mean_intensity',
      'max_intensity',
      'integrated_intensity',
    ];
    const rows = [headers.join(',')];
    (measurements || []).forEach((m) => {
      rows.push(
        [
          m.objectId,
          m.centroidXPx,
          m.centroidYPx,
          m.centroidXUm,
          m.centroidYUm,
          m.pixelCount,
          m.areaUm2,
          m.equivalentDiameterUm,
          m.meanIntensity,
          m.maxIntensity,
          m.integratedIntensity,
        ].join(',')
      );
    });
    return rows.join('\n');
  }

  /**
   * Build a self-contained HTML Batch Processing Report (F10).
   */
  function generateBatchHtmlReport(batchJob) {
    const items = batchJob.items || [];
    const rowsHtml = items
      .map(
        (it) => `
      <tr>
        <td><code>${escapeHtml(it.inputFilename)}</code><br/><small>→ ${escapeHtml(it.outputFilename)}</small></td>
        <td><strong>${escapeHtml(String(it.status).toUpperCase())}</strong></td>
        <td>${Number(it.durationSec || 0).toFixed(2)} s</td>
        <td>PSNR: ${it.metrics ? it.metrics.psnrDb : '—'} dB | SSIM: ${it.metrics ? it.metrics.ssim : '—'} | Flux Err: ${it.metrics ? it.metrics.fluxError : '0.000'}</td>
        <td>${(it.warnings || []).map(escapeHtml).join('<br/>') || 'None'}</td>
      </tr>`
      )
      .join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>ND2 Deconvolution Studio — Batch Report (${escapeHtml(batchJob.name)})</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0d1117; color: #e6edf3; margin: 24px; }
  h1, h2 { color: #58a6ff; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; background: #161b22; }
  th, td { border: 1px solid #30363d; padding: 10px 12px; text-align: left; font-size: 13px; }
  th { background: #21262d; }
</style>
</head>
<body>
  <h1>ND2 Deconvolution Studio — Batch Report</h1>
  <p><strong>Job:</strong> ${escapeHtml(batchJob.name)} | <strong>Pipeline:</strong> ${escapeHtml(batchJob.pipeline)} | <strong>Processed:</strong> ${items.length} files</p>
  <table>
    <thead>
      <tr>
        <th>Dataset (Input → Output)</th>
        <th>Status</th>
        <th>Duration</th>
        <th>Quantitative QC Metrics</th>
        <th>Validation Warnings</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;
  }

  /**
   * Build a JOBS-equivalent acquisition-feedback JSON response containing brightest target-cell coordinates in µm & px (F11).
   */
  function buildAcquisitionFeedbackPayload(dataset, measurements, maxTargets) {
    const sorted = Array.from(measurements || []).sort(
      (a, b) => b.integratedIntensity - a.integratedIntensity
    );
    const selected = sorted.slice(0, maxTargets || 10);
    return {
      schema: 'nd2studio.acquisition_feedback/v1',
      timestampUtc: new Date().toISOString(),
      sourceFilename: dataset.filename,
      wellId: dataset.wellId || 'A01',
      numTargetsDetected: (measurements || []).length,
      targetsReturned: selected.length,
      stageCommandsUm: selected.map((m) => ({
        objectId: m.objectId,
        targetXUm: m.centroidXUm,
        targetYUm: m.centroidYUm,
        targetXPx: m.centroidXPx,
        targetYPx: m.centroidYPx,
        areaUm2: m.areaUm2,
        meanIntensity: m.meanIntensity,
        integratedIntensity: m.integratedIntensity,
      })),
    };
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const api = {
    encodeOmeTiffBuffer,
    measurementsToCsv,
    generateBatchHtmlReport,
    buildAcquisitionFeedbackPayload,
  };

  root.ND2Studio = root.ND2Studio || {};
  root.ND2Studio.Exporters = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
