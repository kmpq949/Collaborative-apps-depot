/**
 * CrystalPlate — 6-Well & 12-Well Plate Physical Geometry & Automatic Well Grid Detection
 *
 * Implements ANSI/SLAS standard 6-well (2×3) and 12-well (3×4) culture plate geometry,
 * parametric rotated grid transforms with per-well fine-tuning offsets, and fast
 * radial-gradient circular rim correlation for automatic well localization on flatbed
 * scans and camera photographs.
 */
(function (root) {
  'use strict';

  const PLATE_SPECS = {
    '6-well': {
      id: '6-well',
      label: '6-Well Plate (2 × 3)',
      rows: 2,
      cols: 3,
      rowLabels: ['A', 'B'],
      colLabels: ['1', '2', '3'],
      wellDiameterMm: 34.8,
      pitchMm: 39.12,
      plateWidthMm: 127.76,
      plateHeightMm: 85.48,
      wellAreaCm2: 9.51,
      radiusToPitch: 34.8 / (2 * 39.12), // ~0.4448
    },
    '12-well': {
      id: '12-well',
      label: '12-Well Plate (3 × 4)',
      rows: 3,
      cols: 4,
      rowLabels: ['A', 'B', 'C'],
      colLabels: ['1', '2', '3', '4'],
      wellDiameterMm: 22.1,
      pitchMm: 26.01,
      plateWidthMm: 127.76,
      plateHeightMm: 85.48,
      wellAreaCm2: 3.84,
      radiusToPitch: 22.1 / (2 * 26.01), // ~0.4248
    },
  };

  function getPlateSpec(format) {
    return PLATE_SPECS[format] || PLATE_SPECS['6-well'];
  }

  function getWellIds(format) {
    const spec = getPlateSpec(format);
    const ids = [];
    for (let r = 0; r < spec.rows; r++) {
      for (let c = 0; c < spec.cols; c++) {
        ids.push(`${spec.rowLabels[r]}${spec.colLabels[c]}`);
      }
    }
    return ids;
  }

  /**
   * Builds a default centered plate grid scaled to the image dimensions.
   */
  function createDefaultGrid(width, height, format, options) {
    const opts = options || {};
    const spec = getPlateSpec(format);
    const orientation =
      opts.orientation === 'portrait' || opts.orientation === 'landscape'
        ? opts.orientation
        : height > width * 1.15
        ? 'portrait'
        : 'landscape';

    const gridCols = orientation === 'portrait' ? spec.rows : spec.cols;
    const gridRows = orientation === 'portrait' ? spec.cols : spec.rows;

    // Physical plate aspect ratio ~127.76 x 85.48 mm (1.4946)
    const padX = width * 0.085;
    const padY = height * 0.095;
    const availW = Math.max(20, width - 2 * padX);
    const availH = Math.max(20, height - 2 * padY);

    const pitchFromW = availW / gridCols;
    const pitchFromH = availH / gridRows;
    const pitch = Math.min(pitchFromW, pitchFromH);
    const wellRadius = pitch * spec.radiusToPitch;

    return {
      format: spec.id,
      orientation,
      centerX: width / 2,
      centerY: height / 2,
      pitchX: pitch,
      pitchY: pitch,
      wellRadius,
      angleDeg: 0,
      marginPct: opts.marginPct != null ? opts.marginPct : 9,
      wellDiameterMm: opts.wellDiameterMm != null ? opts.wellDiameterMm : spec.wellDiameterMm,
      perWellOffsets: {},
    };
  }

  /**
   * Computes pixel coordinates and inner/outer radii for every well in the plate grid.
   */
  function computeWells(grid) {
    const spec = getPlateSpec(grid.format);
    const orientation = grid.orientation === 'portrait' ? 'portrait' : 'landscape';
    const angleRad = ((grid.angleDeg || 0) * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const marginFrac = Math.max(0, Math.min(0.45, (grid.marginPct ?? 9) / 100));
    const offsets = grid.perWellOffsets || {};

    const wells = [];
    for (let r = 0; r < spec.rows; r++) {
      for (let c = 0; c < spec.cols; c++) {
        const id = `${spec.rowLabels[r]}${spec.colLabels[c]}`;
        // Local grid offset relative to plate center
        let lx, ly;
        if (orientation === 'landscape') {
          lx = (c - (spec.cols - 1) / 2) * grid.pitchX;
          ly = (r - (spec.rows - 1) / 2) * grid.pitchY;
        } else {
          // Rotated 90° clockwise visually: A1 at top-right or top-left portrait
          // Standard portrait layout: rows along X (A left, B/C right) or cols along Y
          lx = (r - (spec.rows - 1) / 2) * grid.pitchX;
          ly = (c - (spec.cols - 1) / 2) * grid.pitchY;
        }

        const rx = lx * cosA - ly * sinA;
        const ry = lx * sinA + ly * cosA;
        const off = offsets[id] || { dx: 0, dy: 0, dr: 0 };

        const cx = grid.centerX + rx + (off.dx || 0);
        const cy = grid.centerY + ry + (off.dy || 0);
        const outerRadius = Math.max(6, grid.wellRadius + (off.dr || 0));
        const innerRadius = Math.max(4, outerRadius * (1 - marginFrac));

        wells.push({
          id,
          row: r,
          col: c,
          rowLabel: spec.rowLabels[r],
          colLabel: spec.colLabels[c],
          cx,
          cy,
          outerRadius,
          innerRadius,
          hasOffset: Boolean(off.dx || off.dy || off.dr),
        });
      }
    }
    return wells;
  }

  /**
   * Computes physical mm/pixel calibration from the well diameter and outer well radius.
   */
  function getCalibration(grid) {
    const spec = getPlateSpec(grid.format);
    const wellDiameterMm = grid.wellDiameterMm > 0 ? grid.wellDiameterMm : spec.wellDiameterMm;
    const diameterPx = Math.max(2, (grid.wellRadius || 10) * 2);
    const mmPerPx = wellDiameterMm / diameterPx;
    const mm2PerPx2 = mmPerPx * mmPerPx;
    return {
      wellDiameterMm,
      diameterPx,
      mmPerPx,
      mm2PerPx2,
      pxPerMm: 1 / mmPerPx,
    };
  }

  /**
   * Builds a downsampled grayscale & Sobel gradient field for fast well-rim correlation.
   * Uses blue-dominant luminance so neutral plastic well rims retain full contrast while
   * purple crystal violet colonies (which absorb green at 590 nm and transmit blue) are suppressed.
   */
  function buildGradientField(rgba, width, height, maxDim) {
    const targetMax = maxDim || 320;
    const scale = Math.min(1, targetMax / Math.max(width, height));
    const sw = Math.max(32, Math.round(width * scale));
    const sh = Math.max(32, Math.round(height * scale));
    const gray = new Float32Array(sw * sh);

    for (let y = 0; y < sh; y++) {
      const sy = Math.min(height - 1, Math.floor(y / scale));
      const rowSrc = sy * width;
      const rowDst = y * sw;
      for (let x = 0; x < sw; x++) {
        const sx = Math.min(width - 1, Math.floor(x / scale));
        const idx = (rowSrc + sx) * 4;
        // Blue-weighted luminance suppresses crystal violet stain while keeping neutral plastic rims crisp
        gray[rowDst + x] = (0.2 * rgba[idx] + 0.1 * rgba[idx + 1] + 0.7 * rgba[idx + 2]) / 255;
      }
    }

    // 3x3 Gaussian blur to suppress grain/speckle before Sobel
    const smooth = new Float32Array(sw * sh);
    for (let y = 1; y < sh - 1; y++) {
      const r0 = (y - 1) * sw;
      const r1 = y * sw;
      const r2 = (y + 1) * sw;
      for (let x = 1; x < sw - 1; x++) {
        smooth[r1 + x] =
          (gray[r0 + x - 1] +
            2 * gray[r0 + x] +
            gray[r0 + x + 1] +
            2 * gray[r1 + x - 1] +
            4 * gray[r1 + x] +
            2 * gray[r1 + x + 1] +
            gray[r2 + x - 1] +
            2 * gray[r2 + x] +
            gray[r2 + x + 1]) /
          16;
      }
    }

    const gx = new Float32Array(sw * sh);
    const gy = new Float32Array(sw * sh);
    for (let y = 1; y < sh - 1; y++) {
      const r0 = (y - 1) * sw;
      const r1 = y * sw;
      const r2 = (y + 1) * sw;
      for (let x = 1; x < sw - 1; x++) {
        const dx =
          -smooth[r0 + x - 1] +
          smooth[r0 + x + 1] -
          2 * smooth[r1 + x - 1] +
          2 * smooth[r1 + x + 1] -
          smooth[r2 + x - 1] +
          smooth[r2 + x + 1];
        const dy =
          -smooth[r0 + x - 1] -
          2 * smooth[r0 + x] -
          smooth[r0 + x + 1] +
          smooth[r2 + x - 1] +
          2 * smooth[r2 + x] +
          smooth[r2 + x + 1];
        gx[r1 + x] = dx;
        gy[r1 + x] = dy;
      }
    }

    return { sw, sh, scale, gray: smooth, gx, gy };
  }

  // Precomputed unit-circle sampling angles for fast radial rim scoring
  const RING_SAMPLES = 32;
  const RING_COS = new Float32Array(RING_SAMPLES);
  const RING_SIN = new Float32Array(RING_SAMPLES);
  for (let i = 0; i < RING_SAMPLES; i++) {
    const theta = (2 * Math.PI * i) / RING_SAMPLES;
    RING_COS[i] = Math.cos(theta);
    RING_SIN[i] = Math.sin(theta);
  }

  /**
   * Evaluates 360° circular radial-gradient rim alignment around circle (cx, cy, r).
   * Uses robust per-angle clipping (tanh/saturation) so a complete subtle circular well rim
   * decisively outscores a few high-contrast dark colony spots, and checks inner-to-wall gradient
   * right at radius r (where plastic well walls transition from bright well floor to rim).
   */
  function scoreCircleRim(field, cx, cy, r) {
    const { sw, sh, gx, gy } = field;
    const rOuter = r * 1.03;
    if (cx - rOuter < 2 || cx + rOuter >= sw - 2 || cy - rOuter < 2 || cy + rOuter >= sh - 2) {
      return -1e6;
    }

    let radialClippedSum = 0;
    let signedClippedSum = 0;
    let tangentialSum = 0;
    let hitAngles = 0;
    const CAP = 0.28;

    for (let i = 0; i < RING_SAMPLES; i++) {
      const ca = RING_COS[i];
      const sa = RING_SIN[i];
      // Sample at r (inner wall edge) and r + 1.2 (wall shoulder) and take stronger coherent radial response
      const px0 = Math.round(cx + r * ca);
      const py0 = Math.round(cy + r * sa);
      const idx0 = py0 * sw + px0;
      const rad0 = gx[idx0] * ca + gy[idx0] * sa;
      const tan0 = -gx[idx0] * sa + gy[idx0] * ca;

      const px1 = Math.round(cx + (r + 1.2) * ca);
      const py1 = Math.round(cy + (r + 1.2) * sa);
      const idx1 = py1 * sw + px1;
      const rad1 = gx[idx1] * ca + gy[idx1] * sa;

      const rad = Math.abs(rad0) >= Math.abs(rad1) ? rad0 : rad1;
      const absRad = Math.abs(rad);
      const clipped = absRad > CAP ? CAP : absRad;
      const signedClipped = rad > CAP ? CAP : rad < -CAP ? -CAP : rad;

      radialClippedSum += clipped;
      signedClippedSum += signedClipped;
      tangentialSum += Math.min(CAP, Math.abs(tan0));
      if (absRad > 0.045) hitAngles++;
    }

    const meanRad = radialClippedSum / RING_SAMPLES;
    const coherence = Math.abs(signedClippedSum) / RING_SAMPLES;
    const meanTan = tangentialSum / RING_SAMPLES;
    const coverage = hitAngles / RING_SAMPLES;
    // Complete 360° circular ring requires high angular coverage + radial alignment
    return (meanRad * 0.55 + coherence * 0.55 - meanTan * 0.25) * (0.35 + 0.65 * coverage);
  }

  /**
   * Evaluates total circular-rim alignment score for a complete plate grid candidate.
   */
  function scorePlateCandidate(field, spec, orientation, cx, cy, pitchX, pitchY, radius, angleDeg) {
    const angleRad = (angleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    let total = 0;
    const count = spec.rows * spec.cols;

    for (let r = 0; r < spec.rows; r++) {
      for (let c = 0; c < spec.cols; c++) {
        let lx, ly;
        if (orientation === 'landscape') {
          lx = (c - (spec.cols - 1) / 2) * pitchX;
          ly = (r - (spec.rows - 1) / 2) * pitchY;
        } else {
          lx = (r - (spec.rows - 1) / 2) * pitchX;
          ly = (c - (spec.cols - 1) / 2) * pitchY;
        }
        const wx = cx + lx * cosA - ly * sinA;
        const wy = cy + lx * sinA + ly * cosA;
        const s = scoreCircleRim(field, wx, wy, radius);
        if (s < -1e5) return -1e9;
        total += s;
      }
    }
    return total / count;
  }

  /**
   * Automatically detects 6-well or 12-well plate center, pitch, well radius, and slight tilt
   * directly from an RGBA image buffer using coarse-to-fine radial-gradient rim correlation.
   */
  function autoDetectPlateGrid(rgba, width, height, format, options) {
    const opts = options || {};
    const spec = getPlateSpec(format);
    const orientation =
      opts.orientation === 'portrait' || opts.orientation === 'landscape'
        ? opts.orientation
        : height > width * 1.15
        ? 'portrait'
        : 'landscape';

    const gridCols = orientation === 'portrait' ? spec.rows : spec.cols;
    const gridRows = orientation === 'portrait' ? spec.cols : spec.rows;
    const field = buildGradientField(rgba, width, height, 300);
    const { sw, sh, scale } = field;

    const maxPitchW = (sw * 0.96) / gridCols;
    const maxPitchH = (sh * 0.96) / gridRows;
    const maxPitch = Math.min(maxPitchW, maxPitchH);
    const minPitch = maxPitch * 0.44;

    let best = {
      score: -1e9,
      cx: sw / 2,
      cy: sh / 2,
      pitchX: maxPitch * 0.85,
      pitchY: maxPitch * 0.85,
      radius: maxPitch * 0.85 * spec.radiusToPitch,
      angleDeg: 0,
    };

    // Stage 1: Coarse search across pitch, plate center, and slight tilt
    const pitchSteps = 14;
    const angles = [-3, 0, 3];

    for (let pi = 0; pi <= pitchSteps; pi++) {
      const pitch = minPitch + ((maxPitch - minPitch) * pi) / pitchSteps;
      const radius = pitch * spec.radiusToPitch;

      const halfSpanX = ((gridCols - 1) / 2) * pitch + radius + 2;
      const halfSpanY = ((gridRows - 1) / 2) * pitch + radius + 2;
      if (halfSpanX * 2 >= sw || halfSpanY * 2 >= sh) continue;

      const minCx = halfSpanX;
      const maxCx = sw - halfSpanX;
      const minCy = halfSpanY;
      const maxCy = sh - halfSpanY;

      const cxSteps = Math.max(1, Math.min(11, Math.round((maxCx - minCx) / Math.max(4, pitch * 0.14))));
      const cySteps = Math.max(1, Math.min(11, Math.round((maxCy - minCy) / Math.max(4, pitch * 0.14))));

      for (let yi = 0; yi <= cySteps; yi++) {
        const cy = cySteps === 0 ? sw / 2 : minCy + ((maxCy - minCy) * yi) / cySteps;
        for (let xi = 0; xi <= cxSteps; xi++) {
          const cx = cxSteps === 0 ? sw / 2 : minCx + ((maxCx - minCx) * xi) / cxSteps;
          for (let ai = 0; ai < angles.length; ai++) {
            const angleDeg = angles[ai];
            const score = scorePlateCandidate(field, spec, orientation, cx, cy, pitch, pitch, radius, angleDeg);
            if (score > best.score) {
              best = { score, cx, cy, pitchX: pitch, pitchY: pitch, radius, angleDeg };
            }
          }
        }
      }
    }

    // Fallback to centered default if image is completely blank/featureless
    if (best.score <= 0.015) {
      const fallback = createDefaultGrid(width, height, spec.id, {
        orientation,
        marginPct: opts.marginPct,
      });
      return {
        grid: fallback,
        confidence: 0,
        detected: false,
      };
    }

    // Stage 2: Coordinate-ascent refinement at full downsampled precision
    const stepSchedules = [
      { pos: 4, pitch: 3.5, rad: 2.2, ang: 1.5 },
      { pos: 1.6, pitch: 1.4, rad: 1.0, ang: 0.6 },
      { pos: 0.6, pitch: 0.6, rad: 0.5, ang: 0.25 },
    ];

    for (const step of stepSchedules) {
      for (let iter = 0; iter < 3; iter++) {
        let improved = false;

        // Refine cx, cy
        for (const [dx, dy] of [
          [-step.pos, 0],
          [step.pos, 0],
          [0, -step.pos],
          [0, step.pos],
        ]) {
          const s = scorePlateCandidate(
            field,
            spec,
            orientation,
            best.cx + dx,
            best.cy + dy,
            best.pitchX,
            best.pitchY,
            best.radius,
            best.angleDeg
          );
          if (s > best.score + 1e-6) {
            best.score = s;
            best.cx += dx;
            best.cy += dy;
            improved = true;
          }
        }

        // Refine isotropic pitch & radius together
        for (const dp of [-step.pitch, step.pitch]) {
          const npX = best.pitchX + dp;
          const npY = best.pitchY + dp;
          const nr = best.radius + dp * spec.radiusToPitch;
          if (nr < 6) continue;
          const s = scorePlateCandidate(field, spec, orientation, best.cx, best.cy, npX, npY, nr, best.angleDeg);
          if (s > best.score + 1e-6) {
            best.score = s;
            best.pitchX = npX;
            best.pitchY = npY;
            best.radius = nr;
            improved = true;
          }
        }

        // Refine slight pitchX/pitchY aspect stretch (camera tilt)
        for (const [dpx, dpy] of [
          [-step.pitch * 0.5, 0],
          [step.pitch * 0.5, 0],
          [0, -step.pitch * 0.5],
          [0, step.pitch * 0.5],
        ]) {
          const npX = best.pitchX + dpx;
          const npY = best.pitchY + dpy;
          if (Math.abs(npX - npY) > Math.min(npX, npY) * 0.08) continue;
          const s = scorePlateCandidate(
            field,
            spec,
            orientation,
            best.cx,
            best.cy,
            npX,
            npY,
            best.radius,
            best.angleDeg
          );
          if (s > best.score + 1e-6) {
            best.score = s;
            best.pitchX = npX;
            best.pitchY = npY;
            improved = true;
          }
        }

        // Refine radius independently (clamped near physical ratio)
        for (const dr of [-step.rad, step.rad]) {
          const nr = best.radius + dr;
          const avgPitch = (best.pitchX + best.pitchY) / 2;
          if (nr < avgPitch * 0.34 || nr > avgPitch * 0.485) continue;
          const s = scorePlateCandidate(
            field,
            spec,
            orientation,
            best.cx,
            best.cy,
            best.pitchX,
            best.pitchY,
            nr,
            best.angleDeg
          );
          if (s > best.score + 1e-6) {
            best.score = s;
            best.radius = nr;
            improved = true;
          }
        }

        // Refine angle
        for (const da of [-step.ang, step.ang]) {
          const na = best.angleDeg + da;
          if (Math.abs(na) > 15) continue;
          const s = scorePlateCandidate(
            field,
            spec,
            orientation,
            best.cx,
            best.cy,
            best.pitchX,
            best.pitchY,
            best.radius,
            na
          );
          if (s > best.score + 1e-6) {
            best.score = s;
            best.angleDeg = na;
            improved = true;
          }
        }

        if (!improved) break;
      }
    }

    // Scale back to original image coordinates
    const invScale = 1 / scale;
    const grid = {
      format: spec.id,
      orientation,
      centerX: best.cx * invScale,
      centerY: best.cy * invScale,
      pitchX: best.pitchX * invScale,
      pitchY: best.pitchY * invScale,
      wellRadius: best.radius * invScale,
      angleDeg: Math.round(best.angleDeg * 100) / 100,
      marginPct: opts.marginPct != null ? opts.marginPct : 9,
      wellDiameterMm: opts.wellDiameterMm != null ? opts.wellDiameterMm : spec.wellDiameterMm,
      perWellOffsets: {},
    };

    // Optional per-well micro-refinement for camera perspective warp
    if (opts.refinePerWell) {
      const baseWells = computeWells(grid);
      const maxShift = Math.max(2, best.radius * 0.08);
      for (const w of baseWells) {
        const bx = w.cx * scale;
        const by = w.cy * scale;
        const br = w.outerRadius * scale;
        let wBest = scoreCircleRim(field, bx, by, br);
        let bestDx = 0;
        let bestDy = 0;
        for (let dy = -maxShift; dy <= maxShift; dy += 1.5) {
          for (let dx = -maxShift; dx <= maxShift; dx += 1.5) {
            const s = scoreCircleRim(field, bx + dx, by + dy, br);
            if (s > wBest + 0.015) {
              wBest = s;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
        if (Math.abs(bestDx) > 0.5 || Math.abs(bestDy) > 0.5) {
          grid.perWellOffsets[w.id] = {
            dx: bestDx * invScale,
            dy: bestDy * invScale,
            dr: 0,
          };
        }
      }
    }

    const confidence = Math.max(0, Math.min(1, best.score / 0.45));
    return {
      grid,
      confidence,
      detected: true,
    };
  }

  /**
   * Finds which well (if any) contains image point (x, y).
   */
  function hitTestWell(wells, x, y, useOuter) {
    let closest = null;
    let closestDist = Infinity;
    for (const w of wells) {
      const dx = x - w.cx;
      const dy = y - w.cy;
      const dist = Math.hypot(dx, dy);
      const limit = useOuter ? w.outerRadius * 1.06 : w.outerRadius;
      if (dist <= limit && dist < closestDist) {
        closest = w;
        closestDist = dist;
      }
    }
    return closest;
  }

  const api = {
    PLATE_SPECS,
    getPlateSpec,
    getWellIds,
    createDefaultGrid,
    computeWells,
    getCalibration,
    autoDetectPlateGrid,
    hitTestWell,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.CrystalPlate = root.CrystalPlate || {};
    root.CrystalPlate.PlateGeometry = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
