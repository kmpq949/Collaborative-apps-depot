import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PlateFormat = require('../js/plate-format.js');
const CellAnalyzer = require('../js/cell-analyzer.js');
const StatsEngine = require('../js/stats-engine.js');
const Charts = require('../js/charts.js');
const DemoGenerator = require('../js/demo-generator.js');
const Exporter = require('../js/xlsx-exporter.js');

test('PlateFormat parses 96-well, 384-well, direct C2.jpg, EVOS, and Operetta filenames', () => {
  const c2 = PlateFormat.parseWellFromFilename('C2.jpg');
  assert.equal(c2.wellId, 'C02');
  assert.equal(c2.row, 2);
  assert.equal(c2.col, 1);
  assert.equal(c2.fits96, true);

  const p24 = PlateFormat.parseWellFromFilename('PlateA_P24_BF.tif');
  assert.equal(p24.wellId, 'P24');
  assert.equal(p24.row, 15);
  assert.equal(p24.col, 23);
  assert.equal(p24.fits96, false);

  const evos = PlateFormat.parseWellFromFilename('Scan_p00_0_H12f03d4.TIF');
  assert.equal(evos.wellId, 'H12');
  assert.equal(evos.field, 3);
  assert.equal(evos.channel, 'd4');

  const operetta = PlateFormat.parseWellFromFilename('r14c22f02p01-ch1.tiff');
  assert.equal(operetta.wellId, 'N22');
  assert.equal(operetta.field, 2);
  assert.equal(operetta.fits96, false);

  assert.equal(PlateFormat.getAllWellIds(96).length, 96);
  assert.equal(PlateFormat.getAllWellIds(384).length, 384);
});

test('PlateFormat auto-switches to 384-well and groups multi-FOV files per well', () => {
  const files = [
    { name: 'Scan_A01_f00.tif' },
    { name: 'Scan_A01_f01.tif' },
    { name: 'Scan_P24_f00.tif' },
    { name: 'unlabeled.png' },
  ];
  const res = PlateFormat.mapFilesToPlate(files, 96);
  assert.equal(res.effectiveFormat, 384);
  assert.equal(res.autoSwitchedTo384, true);
  assert.equal(res.fieldsByWell.get('A01').length, 2);
  assert.equal(res.multiFieldWells, 1);
  assert.equal(res.unmatched.length, 1);
});

test('CellAnalyzer Beer-Lambert X-gal unmixing rejects cyan lamp cast & achromatic gray while quantifying blue X-gal', () => {
  // Construct tiny synthetic patch with cyan-tinted background (226,252,255),
  // unstained gray cell pixel (180,201,203 = exact 0.8x neutral attenuation),
  // and blue X-gal stained pixel (45,130,165)
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    if (i < 160) {
      // Bright cool-tinted background
      rgba[p] = 226;
      rgba[p + 1] = 252;
      rgba[p + 2] = 255;
      rgba[p + 3] = 255;
    } else if (i < 210) {
      // Unstained cell: uniform 0.78x brightfield attenuation (zero X-gal)
      rgba[p] = 176;
      rgba[p + 1] = 197;
      rgba[p + 2] = 199;
      rgba[p + 3] = 255;
    } else {
      // X-gal blue stained cell pixel
      rgba[p] = 45;
      rgba[p + 1] = 130;
      rgba[p + 2] = 165;
      rgba[p + 3] = 255;
    }
  }

  const bgInfo = CellAnalyzer.estimateBackground(rgba, w, h, false);
  const { xgalOD, achromOD } = CellAnalyzer.computeOpticalMaps(rgba, w, h, bgInfo, 'beer_lambert');

  // Unstained cell pixel index 180 should have ~0 XgalOD despite positive achromatic brightfield OD
  assert.ok(xgalOD[180] < 0.02, `Expected near-zero XgalOD on unstained cell, got ${xgalOD[180]}`);
  assert.ok(achromOD[180] > 0.07, `Expected positive brightfield OD on unstained cell, got ${achromOD[180]}`);

  // Blue X-gal stained pixel index 230 should have strong positive XgalOD
  assert.ok(xgalOD[230] > 0.6, `Expected strong XgalOD on X-gal blue pixel, got ${xgalOD[230]}`);
});

test('CellAnalyzer detects single cells in brightfield and quantifies SA-beta-gal across low vs high senescence', () => {
  const lowField = DemoGenerator.generateSyntheticField({
    width: 320,
    height: 220,
    cellCount: 70,
    senescentFraction: 0.06,
    stainStrength: 0.7,
    seed: 101,
  });
  const highField = DemoGenerator.generateSyntheticField({
    width: 320,
    height: 220,
    cellCount: 60,
    senescentFraction: 0.82,
    stainStrength: 1.15,
    seed: 202,
  });

  const lowRes = CellAnalyzer.analyzeImage(lowField.rgba, lowField.width, lowField.height);
  const highRes = CellAnalyzer.analyzeImage(highField.rgba, highField.width, highField.height);

  assert.ok(lowRes.summary.totalCells >= 30, `Expected >=30 brightfield cells in low field, got ${lowRes.summary.totalCells}`);
  assert.ok(highRes.summary.totalCells >= 25, `Expected >=25 brightfield cells in high field, got ${highRes.summary.totalCells}`);
  assert.ok(lowRes.summary.pctPositive < 20, `Expected low % SA-b-gal+ (<20%), got ${lowRes.summary.pctPositive}`);
  assert.ok(highRes.summary.pctPositive > 60, `Expected high % SA-b-gal+ (>60%), got ${highRes.summary.pctPositive}`);
  assert.ok(
    highRes.summary.meanBlueIntensityAll > lowRes.summary.meanBlueIntensityAll * 2.5,
    'High senescence field should have substantially higher mean blue OD'
  );
  assert.ok(highRes.summary.hScore > lowRes.summary.hScore + 80, 'H-score should clearly separate high vs low senescence');

  // Verify instant reclassification preserves total cell count and updates % positive monotonically
  const stricter = CellAnalyzer.reclassifyResult(highRes, { ...highRes.settings, positivityThreshold: 0.55 });
  assert.equal(stricter.summary.totalCells, highRes.summary.totalCells);
  assert.ok(stricter.summary.pctPositive <= highRes.summary.pctPositive);

  // Verify multi-FOV pooling combines total cells across FOVs
  const pooled = CellAnalyzer.poolFovResults([lowRes, highRes], lowRes.settings);
  assert.equal(pooled.fovCount, 2);
  assert.equal(pooled.totalCells, lowRes.summary.totalCells + highRes.summary.totalCells);
});

