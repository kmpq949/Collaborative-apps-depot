# Collaborative Apps Depot

A collection of zero-install browser scientific analysis tools and collaborative applications.

- **Live Lab Apps Hub (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Offline Lab Workstation**: Download the repo and double-click [`index.html`](./index.html) (or any tool's `index.html`).
- **Domino Data Lab**: Create a Git-based Domino project pointing to this repo and click **Publish → App** using root [`app.sh`](./app.sh) (serves the shared Hub by default, or set `APP_SUBDIR=<tool-folder>` in Domino Environment Variables to publish one tool directly).

## Projects

| Project | Description | Path |
| --- | --- | --- |
| **weather-reporter** | Zero-install, offline-ready browser weather app & Python CLI powered by Open-Meteo with city autocomplete, geolocation, coordinate lookup, interactive hourly chart, 3–16 day forecast, metric/imperial units, Load Demo mode, CSV/JSON/Markdown/PDF export, and Domino `app.sh`. | [`weather-reporter/`](./weather-reporter) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/weather-reporter/)) |
| **elispot-analyzer** | Zero-install pure-browser colorimetric ELISPOT analyzer for Thermo Fisher EVOS M7000 96-well brightfield images (8/16-bit TIFF decoder, auto circular well ROI, watershed spot splitting, interactive QC, SFU/10⁶ stats, Excel/CSV/PDF export, and Domino `app.sh`). | [`elispot-analyzer/`](./elispot-analyzer) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/elispot-analyzer/)) |
| **colorimetric-cell-quant** | Zero-install pure-browser whole-cell colorimetric brightfield quantifier (**ChromaQuant**) for EVOS M7000 96-well plates (Sirius Red collagen staining & chromogenic presets, background subtraction, whole-cell Mean & Integrated Intensity, interactive 96-well plate map designer, click-to-exclude QC, live standard curve with residual view, multi-sheet `.xlsx`/CSV/PDF export, and Domino `app.sh`). | [`colorimetric-cell-quant/`](./colorimetric-cell-quant) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/colorimetric-cell-quant/)) |
| **hci-single-cell-profiler** | Local Python/PySide6/DuckDB/Parquet desktop workbench (**HCI Single-Cell Profiler**) for large (>1 GB) ImageXpress IN Carta and Operetta Harmony single-cell CSV exports, separate plate-map editing & non-multiplying join validation, disk-backed QC/normalization, batched PCA/UMAP/PHATE phenotyping, 3D organoid rollups, bounded 4PL oncology pharmacology (EC50/IC50, pIC50, AUC, GI50/GR50), and Parquet/Excel/plot export. | [`hci-single-cell-profiler/`](./hci-single-cell-profiler) (Local Desktop App) |
| **nd2-deconvolution-studio** | Zero-install browser & Python/PyTorch workstation (**ND2 Deconvolution Studio / `nd2studio`**) for batch 2D/3D deconvolution (Born & Wolf, Gibson–Lanni, Confocal/SoRa PSFs; RL, RL-TV, Landweber, Automatic SNR mode) and AI restoration (Clarify out-of-focus blur removal, Anscombe VST shot-noise Denoise, Enhance, Convert, AI Segment, GA3 DAG pipelines, HTML batch reports, and JOBS acquisition-feedback coordinates) of Nikon ND2 microscopy data. | [`nd2-deconvolution-studio/`](./nd2-deconvolution-studio) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/nd2-deconvolution-studio/)) |
| **western-blot-quant** | Zero-install pure-browser Western blot analyzer (**BlotQuant**) for automatic lane & band identification (including close doublets) and background-subtracted densitometry from raw 8/16-bit TIFF, PNG, or JPG blots. Includes auto polarity detection, 4 background subtraction modes (SNIP Rolling Ball, Local Band Flanking, Valley Envelope, Manual ROI), Saturation QC, MW ladder calibration, loading-control normalization, Welch t-test stats, 1D lane profiles, multi-sheet `.xlsx`/CSV/PNG/PDF export, and Domino `app.sh`. | [`western-blot-quant/`](./western-blot-quant) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/western-blot-quant/)) |


