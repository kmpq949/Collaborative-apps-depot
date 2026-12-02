# SeneQuant — 96-Well & 384-Well Brightfield Single-Cell SA-β-Gal Analyzer

**SeneQuant** is a zero-install, 100% client-side browser tool for automated single-cell detection in brightfield / phase-contrast microscopy and quantitative measurement of blue **Senescence-associated β-Galactosidase (SA-β-gal / X-gal)** staining in **96-well (8 × 12)** and **384-well (16 × 24)** plate formats.

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/senescence-betagal-analyzer/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Privacy by Design**: All image decoding, segmentation, quantification, and export run 100% locally in your browser — no microscopy images or assay data ever leave your workstation.

## Scientific Capabilities

1. **White-Balanced Beer–Lambert X-gal Chromogen Unmixing**:
   - Estimates illumination white balance automatically (eliminating cool cyan or warm tungsten brightfield lamp casts) with optional tile-based flat-field shading correction for 96/384-well meniscus vignetting.
   - Projects per-pixel optical density `(OD_R, OD_G, OD_B)` onto the **5,5'-dibromo-4,4'-dichloro-indigo (X-gal)** spectral basis orthogonalized against achromatic brightfield attenuation `[1, 1, 1]/√3`:
     - Purely achromatic gray/unstained cells and shadows produce `XgalOD = 0.000`.
     - Blue X-gal precipitate scales linearly with chromogen concentration.
2. **Brightfield + Phase-Contrast Single-Cell Segmentation**:
   - Detects **both unstained (SA-β-gal−) and blue-stained (SA-β-gal+) single cells** by combining multi-scale local phase-contrast interior darkness, texture-gated brightfield optical density, phase-halo boundary suppression, Chamfer Distance Transform, and min-heap Marker-Controlled Watershed splitting.
   - Measures single-cell **Mean / Median / Perinuclear P90 / Max / Integrated X-gal OD**, **% Cell Area Blue-Stained**, **Cell Area (px² or µm²)**, **Equivalent Diameter**, **Circularity**, and **4-tier Histochemical Grading** (`Neg −`, `Weak +`, `Mod ++`, `Strong +++`), plus well-level **% SA-β-Gal+**, **H-Score (0–300)**, and **Senescent Hypertrophy Ratio** (`Pos Area / Neg Area`).
3. **96-Well & 384-Well Plate Workflow & HTS Statistics**:
   - Auto-maps filenames from single wells (`C2.jpg → C02`, `P24.tif → P24`), EVOS M7000 (`..._A01f00d4.tif`), ImageXpress, Operetta (`r03c14f02...`), and multi-FOV captures; automatically switches to 384-well layout when rows `I–P` or columns `13–24` are detected.
   - Interactive **Plate Heatmap & Drag-Select Plate Map Designer** for conditions, controls (`Neg Ctrl` / `Pos Ctrl`), doses, and replicate QC exclusions.
   - **HTS Plate QC** (`Z′-factor`, `S/B`, `SSMD`), **Two-Sample Welch's t-test**, and **4PL Dose-Response Fitting** (`EC50` senescence induction or `IC50` senolytic clearance).
4. **Offline Exports**:
   - 4-sheet Excel `.xlsx` (`Plate_Heatmap_Matrix`, `Well_Summary`, `Group_Stats_QC`, `Single_Cell_Data`), Well CSV, All Single Cells CSV, Annotated Overlay PNG, Session `.json` save/restore, and Print / PDF report.

## Running Offline or on Domino Data Lab

- **Offline Lab Workstation**: Download the repository and double-click `senescence-betagal-analyzer/index.html` directly (works over `file://` with zero internet or Python/Node requirements).
- **Domino Data Lab**:
  - From the shared Hub App, click **Sync** / **Restart** — SeneQuant automatically appears on the Lab Apps Hub.
  - For a standalone Domino App pointing directly to SeneQuant, set environment variable `APP_SUBDIR=senescence-betagal-analyzer` with root `app.sh`, or run `senescence-betagal-analyzer/app.sh`.

## Development & Tests

```bash
cd senescence-betagal-analyzer
for f in js/*.js; do node --check "$f"; done
bash -n app.sh
npm test
```
