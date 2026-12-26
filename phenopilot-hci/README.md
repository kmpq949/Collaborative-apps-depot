# PhenoPilot HCI v5.0

**Autonomous conventional-to-advanced microscopy & core-facility discovery platform** — zero-install browser workbench + matching workstation command-line engine (`phenopilot`). Point it at any plate folder or OME-Zarr (NGFF v0.4) store and ask a single- or multi-part scientific question in plain English.

**Live app:** https://kmpq949.github.io/Collaborative-apps-depot/phenopilot-hci/  
**Lab Apps Hub:** https://kmpq949.github.io/Collaborative-apps-depot/

Images stay strictly on your computer in both the browser and workstation versions. *Research Use Only.*

---

## Six Architectural Pillars in v5.0

1. **Universal Microscopy & Optical Restoration**
   - Native **TIFF / OME-TIFF / PNG / JPEG** and pure-JS **OME-Zarr (NGFF v0.4)** multiscale pyramid reader (`.zattrs`, `.zarray`, uncompressed/zlib/gzip chunks, `omero` channel names, `pixelSize`/`zStep`).
   - Optional local companion `bridge.py` endpoints `/api/convert` (`.nd2`/`.czi`/`.lif` plane decoding via `bioio`/`nd2`) and `/api/segment` (GPU Cellpose/StarDist inference) when installed locally.
   - Sub-pixel chromatic/multi-cycle registration, **phase-correlation multi-tile stitching with cosine feathering**, automatic cross-channel bleed-through estimation & Gauss–Jordan inverse NNLS **spectral unmixing**, low-photon **Anscombe/bilateral denoising**, and **2D/3D anisotropic Richardson–Lucy deconvolution** (raw intensities preserved unless opted in).
2. **Interactive Multi-Class AI Studio & Single-Cell Lasso Gating**
   - **Multi-Channel, Multi-Class Pixel Random Forest**: Paint up to 4 classes (Background, Foreground/Nucleus, Membrane/Body, Puncta/Debris) across all fluorophores simultaneously (`OOB` accuracy reported) and propagate across the entire plate.
   - **Object-Level Phenotype Classifier (CellProfiler Analyst Parity)**: Click example cells (`Healthy`, `Mitotic`, `Apoptotic`) directly on the microscopy viewer to train a single-cell Random Forest that registers live `% <Class>` plate heatmaps with robust-z & BH-FDR.
   - **Single-Cell Phenotypic Embedding & Interactive Lasso Gate**: Drag a box over any cellular subpopulation on the single-cell 2D embedding (Tab 4) and jump straight to the microscopy viewer with those exact cells circled in gold.
   - **SAM-Style Promptable Geodesic Click Segmentation** + **Active Learning From Clicked Corrections** + 12-config self-tuning morphological tournament.
