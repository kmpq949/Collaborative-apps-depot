# SpotSight — EVOS M7000 96-Well Brightfield ELISPOT Analyzer

A **zero-install, 100% browser-based** colorimetric ELISPOT analysis application built specifically for **Thermo Fisher EVOS M7000** brightfield 96-well plate images. Runs completely locally in your browser with no Python, server, or cloud upload required — and can be shared with colleagues simply by zipping the folder or hosting on GitHub Pages.

## Key Capabilities

- **Native EVOS M7000 Image Support (Zero Dependencies)**
  - Pure-JavaScript **8-bit and 16-bit TIFF decoder** supporting Uncompressed, LZW, PackBits, and Deflate TIFFs (including automatic 12-bit/14-bit EVOS CMOS dynamic range normalization), plus PNG, JPEG, WebP, and BMP.
  - Smart EVOS M7000 filename-to-well parser (`Scan_Plate_R_p00_0_A01f00d4.TIF`, `Plate1_B12_Stitched.tif`, `Well_C04.png`, `r03c09.tif`) with an interactive fallback mapper for non-standard names.
- **Automated Colorimetric ELISPOT Quantification**
  - **Auto Circular Well ROI**: Otsu dark-wall separation + inward radial boundary fit (immune to spots inside the well) with adjustable edge inset margin to mask dark meniscus/rim shadows, plus interactive drag handles for per-well manual ROI refinement.
  - **Stain-Specific Optical Density (OD)**: Beer-Lambert colorimetric presets for **BCIP/NBT** (purple-blue), **AEC** (red-brown), **TMB** (blue-cyan), and **Grayscale**.
  - **Two-Pass ROI-Masked Illumination Correction**: Eliminates brightfield vignetting and tile shading without dark-wall edge halos.
  - **Marker-Controlled Watershed Splitting**: Splits touching/confluent spots while protecting thin dust fibers/scratches from being fragmented (so the circularity filter cleanly rejects them).
  - **Physical Calibration**: Computes SFU count, spot area ($\mu\text{m}^2$), equivalent diameter ($\mu\text{m}$), mean/peak OD, Integrated Optical Density (IOD / activity), confluence %, and automatic TNTC flagging.
- **Interactive QC Inspector**
  - Inspect all 96 wells via **Heatmap**, **Circular Micrograph Thumbnails with Spot Overlays**, or **Group Colors** (arrow keys navigate A01–H12).
  - Live parameter tuning on the active well before batch-applying across the plate.
  - Interactive **+ Add Spot**, **− Remove Spot**, Undo, Zoom/Pan, Contrast Enhance, Signal Delta-OD view, QC flags (`Valid`, `Flagged`, `Excluded`), and per-well notes.
- **Plate Map Designer & Immunology Statistics**
  - Click-and-drag 96-well layout editor with Donor/Subject ID, Condition/Antigen Group, Role (`Sample`, `Negative Control`, `Positive Control`, `Blank`), Cells Plated/Well, quick templates, and Plate Map CSV import/export.
  - Donor-matched (or plate-wide) **negative-control subtraction**, **Net SFU per $10^6$ cells** normalization, replicate Mean/SD/%CV, **Stimulation Index (SI)**, customizable positivity call criteria, and assay **Z'-factor** QC.
  - Publication-ready SVG **Replicate Bar + Individual Dot Plots** and **Spot Size Distribution Histograms**.
- **Complete Offline Exports**
  - Multi-sheet **Excel Workbook (`.xlsx`)** (`Summary_Stats`, `Well_Results`, `Plate_Matrix_96`, `Analysis_Params`) generated purely in-browser.
  - **CSV Exports** (Group Stats, Well Summary, and Individual Spot-Level data).
  - **Printable / PDF Lab Report** with 96-well overlay montage, charts, tables, and GLP parameter audit trail.
  - **Shareable Session JSON** to save/reload plate maps, parameters, manual edits, and QC notes.

## Quick Start

### Option 1: Open Directly Locally (No Server Needed)
1. Download or clone this folder (`elispot-analyzer/`).
2. Double-click [`index.html`](./index.html) to open it in Chrome, Edge, Firefox, or Safari.
3. Click **Load Demo Plate** to explore a realistic 96-well BCIP/NBT PBMC ELISPOT dataset immediately, or drag and drop your EVOS M7000 well images anywhere onto the page.

### Option 2: Share with Colleagues (GitHub Pages)
- **Live Browser Link**: Open directly at `https://kmpq949.github.io/Collaborative-apps-depot/elispot-analyzer/` — every image stays 100% local in each user's browser and is never transmitted over the network.
- **Local HTTP Server** (optional):
  ```bash
  cd elispot-analyzer
  python3 -m http.server 8080
  ```

### Option 3: Publish as a Domino Data Lab App
- Create a **Git-based** Domino project pointing to `https://github.com/kmpq949/Collaborative-apps-depot.git` (uses root [`app.sh`](../app.sh)) or upload `elispot-analyzer/` to a **DFS** project (uses [`elispot-analyzer/app.sh`](./app.sh)).
- Go to **Publish → App** using any standard Domino Python environment and the smallest CPU hardware tier (`app.sh` serves static files on `0.0.0.0:8888`).

## EVOS M7000 Recommended Export Settings
- **Imaging Mode**: Transmitted Brightfield (Color camera or RGB brightfield channel)
- **Well Capture**: Stitched single image per well (`.TIF`, `.PNG`, or `.JPG`)
- **Filename**: Keep default EVOS well identifiers (`A01`–`H12`) anywhere in the filename for automatic 96-well placement.

## Running Automated Tests

Requires Node.js 20+ (zero external npm packages):

```bash
cd elispot-analyzer
npm test
```

Tests verify:
- 8-bit RGB, 12-bit-in-16-bit EVOS grayscale, Big-Endian, PackBits, Deflate, and LZW TIFF decoding
- EVOS M7000 & generic 96-well filename mapping
- Auto circular ROI accuracy, multi-stain spot counting accuracy, watershed splitting of confluent spots, and dust fiber rejection
- Donor-matched negative control subtraction, SFU/$10^6$ normalization, QC exclusion, and Z'-factor
- Valid ZIP CRC-32 & OpenXML `.xlsx` workbook generation and CSV escaping
