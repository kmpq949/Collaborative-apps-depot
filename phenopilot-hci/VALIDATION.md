# Validation & Honest Limitations (PhenoPilot HCI v4.0)

This document records **only what has actually been measured** in automated tests (`npm test` and `python3 -m unittest discover -s tests -v`) and explicitly states what has not yet been tested on real wet-lab plates.

## 1. Automated Multi-Domain, Advanced Microscopy & Reliability Suite (13/13 Node + 7/7 Python)

| Suite / Domain | What Was Tested | Observed Outcome |
| --- | --- | --- |
| **γH2AX DNA Damage + Viability (60w, 16-bit TIFF)** | Two-part question headline, blurred well `F06`, toxic confounder `Stauro-X`, active `PP-104` (EC50 = 0.25 µM), inactive `PP-208` | Multi-part headline & ≥2 sub-clauses generated; `Z′ > 0.70`; `F06` auto-excluded & queued in Review List; `PP-104` EC50 within 25% of 0.25 µM; `Stauro-X` toxic confounder flagged |
| **Dim CellBrite Plasma Membranes (12w)** | Multi-scale 2D Hessian ridge + closed-loop priority-queue watershed | Closed-loop mode auto-activated (`mem|ratio` primary); ridge completeness QC computed cleanly |
| **True 3D Spheroid Depth & Morphometry (8w × 7Z)** | OME-XML `PhysicalSizeZ` (6.0 µm), 3D volume, optical attenuation, radial $z_{1/2}$, 6-connected volumetric sphericity $\Psi$ & lumen | Exact `zStep = 6.0 µm` read; deep-penetrating compound recovered strictly higher $z_{1/2}$ than poor-penetrating control |
| **Brightfield Organoid Growth (8w × 4T)** | Bidirectional SNR & label-free rim/absorption segmentation across 4 timepoints | Vehicle fold-growth > drug-inhibited fold-growth across all 8 wells |
| **4-Phase Cell Cycle & Responders (16w)** | DNA 2N/4N + EdU (S) + pH3 (M) + single-cell responder gating | G1/S/G2/M & `% Responders` tables computed cleanly |
| **Drug Combination Grid (16w)** | 4×4 `PARPi × ATRi` Bliss Independence & HSA excess | Positive Bliss excess (`> +0.05`) recovered cleanly |
| **Mitochondrial Network & Mitophagy (12w)** | Optional RL deconvolution (`light`), skeleton length, no body stain, lysosome-on-mito enrichment | Mitophagy inducer enrichment strictly above normal control |
| **Cell Painting Mechanism Matching (12w)** | Blinded compounds matched against plate-embedded `moa` reference centroids | All 3 blinded wells scored with cosine similarity & margin |
| **ADC Uptake Kinetics (12w × 4T)** | Intracellular vs membrane share + lysosomal delivery + exponential $t_{1/2}$ fit | Exponential uptake kinetics fitted (`ok: true`) |
| **4D Live-Cell Lineage & Fate (9w × 5T)** | LAP linking with 1-frame gap closing, divisions, deaths, migration speed & persistence | Lineages, per-frame rates, speed & persistence computed across all 9 wells |
| **Neurite Outgrowth, Sholl & Synapses (8w)** | Hessian/skeleton filament tracing, concentric Sholl crossings & synaptic puncta per 100 µm | BDNF neurotrophin neurite length/neuron strictly greater than Rotenone neurotoxin |
| **Multiplexed Tissue Spatial Biology (8w)** | Tumor/Immune/Stroma phenotyping, Ripley's $L(r)-r$, k-NN enrichment & CD8→Tumor infiltration distance | Bispecific-TCE infiltrated Immune→Tumor distance strictly shorter than Immune-Excluded control |
| **Super-Res FRC QC & DBSCAN (6w)** | Single-image 2D FFT Fourier Ring Correlation (1/7 threshold), chromatic shift & DBSCAN nanoclusters | Sharp SIM/STORM FRC resolution (nm) strictly tighter than blurred widefield |
| **Functional FRAP & Ca²⁺ Oscillations (6w × 10T)** | Exponential FRAP recovery mobile fraction & $t_{1/2}$; Ca²⁺ burst peak detection | FRAP-Mobile fraction strictly above Immobilized; Ca²⁺ Bursting arm detected ≥2 spikes |
| **OME-Zarr (NGFF v0.4) & Optical Restoration** | Pure-JS multiscale `.zarr` round-trip, CLI `.zarr` directory intake, chromatic shift (`<0.45 px` error), NNLS spectral unmixing (25% bleed removed), 3D RL deconvolution, photobleaching decay | All optical & OME-Zarr assertions passed; CLI read both OME-Zarr channels natively |
| **Brushstroke RF Pixel Classifier, Denoiser & Prompt Click** | 10-feature multiscale filter bank, brushstroke Random Forest training/prediction, Anscombe/bilateral denoising, geodesic prompt mask | RF achieved ≥85% OOB accuracy and segmented 2/2 painted objects; prompt mask matched target area |
| **Sandboxed Custom Metrics, Vendor Concordance, FAIR SHA-256 & Prism** | AST formula evaluation + injection rejection (`process.exit`, `;`, `eval`), Harmony CSV Lin's CCC & Bland–Altman SVG, 64-char SHA-256 manifest, `.pzfx` XML, Experimental Advisor | Injection attempts threw cleanly; Pearson $r > 0.99$ & Lin's CCC $> 0.90$; valid `.pzfx` & 64-hex SHA-256 verified |
| **Input Reliability & Workstation CLI (`bin/phenopilot.mjs`)** | Shuffled files, corrupt TIFF skip, blank-plate rejection, PNG plate + `--custom` + `--recipe` JSON reproducibility + `.xlsx` + `.pzfx` | Bit-for-bit CSV reproduction on locked `--recipe` re-run; all reliability checks passed |
| **Companion Bridge Security (`bridge.py`)** | Path traversal, outside-root denial, extension filter, `.zarr/` allowlist, S3 allowlist, `/api/models` schema | 7/7 Python tests pass |

## 2. Not Yet Validated (Important Before Screening Decisions)

- **Real wet-lab plates from your own microscopes**, including your real **CellBrite** dim-membrane dataset, real 3D spheroid/organoid stacks, real multiplexed CODEX/CyCIF tissue, real SIM/STORM images, and real Harmony/MetaXpress concordance exports.
- **External GPU foundation models**: Browser-native Brushstroke Random Forest, Promptable Geodesic clicks, and Active Learning run 100% locally in pure JS without installs; optional local Cellpose / StarDist execution requires installing those Python packages alongside `bridge.py` (`/api/models` reports availability).
- **Proprietary vendor containers**: `.czi`, `.nd2`, and `.lif` still require conversion to TIFF/OME-TIFF or OME-Zarr (e.g., via Bio-Formats/Fiji or `bioio` on the workstation) before browser intake.
- **Confirm on a biological replicate**: Save a **Lab Assay Skill** or export the **Recipe JSON** (with SHA-256 provenance) and apply it identically to an independent biological replicate plate before making lead-selection decisions.
