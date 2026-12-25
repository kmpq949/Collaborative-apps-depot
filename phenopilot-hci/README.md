# PhenoPilot HCI v4.0

**Autonomous conventional-to-advanced microscopy platform** — zero-install browser workbench + matching workstation command-line engine (`phenopilot`). Point it at any plate folder or OME-Zarr (NGFF v0.4) store and ask a single- or multi-part scientific question in plain English.

**Live app:** https://kmpq949.github.io/Collaborative-apps-depot/phenopilot-hci/  
**Lab Apps Hub:** https://kmpq949.github.io/Collaborative-apps-depot/

Images stay strictly on your computer in both the browser and workstation versions. *Research Use Only.*

---

## Five Architectural Layers

1. **Universal Microscopy & Optical Restoration**
   - Native **TIFF / OME-TIFF / PNG / JPEG** and pure-JS **OME-Zarr (NGFF v0.4)** multiscale pyramid reader (`.zattrs`, `.zarray`, uncompressed/zlib/gzip chunks, `omero` channel names, `pixelSize`/`zStep`).
   - Sub-pixel chromatic/multi-cycle registration, automatic cross-channel bleed-through estimation & Gauss–Jordan inverse NNLS **spectral unmixing**, low-photon **Anscombe/bilateral edge-preserving denoising**, and **2D/3D anisotropic Richardson–Lucy deconvolution** (raw intensities preserved unless opted in).
2. **Interactive AI Segmentation Studio**
   - **Brushstroke Random Forest Pixel Classifier**: Paint foreground/background brushstrokes on any field to train a serializable 10-feature multiscale Random Forest (`OOB` accuracy reported) and apply it across the plate.
   - **SAM-Style Promptable Geodesic Segmentation** with Z/T frame propagation.
   - **Active Learning From Clicked Corrections** (`+ Missed Cell`, `− False Positive`) + 12-config self-tuning morphological tournament + optional local GPU Cellpose/StarDist capability probe (`/api/models`).
3. **15 Biological & Advanced Microscopy Assay Domains**
   - **Conventional HCI**: Counts, auto-scaled foci/puncta, marker intensity, translocation, colocalization, 4-phase EdU/pH3 cell cycle, single-cell responders, Bliss/HSA drug synergy, Cell Painting MoA matching.
   - **Dim Membranes & Organelles**: Closed-loop Hessian ridge plasma membrane tracing (CellBrite/CellMask), mitochondrial networks & mitophagy enrichment, ADC internalization & uptake half-time ($t_{1/2}$).
   - **3D / 4D / Advanced Modalities**: True **3D volumetric instance segmentation & morphometry** (anisotropic volume, surface area, sphericity $\Psi$, equatorial lumen fraction) + radial drug penetration depth ($z_{1/2}$); brightfield organoids; **4D live-cell lineage tracking** (LAP + 1-frame gap closing, mother→daughter trees, speed, persistence); **neurite/filament tracing & Sholl branching** + synaptic puncta density; **multiplexed tissue spatial biology** (Ripley's $L(r)-r$, k-NN neighborhood enrichment, immune→tumor infiltration distance); **super-resolution FRC resolution QC** (1/7 threshold) & **DBSCAN nanoclustering**; **FRAP recovery** & **Ca²⁺ spike oscillations**.
4. **Closed-Loop Agentic Autonomy**
   - **Self-Critique A/B Experimentation**: Diagnoses borderline solidity/consistency, chromatic shifts, and spectral bleed-through; runs 3-field A/B tests and adopts improvements only when verified.
   - **Sandboxed Custom Metric Formula Studio**: Zero-`eval` recursive-descent AST evaluator (`area > 120 and ch2_spots >= 3`, `log10(area)`, etc.) that registers live plate heatmaps with robust-z & BH-FDR.
   - **Persistent Lab Assay Skill Memory** (`localStorage`) + **Autonomous Experimental Design Advisor** (80% power replicate sizing, EC50 follow-up dose bracketing, cytotoxicity counter-screens).
5. **Enterprise & FAIR Scientific Deliverables**
   - **Side-by-Side Vendor Concordance**: Upload Harmony / MetaXpress / IN Carta / CellProfiler well CSVs for Pearson $r$, Spearman $\rho$, **Lin's CCC**, OLS slope/intercept, RMSE, and **Bland–Altman 95% LoA** SVG plots.
   - **Cryptographic SHA-256 FAIR Provenance Audit** (dataset & recipe hashes) + **GraphPad Prism (`.pzfx`)**, 6-sheet **Excel (`.xlsx`)**, Wells/Single-Cell CSV, locked **Recipe JSON**, and Mulberry/Gold **Executive HTML/PDF Reports**.

---

## Workstation Command-Line Engine (`bin/phenopilot.mjs`)

```bash
# TIFF / OME-TIFF / PNG / JPEG / OME-Zarr (.zarr) plate folder + custom single-cell formula
node bin/phenopilot.mjs ./Plate07/Images \
  --ask "Which compounds raise γH2AX foci AND preserve viability?" \
  --map platemap.csv \
  --custom "HighFociLarge=area > 120 and ch2_spots >= 3" \
  --out ./plate07-report --cells

# Reuse locked Recipe JSON across Plates 2..N
node bin/phenopilot.mjs ./Plate08/Images --recipe ./plate07-report/phenopilot-recipe.json --out ./plate08-report
```

Flags: `--denoise`, `--unmix`, `--flatfield`, `--deconv <light|standard|strong>`, `--deconv-spots`, `--depth <auto|3d|2d>`, `--zstep <µm>`, `--pixel <µm>`, `--custom "Name=expr"`, `--pause`, `--cells`, `--json`.

---

## Optional Companion Bridge (`bridge.py`) & Domino Data Lab

```bash
python3 bridge.py --root /data/plates                # local/network shares (127.0.0.1 read-only, supports .zarr)
pip install boto3 && python3 bridge.py --s3 bucket/prefix
```

`/api/models` inspects optional installed local Python backends (`cellpose`, `stardist`, `bioio`, `nd2`, `aicspylibczi`, `readlif`, `zarr`) without requiring them.

## Automated Tests

```bash
npm test                                  # Unit, v4.0 advanced modalities, 14-assay & CLI tests
python3 -m unittest discover -s tests     # Companion bridge security & /api/models tests
```

See [`VALIDATION.md`](./VALIDATION.md) for measured results and honest limitations.