test('StatsEngine computes Welch t-test, HTS Z-prime factor, and 4PL EC50/IC50 fits accurately', () => {
  const neg = [4.8, 5.2, 6.1, 5.5, 4.9, 5.8];
  const pos = [83.2, 86.1, 84.5, 81.9, 85.4, 87.0];

  const ttest = StatsEngine.welchTTest(pos, neg);
  assert.ok(ttest.pValue < 0.0001, `Expected p < 0.0001, got ${ttest.pValue}`);
  assert.equal(ttest.stars, '****');

  const qc = StatsEngine.computePlateQC(pos, neg);
  assert.equal(qc.valid, true);
  assert.ok(qc.zPrime > 0.8, `Expected excellent Z' > 0.8, got ${qc.zPrime}`);
  assert.ok(qc.sbRatio > 14);
  assert.ok(qc.ssmd > 25);

  // Fit 4PL curve with true EC50 = 100 nM
  const trueParams = { bottom: 6, top: 88, logEC50: 2.0, hill: 1.4 };
  const doses = [3, 10, 30, 100, 300, 1000, 3000];
  const pts = doses.map((d) => ({ dose: d, y: StatsEngine.eval4PL(Math.log10(d), trueParams) }));
  const fit = StatsEngine.fit4PL(pts);

  assert.equal(fit.valid, true);
  assert.equal(fit.direction, 'EC50');
  assert.ok(Math.abs(fit.ec50 - 100) < 8, `Expected EC50 near 100, got ${fit.ec50}`);
  assert.ok(fit.rSquared > 0.995, `Expected R^2 > 0.995, got ${fit.rSquared}`);
});

test('Charts and Exporter generate valid SVGs, CSVs, and 4-sheet 96/384-well .xlsx workbooks', () => {
  const synth = DemoGenerator.generateSyntheticField({ width: 240, height: 160, cellCount: 40, senescentFraction: 0.5, seed: 77 });
  const res = CellAnalyzer.analyzeImage(synth.rgba, synth.width, synth.height);

  const histSvg = Charts.renderCellHistogram(res.cells, res.settings);
  const scatterSvg = Charts.renderAreaVsIntensityScatter(res.cells, res.settings, res.cells[0]?.id ?? null);
  assert.ok(histSvg.startsWith('<svg') && histSvg.includes('Cell Count'));
  assert.ok(scatterSvg.startsWith('<svg') && scatterSvg.includes('data-cell-id='));

  const wellRows = [
    { wellId: 'A01', group: 'Young Ctrl', role: 'neg_ctrl', dose: null, doseUnit: 'nM', excluded: false, fovCount: 1, ...res.summary },
    { wellId: 'P24', group: 'Senescent', role: 'pos_ctrl', dose: 100, doseUnit: 'nM', excluded: false, fovCount: 1, ...res.summary },
  ];
  const singleCellRows = res.cells.map((c) => ({ wellId: 'A01', group: 'Young Ctrl', fovIndex: 0, ...c }));

  const xlsx384 = Exporter.generateXlsx({
    plateFormat: 384,
    wellRows,
    activeMetricLabel: '% SA-beta-Gal+',
    groupSummary: StatsEngine.computeGroupSummaries(wellRows, 'pctPositive'),
    plateQC: { valid: false, reason: 'demo' },
    doseFit: { valid: false, reason: 'demo' },
    singleCellRows,
  });

  // Verify ZIP local file header magic bytes PK\x03\x04
  assert.equal(xlsx384[0], 0x50);
  assert.equal(xlsx384[1], 0x4b);
  assert.equal(xlsx384[2], 0x03);
  assert.equal(xlsx384[3], 0x04);
  const textView = Buffer.from(xlsx384).toString('utf8');
  assert.ok(textView.includes('Plate_Heatmap_Matrix'));
  assert.ok(textView.includes('Well_Summary'));
  assert.ok(textView.includes('Group_Stats_QC'));
  assert.ok(textView.includes('Single_Cell_Data'));
  assert.ok(textView.includes('P24'));

  const wellCsv = Exporter.generateWellCsv(wellRows);
  const cellCsv = Exporter.generateSingleCellCsv(singleCellRows);
  assert.ok(wellCsv.includes('Pct_SA_bGal_Positive') && wellCsv.includes('A01'));
  assert.ok(cellCsv.includes('Mean_Xgal_OD') && cellCsv.includes('Integrated_Xgal_OD'));
});
