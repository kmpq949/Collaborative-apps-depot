# ChromaQuant — EVOS M7000 96-Well Whole-Cell Colorimetric Quantifier

Zero-install, 100% client-side browser application for **background-subtracted whole-cell signal quantification** from colorimetric brightfield 96-well plate imaging on the **Thermo Fisher EVOS M7000** (optimized for **Picrosirius Red collagen staining**, with built-in presets for Oil Red O, Crystal Violet / SRB, Alizarin Red S, Alcian Blue, and grayscale brightfield OD).

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/colorimetric-cell-quant/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Privacy by Design**: All image decoding, background subtraction, standard curve fitting, and Excel/CSV/PDF exports run strictly in local browser memory — zero lab data is ever uploaded.

## Key Capabilities

1. **EVOS M7000 Brightfield Image Ingestion**
   - Pure-JS **8-bit and 16-bit TIFF decoder** (uncompressed, LZW, Deflate/Zlib, PackBits, Predictor=2) plus native PNG/JPEG/WebP/BMP support.
   - Automatic EVOS M7000 filename mapping (`Scan_Plate_p00_0_A01f00d4.TIF`, `B12_Stitched.tif`, `r01c02.png`) with automatic **multi-field averaging** when multiple FOVs (`f00`, `f01`, …) are captured per well.
2. **Background-Subtracted Whole-Cell Quantification**
   - **Local Brightfield Shading Surface ($I_0(x,y)$)** using a smoothed 6×6 high-percentile background grid (protected against confluent staining drop-off) plus optional plate **Blank-well subtraction**.
   - **Beer-Lambert Optical Density (OD)** or **Linear AU (0–255)** scale with **Sirius Red color deconvolution** to isolate crimson collagen staining while suppressing neutral gray bubbles and well-rim shadows.
   - Computes **Whole-Cell Mean Intensity**, **Whole-Cell Integrated Intensity (IntDen)**, **Normalized Integrated Intensity**, **Stained Cell Area (%) & px**, and automated optical QC flags.
3. **Interactive QC & Live Standard Curve with Residual View**
   - **Interactive 96-Well Plate Map Designer** with click-and-drag rectangular selection, row/column selection, built-in **Serial Dilution Generator**, quick templates, and CSV import/export.
   - **Click-to-Exclude Bad Replicates** directly on the 96-well plate (Shift+Click / right-click), directly on the **Standard Curve plot**, directly on the **Residual View**, or in the **Standard & Sample Replicate QC tables**.
   - **Live Standard Curve** (4PL Levenberg-Marquardt, Linear OLS, Quadratic, Log-Linear; Log₁₀/Linear X-axis) paired with a synchronized **Residual View** (Raw Residuals ±2·RMSE or % Bias ±15% QC band), back-calculation % Recovery (80–120% spec), Assay $Z'$-factor, % Inhibition, and Welch's $t$-test.
4. **Offline Exports & Realistic Sirius Red Demo**
   - **5-Sheet Excel Workbook (`.xlsx`)**: `Summary & Curve Fit`, `Well Data (96-Well)`, `Standard Curve`, `Group Statistics`, and `Plate Matrices` (zero-dependency pure-JS OOXML).
   - **CSV** (well-level, group summary, and plate map), **Printable / Save-as-PDF Laboratory Report**, and shareable **`.json` Session Save/Restore**.
   - One-click **Load Sirius Red Demo** generating a realistic 96-well LX-2 hepatic stellate cell collagen fibrosis plate with intentional QC outliers (`C02` air bubble/dye pool, `E06` pipette scratch, `B11` precipitate) plus a downloadable sample EVOS `.tif`.

## Offline Lab Workstation Usage (No Installation)

1. Download or clone `kmpq949/Collaborative-apps-depot`.
2. Double-click `colorimetric-cell-quant/index.html` directly from disk (`file://`) in Chrome, Edge, Firefox, or Safari.
3. No Python, Node.js, internet access, or CDN dependencies are required.

## Domino Data Lab Deployment

- **Shared Lab Apps Hub (Recommended)**: Sync/Restart your Domino App configured with root `app.sh` — ChromaQuant appears automatically on the Lab Apps Hub.
- **Standalone Single-Tool App**: Set `APP_SUBDIR=colorimetric-cell-quant` in Domino Environment Variables (with root `app.sh`), or point Domino directly to `colorimetric-cell-quant/app.sh`.

## Running Automated Unit Tests

```bash
cd colorimetric-cell-quant
npm test
```
