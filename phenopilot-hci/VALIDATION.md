# Validation & Limitations

This document reports **only what has actually been measured** in automated tests and benchmarks, and explicitly states what has not yet been validated on real wet-lab plates.

## 1. Synthetic 60-Well γH2AX DNA Damage Screen (16-bit TIFF, Harmony Naming)

Executed end-to-end by `npm test` (`tests/engine.test.mjs`) with zero user-supplied segmentation parameters. The plate includes optical vignetting, a planted selective active compound (`PP-104`, EC50 = 0.25 µM), a planted inactive control (`PP-208`), a planted cytotoxic confounder (`Stauro-X`, causing severe cell loss and nuclear condensation at ≥1 µM), and one deliberately defocused well (`F06`).

| Metric | Planted / Expected | Recovered by PhenoPilot HCI |
| --- | --- | --- |
| Assay Z&prime; | High separation | **0.904** (SSMD 37.22, S/B 10.65) |
| Foci / cell correlation vs. ground truth | — | **r = 0.9999** |
| Max well cell-count error | Low | **7.14%** |
| Active compound (`PP-104`) EC50 | 0.25 µM | **0.239 µM** (95% CI 0.224–0.249 µM, R&sup2; = 0.9988) |
| Inactive compound (`PP-208`) | No curve fit | **Refused** (`ok: false`) |
| Cytotoxic confounder (`Stauro-X`) | Flagged as toxic confounder | **3 wells flagged** |
| Out-of-focus well (`F06`) | Auto-excluded | **Excluded** by robust MAD focus QC |
| Locked Recipe JSON round-trip | Exact reproducibility | **Identical** cell counts across all wells |
| Privacy digest check | No local paths leaked | **Verified** (`Demo_DDR_Plate` stripped) |

*Caveat:* Synthetic cells are cleaner than real biological tissue or tightly overlapping cancer cell lines. These numbers prove algorithmic correctness, end-to-end pipeline wiring, and statistical calibration—not guaranteed real-plate accuracy.

## 2. Additional Multi-Assay End-to-End Tests

- **NF-κB p65 Translocation (24 wells, ImageXpress `w1/w2/w3`):** Correctly identified `w2|ncRatio` as primary readout and fitted a valid 4PL dose-response curve (`ok: true`).
- **ADC Trafficking & LAMP1 Colocalization (16 wells, Yokogawa `C01/C02/C03`):** Correctly parsed vendor channel names and computed cross-channel Pearson `r` and Manders `M1` colocalization readouts.
- **16-bit TIFF Round-Trip:** Exact pixel-by-pixel fidelity preserved.
- **Companion Bridge Security (`tests/test_bridge.py`):** 6/6 tests pass (path traversal defense, allowlist enforcement for roots & S3, extension filtering, read-only access).

## 3. Known Limitations & Not Yet Validated

- **Classical Segmentation Only:** Dense overlapping nuclei, irregular mesenchymal cytoplasms, or 3D organoids/spheroids may merge or under-segment compared to trained deep learning models (Cellpose, StarDist). Always inspect segmentation outlines on a representative field before acting on hits.
- **2D Maximum Intensity Projection (MIP):** Multi-plane Z-stacks are projected to 2D rather than segmented volumetrically in 3D.
- **Not Yet Benchmarked on Real Multi-Instrument Plates:** Filename parsers follow published vendor conventions (Harmony, ImageXpress, CellInsight, Yokogawa, EVOS, IN Cell) and pass unit tests, but have not yet been run against real archived customer plates from each vendor.
- **No OME-Zarr Streaming Yet:** OME-Zarr directories display a clear message requesting TIFF/OME-TIFF export or folder intake.
- **Single-Plate Inference:** Always confirm nominated hits on an independent biological replicate plate (export the **Recipe JSON** to lock identical segmentation parameters across replicates).
