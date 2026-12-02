# OncoLab Studio — Browser Research Suite (`v1.0.0`)

> **Research Use Only (RUO)**. 100% client-side in vitro oncology analysis workbench with zero external runtime CDN dependencies. All calculations execute locally in browser memory — no laboratory data ever leaves your computer.

- **Live Browser App (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/oncolab-studio/
- **Shared Lab Apps Hub**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Full Python + React Workstation Edition (All 19 Modules, DuckDB, 5D Microscopy, Organoids, ELISpot, Word `.docx` Reports)**: https://github.com/kmpq949/oncolab-studio

## Included Browser Modules

1. **Universal Pharmacology Analyzer**: Nelder-Mead 4PL dose-response fitting (`Rel IC50`, `Abs IC50`, `Hill`, `R²`, `Emax`, `AUC`, T0-gated `GR50`/`GRmax`), Plate QC (`Z'`, `S/B`, vehicle `%CV`), CSV/TSV import, interactive SVG plots, and CSV/Excel/SVG export.
2. **Drug Combination & Synergy Analyzer**: 6×6 checkerboard **Bliss Independence**, **HSA**, and bisection-solved **Loewe Additivity** excess landscapes with diverging heatmaps and CSV export.
3. **Smart Plate Designer**: 96-well and 384-well serial dilution & control generator with live DMSO solvent safety checks and Echo Acoustic 2.5 nL picklist CSV export.
4. **Laboratory Calculator**: Molarity & mass, `C1V1` serial dilutions, and cell doubling time (`Td` & growth rate `k`).
5. **Experimental Planner**: Biological-replicate statistical power curve & required `n` per group calculator.
6. **Antibody Panel Designer**: 4-laser (405/488/561/638 nm) emission spectra overlay and pairwise spectral spillover matrix detecting channel collisions.
7. **Flow Cytometry Spillover Unmixing & Western Blot PROTAC `DC50`**: Exact linear 2×2 matrix spillover inversion and loading-normalized PROTAC `DC50`/`Dmax` densitometry.

## Usage

- **Offline Lab Workstation**: Download and double-click `index.html` (no Python, Node, or internet required).
- **Domino Data Lab**: Sync/Restart the shared `Collaborative-apps-depot` App, or set `APP_SUBDIR=oncolab-studio` to deploy standalone via `app.sh`.
- **Run Automated Tests**: `npm test` (requires Node 20+).