3. **16 Built-In Biological & Advanced Microscopy Assay Domains + 3D/4D Viewer**
   - **Interactive 3D Z-Slice Scrubber, Depth Color-Coded MIP & Orthogonal XZ/YZ Cross-Sections** + **True 3D Anisotropic EDT Nuclear Watershed** + 3D volumetric sphericity, equatorial lumen fraction, and radial drug penetration depth ($z_{1/2}$).
   - **Interactive 4D Time-Lapse Playback (`Play 4D`) & Lineage Track Tails** (LAP linking with 1-frame gap closing, divisions, deaths, speed & persistence).
   - **Brightfield Scratch / Wound-Healing & Label-Free Confluency** (IncuCyte parity: % wound closure, gap width, migration velocity $\mu\text{m}$/frame) + brightfield organoid growth.
   - **Sensitized FRET Efficiency ($E_{\text{app}}$), Ratiometric Biosensors & FLIM Phasor Transform $(g, s, \tau_\phi, \tau_m)$**.
   - **Exact Object-to-Boundary Contour Distances & Organelle Contact Fraction**, dim CellBrite closed-loop plasma membrane tracing, mitochondrial networks & mitophagy, ADC uptake kinetics ($t_{1/2}$), neurite outgrowth & Sholl branching + synaptic puncta, multiplexed spatial biology (Ripley's $L(r)-r$, immune→tumor infiltration), super-resolution **FRC resolution QC** & **DBSCAN nanoclusters**, **FRAP recovery** & **Ca²⁺ spikes**, 4-phase EdU/pH3 cell cycle, single-cell responders, Cell Painting MoA, and **Bliss / HSA / Loewe CI / ZIP synergy**.
4. **Campaign-Scale Pharmacology, Spatial Bias Correction & Hypothesis Engine**
   - **Tukey Median-Polish B-Score (`B-Score Fix`)**: 10-iteration row/column striping removal + MAD normalization directly on the plate heatmap.
   - **Oncology Growth-Rate Metrics ($GR_{50}$ / $GR_{\max}$)**: Hafner et al. division-rate-independent cytostatic vs. cytotoxic classification from user $T_0$ baseline count.
   - **Broad Institute Grit Reproducibility Score & Mahalanobis Distance** vs. negative controls.
   - **Natural-Language Hypothesis Engine**: Ask `Compare area in solidity > 0.88 vs solidity <= 0.88` or `Filter non-edge wells with viability > 80%` to run live zero-`eval` AST subsetting, Welch $t$-test/$p$-value, and inline comparison SVG charts.
   - **Multi-Plate Campaign Aggregator**: Pool 2+ saved `phenopilot-recipe.json` plates for cross-plate $Z'$ drift charts and biological-replicate geometric mean $\text{EC}_{50}$ & $\text{pEC}_{50} \pm \text{SD}$.
5. **Closed-Loop Agentic Autonomy**
   - **Self-Critique A/B Experimentation**, **Sandboxed Custom Metric Formula Studio** (zero-`eval` AST), **Persistent Lab Assay Skill Memory**, and **Autonomous Experimental Design Advisor**.
6. **Publication Figures, Ground-Truth Benchmarking & Enterprise Exports**
   - **Locked-LUT Side-by-Side Publication Figure Builder**: Identical raw min/max channel bounds across two wells + calibrated $\mu\text{m}$ scale bar + PNG download.
   - **Ground-Truth Mask Benchmarking**: Upload manual label TIFF/PNG masks to compute Precision, Recall, Object **F1**, **Mean IoU (SQ)**, Pixel Dice, and **Panoptic Quality ($\text{PQ} = \text{SQ} \times \text{F1}$)**.
   - **Side-by-Side Vendor Concordance** (Lin's CCC & Bland–Altman), **SHA-256 FAIR Provenance**, and **Spotfire / Benchling CSV**, **Scanpy AnnData JSON**, **GraphPad Prism (`.pzfx`)**, 6-sheet **Excel (`.xlsx`)**, Wells/Cells CSV, Recipe JSON, and Mulberry/Gold **Executive HTML/PDF Reports**.

---

## Workstation Command-Line Engine (`bin/phenopilot.mjs`)

```bash
# TIFF / OME-TIFF / PNG / JPEG / OME-Zarr (.zarr) plate folder + v5.0 analytics & exports
node bin/phenopilot.mjs ./Plate07/Images \
  --ask "Which compounds raise γH2AX foci AND preserve viability?" \
  --map platemap.csv \
  --bscore --gr-t0 12 --spotfire --anndata \
  --custom "HighFociLarge=area > 120 and ch2_spots >= 3" \
  --out ./plate07-report --cells

# Reuse locked Recipe JSON across Plates 2..N
node bin/phenopilot.mjs ./Plate08/Images --recipe ./plate07-report/phenopilot-recipe.json --out ./plate08-report
```

Flags: `--bscore`, `--gr-t0 <cells>`, `--spotfire`, `--anndata`, `--denoise`, `--unmix`, `--flatfield`, `--deconv <light|standard|strong>`, `--deconv-spots`, `--depth <auto|3d|2d>`, `--zstep <µm>`, `--pixel <µm>`, `--custom "Name=expr"`, `--pause`, `--cells`, `--json`.

---

## Optional Companion Bridge (`bridge.py`) & Domino Data Lab

```bash
python3 bridge.py --root /data/plates                # 127.0.0.1 read-only (.tif/.png/.jpg/.zarr/.nd2/.czi/.lif)
pip install boto3 && python3 bridge.py --s3 bucket/prefix
```

Optional endpoints (strictly `127.0.0.1`, realpath-allowlisted, `X-PP: 1` header required):
- `/api/models`: probes optional local packages (`cellpose`, `stardist`, `bioio`, `nd2`, `aicspylibczi`, `readlif`, `zarr`).
- `/api/convert`: decodes a 2D plane from `.nd2`/`.czi`/`.lif` when `bioio` or `nd2` is installed locally (returns HTTP 501 with install hint otherwise).
- `/api/segment`: runs local Cellpose/StarDist inference on a plane when installed locally (returns HTTP 501 otherwise).

## Automated Tests

```bash
npm test                                  # Unit, v5.0 microscopy/AI/campaign, 16-demo & CLI tests
python3 -m unittest discover -s tests     # Companion bridge security, /api/models, /api/convert & /api/segment tests
```

See [`VALIDATION.md`](./VALIDATION.md) for exact measured verification results and honest limitations.
