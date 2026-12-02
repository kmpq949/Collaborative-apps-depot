# OncoLab Studio — Cell Cycle & Apoptosis Profiler (Browser Edition)

> **Research Use Only (RUO)** — Zero-install, 100% client-side browser application for oncology high-content fluorescence microscopy analysis from Revvity/PerkinElmer Operetta & Operetta CLS Harmony exports.

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/oncolab-cell-cycle-profiler/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Offline Lab Workstation**: Download the repository and double-click `oncolab-cell-cycle-profiler/index.html` (zero server, zero CDN, `file://` compatible).
- **Domino Data Lab**: Sync/Restart the shared Lab Apps Hub App, or set `APP_SUBDIR=oncolab-cell-cycle-profiler` in Domino Environment Variables to publish as a standalone App via `app.sh`.

## Core Capabilities

1. **Native Harmony TXT / TSV / CSV Import**: Auto-detects metadata preambles, `[Data]` / `[Object Results]` markers, delimiters, 96-well vs 384-well coordinates, duplicates, and malformed numeric tokens without silently dropping rows.
2. **DNA-Content Guardrails**: Strictly prefers integrated nuclear DAPI/Hoechst sum; refuses multiplying mean DAPI by µm² nuclear area without pixel calibration; explicitly warns if mean DAPI fallback or 3D MIP projection is enabled.
3. **Interactive 96/384-Well Plate Map Designer**: Click, Shift-rectangle, Ctrl-multi, and row/column selection with reference control presets (Vehicle/DMSO, Palbociclib, RO-3306, Nocodazole, Staurosporine, EdU-Negative, Excluded) plus CSV import/export.
4. **Non-Destructive Single-Cell QC & Reference DNA Calibration**: Preserves every record with QC flags (never blindly discarding sub-G1 or >4C); fits Scott-KDE + constrained 3-component GMM strictly on Vehicle/DMSO or Untreated reference wells (G1 = 1.0).
5. **6-Method Thresholding & Biologically Constrained Classification**: Otsu, 2-component GMM, negative-control percentile, robust MAD, supervised control midpoint, and manual thresholds under consistent `arcsinh` / `log10` / `linear` transforms. Assigns cell-cycle phase (`G0/G1`, `S` / approx. `Early/Mid/Late S`, `G2`, `M`, `Sub-G1`, `Polyploid`, `Intermediate_DNA_EdU_Neg`, `Marker_Conflict`, `Ambiguous`, `QC_Failed`) independently of Apoptosis (`CC3+`).
6. **Plate Heatmap, Well Inspector & Explicit Denominators**: Interactive 96/384-well heatmap and stacked phase bar view with selectable denominators (`qc_passed`, `all_detected`, `non_apoptotic`, `classifiable`) and vector SVG figure export.
7. **Replicate-Aware 4PL/3PL Pharmacology**: Well-level dose-response fitting with relative EC50/IC50, approximate 95% CIs, absolute-threshold guardrail, Hill slope, Emax, R², RMSE, and true T0-gated `GI50` & Hafner `GR50`/`GRmax` (never computed from DMSO alone).
8. **3D Organoid / PDO Spatial Profiler**: Per-organoid heterogeneity, Core-vs-Periphery proliferation & apoptosis gradients, and Z-depth fluorescence attenuation diagnostics.
9. **Offline Exports**: 5-sheet zero-dependency `.xlsx` Excel workbook, Well & Single-Cell CSV, GraphPad Prism CSV, vector SVG, shareable `.json` session save/restore, and printable PDF report.

## Running Automated Tests

```bash
cd oncolab-cell-cycle-profiler
npm test
```
