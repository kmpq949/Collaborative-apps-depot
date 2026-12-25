# Validation & Honest Limitations (PhenoPilot HCI v3.0)

This document records **only what has actually been measured** in automated tests (`npm test` and `python3 -m unittest discover -s tests`) and explicitly states what has not yet been tested on real wet-lab plates.

## 1. Automated Multi-Domain & Reliability Test Suite (9/9 Node + 6/6 Python)

| Suite / Domain | What Was Tested | Observed Outcome |
| --- | --- | --- |
| **γH2AX DNA Damage + Viability (60w, 16-bit TIFF)** | Two-part question headline, blurred well `F06`, toxic confounder `Stauro-X`, active `PP-104` (EC50 = 0.25 µM), inactive `PP-208` | Multi-part headline & ≥2 sub-clauses generated; `Z′ > 0.70`; `F06` auto-excluded & queued in Review List; `PP-104` EC50 within 25% of 0.25 µM; `Stauro-X` toxic confounder flagged |
| **Dim CellBrite Plasma Membranes (12w)** | Multi-scale 2D Hessian ridge + closed-loop priority-queue watershed | Closed-loop mode auto-activated (`mem|ratio` primary); ~81% mean ridge completeness |
| **3D Spheroid Drug Penetration (8w × 7Z)** | Reads `PhysicalSizeZ` (6.0 µm) from OME-XML; 3D volume, attenuation, radial depth $z_{1/2}$ | Exact `zStep = 6.0 µm` read; deep-penetrating compound recovered strictly higher $z_{1/2}$ than poor-penetrating control |
| **Brightfield Organoid Growth (8w × 4T)** | Bidirectional SNR & label-free rim/absorption segmentation across 4 timepoints | Vehicle fold-growth > drug-inhibited fold-growth across all 8 wells |
| **4-Phase Cell Cycle & Responders (16w)** | DNA 2N/4N + EdU (S) + pH3 (M) + single-cell responder gating | G1/S/G2/M & `% Responders` tables computed cleanly |
| **Drug Combination Grid (16w)** | 4×4 `PARPi × ATRi` Bliss Independence & HSA excess | Positive Bliss excess (`> +0.05`) recovered cleanly |
| **Mitochondrial Network & Mitophagy (12w)** | Optional RL deconvolution (`light`), skeleton length, no body stain, lysosome-on-mito enrichment | Mitophagy inducer enrichment strictly above normal control |
| **Cell Painting Mechanism Matching (12w)** | Blinded compounds matched against plate-embedded `moa` reference centroids | All 3 blinded wells scored with cosine similarity & margin |
| **ADC Uptake Kinetics (12w × 4T)** | Intracellular vs membrane share + lysosomal delivery + exponential $t_{1/2}$ fit | Exponential uptake kinetics fitted (`ok: true`) |
| **Live-Cell Fate Tracking (9w × 5T)** | Frame-to-frame nucleus linking for divisions & cell deaths | Per-frame & cumulative floor rates computed across all 9 wells |
| **Active Learning From Corrections** | User-marked missed dim cells (`+`) & false positives (`−`) | Re-optimized config captured 2/2 missed cells and improved objective score |
| **Input Reliability Hardening** | Shuffled file order, corrupt TIFF file, completely blank noise plate, plain well name `C05_w1.tif` | Shuffled files matched bit-for-bit; corrupt file skipped cleanly with remaining 11/12 wells measured; blank plate rejected; `C05_w1.tif` parsed as well `C05`, channel `w1` |
| **Workstation CLI (`bin/phenopilot.mjs`)** | Native 8-bit PNG plate ingestion + `--recipe` JSON reload + `.xlsx` export | Exact CSV reproduction between initial PNG run and locked `--recipe` re-run; valid ZIP/OOXML `.xlsx` written |
| **Companion Bridge Security (`bridge.py`)** | Path traversal, outside-root denial, extension filter, S3 allowlist | 6/6 Python security tests pass |

## 2. Not Yet Validated (Important Before Screening Decisions)

- **Real wet-lab plates from your own microscopes**, including your real **CellBrite** dim-membrane dataset, real 3D spheroid stacks, and real multi-channel Harmony/ImageXpress/EVOS plates.
- **Classical segmentation limits**: Dense overlapping cancer nuclei, irregular mesenchymal cytoplasms, or tightly packed 3D tissue may merge or under-segment compared to trained deep-learning models (Cellpose / StarDist). Use the **Review Queue** and **Active Learning** correction tools on representative fields before nominating hits.
- **Format conversions**: Proprietary `.czi`, `.nd2`, and `.lif` files still need exporting to TIFF/OME-TIFF (e.g., via Bio-Formats/Fiji) before intake.
- **Time-lapse divisions & deaths**: Nearest-neighbor tracking treats divisions crossing another cell or dying cells exiting the border conservatively — treat rates as a floor.
- **Confirm on a biological replicate**: Export the **Recipe JSON** and apply it identically to a replicate plate (in browser or via `phenopilot --recipe`) before making lead-selection decisions.
