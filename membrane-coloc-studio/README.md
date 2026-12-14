# MembraneColoc Studio

**Zero-install, 100% client-side browser microscopy workstation** for **Cy7-guided plasma membrane segmentation** and **multi-channel fluorescence colocalization analysis**.

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/membrane-coloc-studio/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Offline Workstation Use**: Clone or download this folder and double-click [`index.html`](./index.html) directly in Chrome, Edge, Firefox, or Safari (100% `file://` compatible, zero installation, zero data uploaded).
- **Domino Data Lab**: Sync/Restart the shared Hub App, or set `APP_SUBDIR=membrane-coloc-studio` in Domino Environment Variables to publish standalone via [`app.sh`](./app.sh).

## Default 4-Channel Assay Layout

| Channel | Default Marker | Role | Auto-Detection Cue |
| --- | --- | --- | --- |
| Channel 1 | **Hoechst 33342** | Nuclei seeds & nuclear compartment | Filename (`hoechst`, `dapi`, `405`) or Blue/Cyan RGB LUT |
| Channel 2 | **POI (FITC)** | Protein of Interest (Signal A) | Filename (`fitc`, `poi`, `488`, `gfp`) or Green RGB LUT |
| Channel 3 | **CellMask (Texas Red)** | Whole-cell body & cytoplasm mask | Filename (`cellmask`, `txred`, `561`, `594`) or Red RGB LUT |
| Channel 4 | **CellBrite (Cy7)** | **Plasma membrane ground-truth reference** | Filename (`cellbrite`, `cy7`, `750`, `mem`) or Grey (`R≈G≈B`) RGB LUT |

Supports **8/16/32-bit Grayscale & RGB TIFF / OME-TIFF** (Uncompressed, **LZW with Predictor 1 & 2**, PackBits, Deflate; single-page or multi-page stacks) plus PNG/JPEG/WebP. Automatically detects and excludes corner white scale bars from segmentation and quantification.

## Cy7-Verified Membrane Segmentation Algorithm

1. **Cy7 Background Flattening & 2D Multi-Scale Hessian Ridge Filtering**: Subtracts broad uneven illumination and diffuse haze from CellBrite (Cy7), then computes the negative principal curvature (`-λ₁`) ridge response across scales to highlight true curvilinear plasma membranes while suppressing shot noise.
2. **Hoechst 33342 Nuclear Seeding**: Adaptive Otsu segmentation with hole filling and Euclidean Distance Transform (EDT) peak watershed splitting for touching nuclei.
3. **Cy7-Guided Priority-Queue Watershed**: Grows cells outward from nuclear seeds inside the CellMask whole-cell foreground against a composite barrier dominated by the **Cy7 Hessian ridge** (`w = 0.85`) plus CellMask dark valleys (`1 - normalized CellMask`, immune to bright CellMask nucleoli).
4. **Binucleated / Low-Cy7 Septum Merge**: Automatically merges adjacent watershed basins whose shared interface has negligible Cy7 ridge signal inside continuous CellMask cytoplasm, eliminating false internal membrane rings.
5. **Segment Anything for Microscopy (`SAM Closed-Loop Membrane`)**: Promptable closed-loop plasma membrane module powered by **Exact Periodic Polar Dynamic Programming** ($r(0) \equiv r(2\pi)$ across 128 angular rays). Recognizes guaranteed closed loops around individual cells even across dim/broken Cy7 arcs — supports **◎ Point** clicks, **▢ Box** drags, iterative **Shift+Click (`+ Include`)** / **Right-Click (`− Exclude`)** contour refinement, and 1-click **✦ Auto Loops** (works in both single-FOV and multi-well plate batch mode).
6. **Real-Time Cy7 Agreement QC**: Quantifies **Cy7 Membrane/Cytoplasm Enrichment (bg-sub)**, **Cy7 High-Ridge Recall (%)**, **Median Boundary-to-Cy7-Peak Offset (px / µm)**, and **Cy7 Spatial Dice**, paired with a **Membrane vs Cy7 QC** overlay, **Split Swipe** comparator, and interactive **Cross-Membrane Line Profile**.

## Quantitative Colocalization & Exports

- **Pairwise Colocalization** (any channel pair, evaluated over **Membrane ROI**, **Whole Cells**, **Cytoplasm**, **Nucleus**, and **Every Single Cell**):
  - Pearson's `r` (overall & above Costes threshold)
  - Spearman's rank correlation (`ρ`)
  - Costes' automatic thresholding (`T_A`, `T_B`) & seeded PSF-block spatial randomization `P`-value (`Z`-score)
  - Manders' split coefficients (`M1`, `M2`, `tM1`, `tM2`) & Overlap `R`
  - Li's Intensity Correlation Quotient (`ICQ`)
  - 2D Cytofluorogram density plot with Costes gates & regression line
- **Subcellular POI Partitioning**: Per-cell & FOV `% POI on Membrane`, `% Cytoplasm`, `% Nucleus`, **Membrane Localization Index (MLI)**, and `Membrane / Internalized` ratio.
- **Offline Exports**: 4-sheet single-FOV or **5-sheet Multi-Well Plate Excel (`.xlsx`)** (`Plate_Well_Summary`, `Condition_Summary`, `All_FOV_Summary`, `All_Single_Cells`, `Parameters_Provenance`), **CSV**, annotated **PNG**, shareable **Session JSON**, and **Print / PDF** scientific report.

## Multi-Well Plate Workflow (96-Well & 384-Well)

1. Click **Load Plate Folder** (or drag-and-drop all multi-well TIFFs into the dropzone at once).
2. Filenames are automatically grouped by Well & Field/Site (`..._D6_F0_T1_Z1.tif` + `_(1)`..`_(3)`, Operetta Harmony `r04c06f01...`, ImageXpress `B03_s2_w1...`, etc.), and channels are auto-assigned by RGB pseudocolor + filename cues.
3. Inspect the first FOV to verify your **Cy7 Membrane Agreement QC**, then click **Analyze All FOVs** to stream-process the entire plate locally in browser memory.
4. Assign treatment/condition labels by Well, Row, or Column, click any well on the live **96/384-Well Plate Heatmap** to inspect its microscopy view & single-cell QC, and click **Excel (.xlsx)** to export pooled well, condition, FOV, and single-cell sheets.

## Development & Automated Testing

```bash
cd membrane-coloc-studio
for f in js/*.js; do node --check "$f"; done
bash -n app.sh
npm test
```
