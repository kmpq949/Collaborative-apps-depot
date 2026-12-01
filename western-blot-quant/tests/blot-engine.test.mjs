import test from 'node:test';
import assert from 'node:assert/strict';

import ImageOps from '../js/image-ops.js';
import BlotEngine from '../js/blot-engine.js';
import DemoGenerator from '../js/demo-generator.js';

test('Auto polarity detects dark-on-light (ECL) and bright-on-dark (LI-COR fluorescence)', () => {
  const ecl = DemoGenerator.generateChemiDocDoseResponse();
  const eclPol = ImageOps.detectPolarity(ecl.rawGray, ecl.width, ecl.height, ecl.maxPossible, ecl.suggestedRoi);
  assert.equal(eclPol.polarity, 'dark-on-light');

  const fluor = DemoGenerator.generateLicorFluorescentKnockdown();
  const fluorPol = ImageOps.detectPolarity(
    fluor.rawGray,
    fluor.width,
    fluor.height,
    fluor.maxPossible,
    fluor.suggestedRoi
  );
  assert.equal(fluorPol.polarity, 'bright-on-dark');
});

test('ChemiDoc 16-bit dose-response demo: auto-detects 10 lanes, resolves doublet, and recovers biological fold-change', () => {
  const demo = DemoGenerator.generateChemiDocDoseResponse();
  const res1 = BlotEngine.runFullAnalysis(demo.rawGray, demo.width, demo.height, {
    polarity: 'dark-on-light',
    maxPossible: demo.maxPossible,
    roi: demo.suggestedRoi,
    bgRoi: demo.suggestedBgRoi,
  });

  // 10 lanes (1 ladder + 9 sample lanes)
  assert.equal(res1.lanes.length, 10, `Expected 10 lanes, got ${res1.lanes.length}`);

  // Apply demo lane metadata & re-group rows
  res1.lanes.forEach((l, i) => {
    const m = demo.suggestedLaneMeta[i];
    l.name = m.name;
    l.group = m.group;
    l.isLadder = Boolean(m.isLadder);
  });

  const rows = BlotEngine.groupBandsIntoRows(res1.bands, res1.lanes, demo.suggestedRoi);
  // Expect 4 target rows: Target ~55kDa, p-ERK1 44kDa, p-ERK2 42kDa, GAPDH 37kDa
  assert.equal(rows.length, 4, `Expected 4 target rows (including doublet), got ${rows.length}`);

  // Re-quantify with GAPDH loading control (row index 3), Vehicle Ctrl reference, and MW ladder calibration
  const res2 = BlotEngine.runFullAnalysis(demo.rawGray, demo.width, demo.height, {
    polarity: 'dark-on-light',
    maxPossible: demo.maxPossible,
    roi: demo.suggestedRoi,
    bgRoi: demo.suggestedBgRoi,
    existingLanes: res1.lanes,
    existingBands: res1.bands,
    existingRows: rows,
    ladderKda: demo.suggestedLadderKda,
    normConfig: {
      mode: 'row',
      loadingRowId: rows[3].id,
      referenceType: 'group',
      referenceGroup: 'Vehicle Ctrl',
    },
  });

  // MW calibration R^2 should be high (> 0.97)
  assert.ok(res2.mwCalibration && res2.mwCalibration.r2 > 0.97, 'Expected tight MW ladder calibration fit');

  // Target row (index 0) fold-change should recover ~1.0x (Ctrl), ~2.4x (1 uM), ~4.6x (10 uM)
  const targetStats = res2.groupStats.filter((g) => g.rowId === rows[0].id);
  const ctrl = targetStats.find((g) => g.group === 'Vehicle Ctrl');
  const d1 = targetStats.find((g) => g.group === 'Drug 1 µM');
  const d10 = targetStats.find((g) => g.group === 'Drug 10 µM');

  assert.ok(ctrl && d1 && d10, 'Missing expected dose-response groups');
  assert.ok(Math.abs(ctrl.meanFold - 1.0) < 0.05, `Control fold should be 1.0, got ${ctrl.meanFold}`);
  assert.ok(d1.meanFold > 2.0 && d1.meanFold < 2.9, `Drug 1uM fold expected ~2.4x, got ${d1.meanFold}`);
  assert.ok(d10.meanFold > 4.0 && d10.meanFold < 5.3, `Drug 10uM fold expected ~4.6x, got ${d10.meanFold}`);
  assert.ok(d1.pValue < 0.01, `Expected significant Welch p-value for 1uM, got ${d1.pValue}`);
  assert.ok(d10.pValue < 0.005, `Expected highly significant Welch p-value for 10uM, got ${d10.pValue}`);
});

