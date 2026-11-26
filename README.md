# Collaborative Apps Depot

A collection of zero-install browser scientific analysis tools and collaborative applications.

- **Live Lab Apps Hub (GitHub Pages)**: https://kmpq949.github.io/Collaborative-apps-depot/
- **Offline Lab Workstation**: Download the repo and double-click [`index.html`](./index.html) (or any tool's `index.html`).
- **Domino Data Lab**: Create a Git-based Domino project pointing to this repo and click **Publish → App** using root [`app.sh`](./app.sh) (serves the shared Hub by default, or set `APP_SUBDIR=<tool-folder>` in Domino Environment Variables to publish one tool directly).

## Projects

| Project | Description | Path |
| --- | --- | --- |
| **weather-reporter** | Python CLI and standalone browser weather app powered by Open-Meteo with Rich formatting, multi-day & hourly forecasts, metric/imperial units, and JSON/Markdown/text export. | [`weather-reporter/`](./weather-reporter) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/weather-reporter/web/)) |
| **elispot-analyzer** | Zero-install pure-browser colorimetric ELISPOT analyzer for Thermo Fisher EVOS M7000 96-well brightfield images (8/16-bit TIFF decoder, auto circular well ROI, watershed spot splitting, interactive QC, SFU/10⁶ stats, Excel/CSV/PDF export, and Domino `app.sh`). | [`elispot-analyzer/`](./elispot-analyzer) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/elispot-analyzer/)) |
| **colorimetric-cell-quant** | Zero-install pure-browser whole-cell colorimetric brightfield quantifier (**ChromaQuant**) for EVOS M7000 96-well plates (Sirius Red collagen staining & chromogenic presets, background subtraction, whole-cell Mean & Integrated Intensity, interactive 96-well plate map designer, click-to-exclude QC, live standard curve with residual view, multi-sheet `.xlsx`/CSV/PDF export, and Domino `app.sh`). | [`colorimetric-cell-quant/`](./colorimetric-cell-quant) ([Live App](https://kmpq949.github.io/Collaborative-apps-depot/colorimetric-cell-quant/)) |
