# BlotQuant — Western Blot Auto-Band Identification & Densitometry

Zero-install, 100% client-side browser tool for automatically identifying Western blot lanes and protein bands and performing publication-grade, background-subtracted densitometry quantification directly from raw blot images.

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/western-blot-quant/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Privacy by Design**: All raw images (8-bit/16-bit TIFF, PNG, JPG, WebP) are processed strictly in local browser memory — nothing is ever uploaded.

## Key Scientific Capabilities

1. **Raw Intensity Integrity & 16-bit TIFF Support**
   - Built-in pure-JavaScript 8-bit and 16-bit TIFF decoder (Uncompressed, LZW, PackBits, Deflate, horizontal predictor) that preserves unmodified native raw pixel intensities (`Float64Array`, 0–65,535 for 16-bit) for linear densitometry.
   - Display controls (Contrast, Gamma, Inverted, Fire Thermal, Viridis, Saturation QC highlight) alter visual rendering only — never raw measurement pixels.
   - Automatic polarity detection (`Dark on Light` for ChemiDoc ECL / X-ray film / colorimetric vs `Bright on Dark` for LI-COR IRDye / raw fluorescence) plus multi-channel RGB extraction (Luminance, Red 700nm, Green 800nm, Blue).

2. **Automatic Lane & Band Detection with Manual Refinement**
   - Background-free horizontal projection automatically identifies lanes and interpolates missing blank/knockout lanes.
   - Adaptive noise-floor (Donoho first-difference MAD) + topographic prominence + saddle-valley splitting detects protein bands and resolves closely spaced doublets (e.g., p-ERK1/2 p44/p42).
   - Cross-lane row clustering aligns corresponding target bands across lanes even with slight gel smiling.
   - Full direct manipulation on the canvas: drag band top/bottom handles, drag lane edges, `+ Add Band`, `Crop ROI`, `Bg ROI`, `Match All Lanes` for zero-signal knockout lanes, and `Auto-Straighten` fine deskew.

3. **Four Gold-Standard Background Subtraction Methods**
   - **Rolling Ball (1D Morphological Opening)** — scale-invariant across 8-bit and 16-bit images; tracks curved uneven membrane illumination (ImageJ / Bio-Rad Image Lab workflow).
   - **Local Band Flanking (Top/Bottom Perimeter)** — LI-COR Image Studio standard; computes median background in strips above and below each band (automatically skipping neighboring bands) and interpolates linearly.
   - **Valley Envelope (Rubber-Band)** — lower convex hull baseline connecting profile valleys beneath peaks.
   - **Manual Blank-Membrane ROI** — median intensity inside a user-placed background rectangle.
   - Supports both **Linear Background-Subtracted Volume** (standard for digital CCD/CMOS/Fluorescence imagers) and **Optical Density $\log_{10}(I_{\text{bg}}/I)$** (for X-ray film).

4. **Normalization, MW Calibration, QC & Exports**
   - Housekeeping / Loading Control Row normalization, Stain-Free Total Lane Signal normalization, Fold Change vs Control Group or Reference Lane, and **Welch's two-sample t-test** ($p$-values + significance stars).
   - Automatic **Saturation QC** flags bands containing detector-clipped pixels.
   - Optional **MW Ladder Calibration** ($\log_{10}(\text{MW})$ vs $R_f$ regression with Bio-Rad, Thermo, Invitrogen, NEB presets).
   - Offline exports: 4-sheet **Excel (`.xlsx`)**, **CSV**, **Annotated Blot PNG**, **Quantification Chart PNG**, **Printable PDF Report**, and portable **`.json` Session Save/Restore**.

## Running Offline or in Domino Data Lab

- **Offline Lab Workstation**: Download the repository and double-click `western-blot-quant/index.html` directly in Chrome, Edge, Firefox, or Safari (works over `file://` with zero build step or internet access).
- **Domino Data Lab**:
  - **Shared Lab Apps Hub**: Sync/Restart the root Domino App (`app.sh`) — BlotQuant appears automatically on the Hub.
  - **Standalone Single-Tool App**: Set `APP_SUBDIR=western-blot-quant` in Domino Environment Variables (using root `app.sh`), or point Domino directly to `western-blot-quant/app.sh`.

## Development & Automated Tests

```bash
cd western-blot-quant
for f in js/*.js; do node --check "$f"; done
npm test
```