test('LI-COR bright-on-dark fluorescent knockdown demo recovers ~80% knockdown across all 4 background methods', () => {
  const demo = DemoGenerator.generateLicorFluorescentKnockdown();
  const baseRes = BlotEngine.runFullAnalysis(demo.rawGray, demo.width, demo.height, {
    polarity: 'bright-on-dark',
    maxPossible: demo.maxPossible,
    roi: demo.suggestedRoi,
    bgRoi: demo.suggestedBgRoi,
  });

  assert.equal(baseRes.lanes.length, 8, `Expected 8 lanes, got ${baseRes.lanes.length}`);
  assert.equal(baseRes.rows.length, 2, `Expected 2 rows (Target + β-Actin), got ${baseRes.rows.length}`);

  baseRes.lanes.forEach((l, i) => {
    l.name = demo.suggestedLaneMeta[i].name;
    l.group = demo.suggestedLaneMeta[i].group;
  });

  for (const bgMethod of ['rolling-ball', 'local-flanking', 'valley-envelope', 'manual-roi']) {
    const q = BlotEngine.runFullAnalysis(demo.rawGray, demo.width, demo.height, {
      polarity: 'bright-on-dark',
      maxPossible: demo.maxPossible,
      roi: demo.suggestedRoi,
      bgRoi: demo.suggestedBgRoi,
      params: { bgMethod },
      existingLanes: baseRes.lanes,
      existingBands: baseRes.bands,
      existingRows: baseRes.rows,
      normConfig: {
        mode: 'row',
        loadingRowId: baseRes.rows[1].id,
        referenceType: 'group',
        referenceGroup: 'siScr Ctrl',
      },
    });

    const targetStats = q.groupStats.filter((g) => g.rowId === baseRes.rows[0].id);
    const kd1 = targetStats.find((g) => g.group === 'siTarget #1');
    const kd2 = targetStats.find((g) => g.group === 'siTarget #2');
    assert.ok(kd1 && kd1.meanFold > 0.14 && kd1.meanFold < 0.34, `[${bgMethod}] Expected siTarget #1 ~0.22x, got ${kd1?.meanFold}`);
    assert.ok(kd2 && kd2.meanFold > 0.05 && kd2.meanFold < 0.24, `[${bgMethod}] Expected siTarget #2 ~0.12x, got ${kd2?.meanFold}`);
  }
});

test('Background subtraction accuracy: exact linear ratio recovery under steep curved background', () => {
  // Construct clean synthetic 2-lane blot with 3.00x true ground-truth signal ratio
  // sitting on top of a huge spatially varying membrane background gradient (140..220)
  const w = 240;
  const h = 220;
  const gray = new Float64Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Steep diagonal curved background
      gray[y * w + x] = 225 - 0.28 * y - 0.14 * x + 10 * Math.sin((y / h) * Math.PI);
    }
  }

  // Add two Gaussian bands with exact 1 : 3 amplitude ratio at identical sigma
  const addExactBand = (cx, cy, amp) => {
    for (let y = cy - 22; y <= cy + 22; y++) {
      for (let x = cx - 26; x <= cx + 26; x++) {
        const g = Math.exp(-0.5 * Math.pow((y - cy) / 5.0, 2)) * Math.exp(-Math.pow(Math.abs(x - cx) / 16, 4));
        gray[y * w + x] -= amp * g;
      }
    }
  };
  addExactBand(70, 110, 35);
  addExactBand(170, 110, 105);

  for (const bgMethod of ['rolling-ball', 'local-flanking', 'valley-envelope']) {
    const res = BlotEngine.runFullAnalysis(gray, w, h, {
      polarity: 'dark-on-light',
      maxPossible: 255,
      roi: { x: 10, y: 10, w: 220, h: 200 },
      params: { bgMethod, rollingBallRadius: 28 },
    });

    assert.equal(res.lanes.length, 2, `[${bgMethod}] should detect 2 lanes`);
    assert.equal(res.bands.length, 2, `[${bgMethod}] should detect 2 bands`);
    const sorted = res.bands.slice().sort((a, b) => a.laneIndex - b.laneIndex);
    const ratio = sorted[1].netVolume / sorted[0].netVolume;
    assert.ok(
      Math.abs(ratio - 3.0) < 0.15,
      `[${bgMethod}] Expected 3.00x ratio after background subtraction, got ${ratio.toFixed(3)}`
    );
  }
});

test('High-background saturation QC demo flags overexposed saturated band', () => {
  const demo = DemoGenerator.generateHighBgSaturationChallenge();
  const res = BlotEngine.runFullAnalysis(demo.rawGray, demo.width, demo.height, {
    polarity: 'dark-on-light',
    maxPossible: demo.maxPossible,
    roi: demo.suggestedRoi,
    bgRoi: demo.suggestedBgRoi,
  });

  assert.equal(res.lanes.length, 8);
  const satBands = res.bands.filter((b) => b.isSaturated);
  assert.ok(satBands.length >= 1, 'Expected at least 1 band to trigger Saturation QC flag');
  assert.ok(
    satBands.some((b) => b.laneIndex === 7),
    'Expected overexposed Lane 8 band to be flagged as saturated'
  );
});

test('Welch two-sample t-test matches textbook p-value', () => {
  const a = [1.0, 1.05, 0.95, 1.02];
  const b = [2.5, 2.65, 2.4, 2.55];
  const res = BlotEngine.welchTTest(a, b);
  assert.ok(res.pValue !== null && res.pValue < 0.0001, `Expected p < 0.0001, got ${res.pValue}`);

  const same = BlotEngine.welchTTest([10, 11, 9], [10, 11, 9]);
  assert.ok(Math.abs(same.pValue - 1.0) < 1e-9, `Expected identical samples p=1, got ${same.pValue}`);
});
