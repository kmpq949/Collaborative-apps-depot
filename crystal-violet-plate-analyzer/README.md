# CrystalPlate — 6-Well & 12-Well Crystal Violet Plate Analyzer

Zero-install, 100% client-side browser tool for segmenting and quantifying **Crystal Violet** stained **6-well** (`2 × 3`) and **12-well** (`3 × 4`) plates (clonogenic colony formation assays, cytotoxicity / cell survival screens, drug dose–response assays, and adhesion/biofilm stains).

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/crystal-violet-plate-analyzer/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Privacy by Design**: All image decoding, well localization, optical unmixing, colony segmentation, and exports execute strictly in local browser memory — no plate images are ever uploaded.

## Key Scientific Features

1. **Automatic 6-Well & 12-Well Plate Localization**:
   - Coarse-to-fine circular radial-gradient rim correlation detects plate center, well pitch, well radius, and slight tilt directly from flatbed scans or overhead camera photos (`PNG`, `JPG`, `WebP`, and `8/16-bit TIFF`).
   - Built-in ANSI/SLAS physical well diameters (`34.8 mm` for 6-well, `22.1 mm` for 12-well) automatically compute `mm/pixel` calibration for physical colony areas (`mm²`) and diameters (`mm`).
   - Interactive canvas controls let you drag the whole plate grid, scale/tilt, or fine-tune individual wells (`Move Well` mode) to handle camera perspective warp.
   - Adjustable **Inner Well Margin Exclusion (%)** excludes plastic well-wall shadows and meniscus reflections.
2. **Beer–Lambert Crystal Violet Optical Extraction**:
   - **Crystal Violet Spectral OD (590 nm, Shadow-Rejected)**: Linear Beer–Lambert projection tuned to crystal violet's 590 nm green absorption peak while rejecting neutral gray rim shadows by >55%.
   - Also supports **Green Channel OD (590 nm)**, **Grayscale OD** (monochrome ChemiDoc / GelDoc TIFFs), and **Inverted / Darkfield**.
   - **Adaptive Hybrid (Confluent-Safe) Background Normalization**: Adapts to uneven illumination per well while automatically protecting heavily confluent (>85% covered) dark violet wells from self-normalizing to zero.
3. **Dual Whole-Well Biomass & Clonogenic Colony Quantification**:
   - **ColonyArea-style Whole-Well Metrics**: `% Area Covered (Confluency)`, `Colony Intensity %`, `Mean Stained OD`, `Mean Well OD`, `Integrated OD (Total Stain Biomass)`, and Blank-subtracted / Control-normalized `Survival %`.
   - **Clonogenic Colony Metrics**: Plate-pooled Otsu, Triangle (sparse colonies), Adaptive Local, and Manual OD thresholding; morphological despeckling; optional **Distance-Transform Watershed Splitting** for touching colonies; physical `mm²` area filtering; **Plating Efficiency (PE %)** and **Surviving Fraction (SF)**.
4. **Interactive QC, Statistics & Offline Exports**:
   - **Single-Well Inspector** with zoomed well view, live Stain OD histogram + threshold marker, inline metadata editor, and click-to-exclude QC.
   - **Group Comparison Bar + Replicate Dot Charts**, **Welch's two-tailed t-test** vs Control, and **Semi-Log 4PL Hill Dose–Response Curve** with automatic **IC₅₀** & `R²` estimation.
   - Built-in synthetic **6-Well Clonogenic Demo** and **12-Well Cytotoxicity Demo**.
   - Zero-dependency offline exports: **4-sheet Excel (`.xlsx`)**, **CSV**, **Annotated Plate PNG**, **JSON Session Save/Restore**, and **Print / PDF Lab Report**.

## Running Offline (Lab Workstations)

Download or clone this repository and double-click `crystal-violet-plate-analyzer/index.html` directly in Chrome, Edge, Firefox, or Safari — no Python, Node.js, or internet connection required.

## Deploying on Domino Data Lab

- **Shared Hub App**: Sync/Restart your Domino App pointing to the repository root `app.sh` — CrystalPlate is registered automatically on the Lab Apps Hub.
- **Standalone Domino App**: Set environment variable `APP_SUBDIR=crystal-violet-plate-analyzer` (with root `app.sh`) or point directly to `crystal-violet-plate-analyzer/app.sh`.

## Development & Automated Tests

```bash
cd crystal-violet-plate-analyzer
for f in js/*.js; do node --check "$f"; done
bash -n app.sh
npm test
```
