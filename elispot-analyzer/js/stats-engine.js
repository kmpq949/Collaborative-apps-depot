/**
 * SpotSight — ELISPOT Statistical Analysis Engine
 *
 * Computes:
 *  - Per-well negative-control background subtraction (donor-matched when donor IDs are present, else plate-wide)
 *  - Normalization to SFU per 10^6 cells (e.g., PBMCs)
 *  - Group/Condition replicate statistics: n, Mean, SD, %CV, Median, Min, Max, Mean Spot Area, Total IOD Activity
 *  - Stimulation Index (SI) & standard ELISPOT positivity call (e.g. Net SFU/10^6 >= 50 AND SI >= 2.0)
 *  - Assay-level QC: Negative & Positive control means, Signal/Background ratio, and Z'-factor
 */
(function (root) {
  'use strict';

  const DEFAULT_STATS_CONFIG = {
    minNetSfuPerMillion: 50,
    minStimulationIndex: 2.0,
    minRawSfu: 10,
    clampNegativeToZero: true,
    matchNegControlByDonor: true,
  };

  function mean(arr) {
    if (!arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function sampleSD(arr) {
    if (arr.length < 2) return 0;
    const m = mean(arr);
    let ss = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      ss += d * d;
    }
    return Math.sqrt(ss / (arr.length - 1));
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
  }

  /**
   * Computes full well-level normalized results, group summary statistics, and plate QC metrics.
   *
   * @param {Array<Object>} wellRecords - Array of well objects:
   *   { wellId, filename, hasImage, donor, group, role ('sample'|'negative'|'positive'|'blank'),
   *     cellsPerWell, qcStatus ('valid'|'flagged'|'excluded'|'tntc'|'empty'),
   *     metrics: { spotCount, meanAreaUm2, medianAreaUm2, meanDiameterUm, meanOD, totalIOD, coveragePct, isTNTC } }
   * @param {Object} userConfig - Optional overrides for DEFAULT_STATS_CONFIG
   */
  function computePlateStatistics(wellRecords, userConfig = {}) {
    const cfg = { ...DEFAULT_STATS_CONFIG, ...userConfig };

    // Wells eligible for numerical statistics: must have image and not be excluded or blank
    const isIncluded = (w) =>
      Boolean(w.hasImage) && w.qcStatus !== 'excluded' && w.qcStatus !== 'empty' && w.role !== 'blank';

    // 1. Collect negative-control background per donor and plate-wide
    const negByDonor = new Map();
    const negAll = [];
    const posAll = [];

    for (const w of wellRecords) {
      if (!isIncluded(w)) continue;
      const sfu = w.metrics ? w.metrics.spotCount : 0;
      if (w.role === 'negative') {
        negAll.push(sfu);
        const donorKey = (w.donor || '').trim();
        if (donorKey) {
          if (!negByDonor.has(donorKey)) negByDonor.set(donorKey, []);
          negByDonor.get(donorKey).push(sfu);
        }
      } else if (w.role === 'positive') {
        posAll.push(sfu);
      }
    }

    const plateNegMean = negAll.length ? mean(negAll) : 0;
    const donorNegMeans = new Map();
    for (const [donorKey, vals] of negByDonor.entries()) {
      donorNegMeans.set(donorKey, mean(vals));
    }

    const getBackgroundForWell = (w) => {
      if (w.role === 'negative') {
        const dk = (w.donor || '').trim();
        if (cfg.matchNegControlByDonor && dk && donorNegMeans.has(dk)) return donorNegMeans.get(dk);
        return plateNegMean;
      }
      const dk = (w.donor || '').trim();
      if (cfg.matchNegControlByDonor && dk && donorNegMeans.has(dk)) {
        return donorNegMeans.get(dk);
      }
      return plateNegMean;
    };

    // 2. Per-well normalized table
    const wellResults = wellRecords.map((w) => {
      const m = w.metrics || {
        spotCount: 0,
        meanAreaUm2: 0,
        medianAreaUm2: 0,
        meanDiameterUm: 0,
        meanOD: 0,
        totalIOD: 0,
        coveragePct: 0,
        isTNTC: false,
      };
      const rawSfu = w.hasImage ? m.spotCount : null;
      const cells = Number(w.cellsPerWell) > 0 ? Number(w.cellsPerWell) : 200000;
      const normFactor = 1e6 / cells;
      const bgMean = w.hasImage ? getBackgroundForWell(w) : null;

      let netSfu = null;
      let rawSfuPerMillion = null;
      let netSfuPerMillion = null;

      if (rawSfu !== null) {
        const diff = w.role === 'negative' ? 0 : rawSfu - bgMean;
        netSfu = cfg.clampNegativeToZero ? Math.max(0, diff) : diff;
        rawSfuPerMillion = rawSfu * normFactor;
        netSfuPerMillion = netSfu * normFactor;
      }

      return {
        wellId: w.wellId,
        filename: w.filename || '',
        donor: (w.donor || '').trim(),
        group: (w.group || '').trim() || 'Unassigned',
        role: w.role || 'sample',
        cellsPerWell: cells,
        qcStatus: w.qcStatus || (w.hasImage ? 'valid' : 'empty'),
        included: isIncluded(w),
        hasImage: Boolean(w.hasImage),
        rawSfu,
        bgMean,
        netSfu,
        rawSfuPerMillion,
        netSfuPerMillion,
        meanAreaUm2: w.hasImage ? m.meanAreaUm2 : null,
        meanDiameterUm: w.hasImage ? m.meanDiameterUm : null,
        meanOD: w.hasImage ? m.meanOD : null,
        totalIOD: w.hasImage ? m.totalIOD : null,
        coveragePct: w.hasImage ? m.coveragePct : null,
        isTNTC: Boolean(w.hasImage && m.isTNTC),
        notes: w.notes || '',
      };
    });

    // 3. Aggregate by (donor, group)
    const groupMap = new Map();
    for (const wr of wellResults) {
      if (!wr.hasImage || wr.role === 'blank') continue;
      const key = `${wr.donor}|||${wr.group}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          key,
          donor: wr.donor,
          group: wr.group,
          role: wr.role,
          wells: [],
        });
      }
      groupMap.get(key).wells.push(wr);
    }

    const groupStats = [];
    for (const entry of groupMap.values()) {
      const includedWells = entry.wells.filter((w) => w.included);
      const excludedCount = entry.wells.length - includedWells.length;
      const tntcCount = includedWells.filter((w) => w.isTNTC).length;

      const rawVals = includedWells.map((w) => w.rawSfu);
      const netVals = includedWells.map((w) => w.netSfu);
      const netPerM = includedWells.map((w) => w.netSfuPerMillion);
      const rawPerM = includedWells.map((w) => w.rawSfuPerMillion);
      const areaVals = includedWells.filter((w) => w.rawSfu > 0).map((w) => w.meanAreaUm2);
      const iodVals = includedWells.map((w) => w.totalIOD);

      const meanRaw = mean(rawVals);
      const sdRaw = sampleSD(rawVals);
      const cvPct = meanRaw > 0 ? (sdRaw / meanRaw) * 100 : 0;

      const bgUsed = includedWells.length ? includedWells[0].bgMean : plateNegMean;
      const meanNet = mean(netVals);
      const sdNet = sampleSD(netVals);
      const meanNetPerM = mean(netPerM);
      const sdNetPerM = sampleSD(netPerM);
      const meanRawPerM = mean(rawPerM);

      // Stimulation Index: ratio of sample mean to matched negative control mean (floor denominator at 1 to avoid Inf)
      const si = bgUsed > 0 ? meanRaw / bgUsed : meanRaw > 0 ? meanRaw : 0;

      let responseCall = '—';
      if (entry.role === 'negative') {
        responseCall = 'Neg Ctrl';
      } else if (entry.role === 'positive') {
        responseCall = meanRaw >= cfg.minRawSfu && (bgUsed === 0 || si >= cfg.minStimulationIndex) ? 'Pass' : 'Low Pos';
      } else if (includedWells.length > 0) {
        const isPos =
          meanNetPerM >= cfg.minNetSfuPerMillion &&
          si >= cfg.minStimulationIndex &&
          meanRaw >= cfg.minRawSfu;
        responseCall = isPos ? 'Positive' : 'Negative';
      }

      groupStats.push({
        key: entry.key,
        donor: entry.donor,
        group: entry.group,
        role: entry.role,
        n: includedWells.length,
        nTotal: entry.wells.length,
        nExcluded: excludedCount,
        nTNTC: tntcCount,
        wellIds: includedWells.map((w) => w.wellId),
        replicateValues: rawVals,
        replicateNetPerMillion: netPerM,
        meanRaw,
        sdRaw,
        cvPct,
        medianRaw: median(rawVals),
        minRaw: rawVals.length ? Math.min(...rawVals) : 0,
        maxRaw: rawVals.length ? Math.max(...rawVals) : 0,
        bgMean: bgUsed,
        meanNet,
        sdNet,
        meanRawPerMillion: meanRawPerM,
        meanNetPerMillion: meanNetPerM,
        sdNetPerMillion: sdNetPerM,
        stimulationIndex: si,
        meanSpotAreaUm2: mean(areaVals),
        meanTotalIOD: mean(iodVals),
        responseCall,
      });
    }

    // Sort groups cleanly: Donor ascending, then role order (negative -> sample -> positive), then group name
    const roleOrder = { negative: 0, sample: 1, positive: 2, blank: 3 };
    groupStats.sort((a, b) => {
      const dCmp = a.donor.localeCompare(b.donor, undefined, { numeric: true });
      if (dCmp !== 0) return dCmp;
      const rCmp = (roleOrder[a.role] ?? 1) - (roleOrder[b.role] ?? 1);
      if (rCmp !== 0) return rCmp;
      return a.group.localeCompare(b.group, undefined, { numeric: true });
    });

    // 4. Assay-level QC summary
    const analyzedWells = wellResults.filter((w) => w.hasImage);
    const validWells = wellResults.filter((w) => w.included);
    const totalSpots = validWells.reduce((acc, w) => acc + (w.rawSfu || 0), 0);

    const posMean = posAll.length ? mean(posAll) : null;
    const posSD = posAll.length >= 2 ? sampleSD(posAll) : null;
    const negMean = negAll.length ? mean(negAll) : null;
    const negSD = negAll.length >= 2 ? sampleSD(negAll) : null;

    let zPrime = null;
    let signalToBg = null;
    if (posMean !== null && negMean !== null) {
      signalToBg = negMean > 0 ? posMean / negMean : posMean;
      if (posSD !== null && negSD !== null && Math.abs(posMean - negMean) > 1e-6) {
        zPrime = 1 - (3 * (posSD + negSD)) / Math.abs(posMean - negMean);
      }
    }

    const plateQC = {
      analyzedCount: analyzedWells.length,
      validCount: validWells.length,
      flaggedCount: analyzedWells.filter((w) => w.qcStatus === 'flagged').length,
      excludedCount: analyzedWells.filter((w) => w.qcStatus === 'excluded').length,
      tntcCount: analyzedWells.filter((w) => w.isTNTC).length,
      totalSpots,
      negControlCount: negAll.length,
      posControlCount: posAll.length,
      negControlMean: negMean,
      negControlSD: negSD,
      posControlMean: posMean,
      posControlSD: posSD,
      signalToBg,
      zPrime,
      zPrimeStatus:
        zPrime === null
          ? 'N/A'
          : zPrime >= 0.5
            ? 'Excellent'
            : zPrime >= 0.0
              ? 'Acceptable'
              : 'Marginal',
    };

    return {
      wellResults,
      groupStats,
      plateQC,
      config: cfg,
    };
  }

  const api = {
    DEFAULT_STATS_CONFIG,
    mean,
    sampleSD,
    median,
    computePlateStatistics,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.SpotSight = root.SpotSight || {};
    root.SpotSight.StatsEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
