import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const StatsEngine = require('../js/stats-engine.js');

function makeWell(wellId, donor, group, role, spotCount, cellsPerWell = 200000, qcStatus = 'valid') {
  return {
    wellId,
    filename: `${wellId}.tif`,
    hasImage: true,
    donor,
    group,
    role,
    cellsPerWell,
    qcStatus,
    metrics: {
      spotCount,
      meanAreaUm2: 3200,
      medianAreaUm2: 3000,
      meanDiameterUm: 64,
      meanOD: 0.32,
      totalIOD: spotCount * 1000,
      coveragePct: spotCount * 0.05,
      isTNTC: false,
    },
  };
}

test('computes donor-matched negative control subtraction, SFU/10^6, SI, and Z-prime', () => {
  const wells = [
    // Donor 1: Neg mean = 4, Sample mean = 54 -> Net = 50 -> 250 / 10^6 (at 2e5 cells)
    makeWell('A01', 'D1', 'Media', 'negative', 3),
    makeWell('A02', 'D1', 'Media', 'negative', 5),
    makeWell('A03', 'D1', 'Peptide A', 'sample', 52),
    makeWell('A04', 'D1', 'Peptide A', 'sample', 56),
    makeWell('A05', 'D1', 'Peptide A', 'sample', 999, 200000, 'excluded'), // Excluded outlier
    makeWell('A06', 'D1', 'PHA', 'positive', 210),
    makeWell('A07', 'D1', 'PHA', 'positive', 230),

    // Donor 2: Neg mean = 10, Sample mean = 12 (at 1e5 cells -> net=2 -> 20/10^6 -> Negative)
    makeWell('B01', 'D2', 'Media', 'negative', 10, 100000),
    makeWell('B02', 'D2', 'Peptide A', 'sample', 12, 100000),
  ];

  const stats = StatsEngine.computePlateStatistics(wells);

  const d1Pep = stats.groupStats.find((g) => g.donor === 'D1' && g.group === 'Peptide A');
  assert.equal(d1Pep.n, 2);
  assert.equal(d1Pep.nExcluded, 1);
  assert.equal(d1Pep.meanRaw, 54);
  assert.equal(d1Pep.bgMean, 4);
  assert.equal(d1Pep.meanNet, 50);
  assert.equal(d1Pep.meanNetPerMillion, 250);
  assert.equal(d1Pep.stimulationIndex, 13.5);
  assert.equal(d1Pep.responseCall, 'Positive');

  const d2Pep = stats.groupStats.find((g) => g.donor === 'D2' && g.group === 'Peptide A');
  assert.equal(d2Pep.bgMean, 10);
  assert.equal(d2Pep.meanNet, 2);
  assert.equal(d2Pep.meanNetPerMillion, 20);
  assert.equal(d2Pep.responseCall, 'Negative');

  assert.ok(stats.plateQC.zPrime > 0.5, `Expected Z-prime > 0.5, got ${stats.plateQC.zPrime}`);
  assert.equal(stats.plateQC.zPrimeStatus, 'Excellent');
  assert.equal(stats.plateQC.excludedCount, 1);
});
